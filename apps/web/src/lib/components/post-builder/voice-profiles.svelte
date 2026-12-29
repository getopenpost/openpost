<!--
	Voice profiles: the list of voices with the default marked, which voice each
	account writes in, and a panel to edit one. A quick start teaches the workspace default from one pasted or published post. The page
	header owns "New voice" through `newVoice()`.
-->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		voiceProfilesQueryOptions,
		voiceProfileQueryKeys,
		workspaceAccountsQueryOptions,
		type VoiceProfile
	} from '@openpost/query-catalog';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { client } from '#lib/api/client.ts';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import * as Panel from '@openpost/ui/components/panel';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { showToast } from '#lib/toast.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatSocialAccountLabel } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import VoiceProfileEditor from './voice-profile-editor.svelte';
	import VoicePublishedExamples from './voice-published-examples.svelte';

	let { workspaceId }: { workspaceId: string } = $props();
	const canEdit = $derived(
		workspaceCtx.currentWorkspace?.id === workspaceId && workspaceCtx.currentWorkspace.can_edit
	);
	const profiles = createQuery(() => voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId));
	const accounts = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));
	const voices = $derived(
		[...(profiles.data ?? [])].sort(
			(a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name)
		)
	);

	/** The voice open in the panel: an ID, 'new', or '' for none. Closes when the Workspace changes. */
	let editing = $derived.by(() => {
		void workspaceId;
		return '';
	});
	/** What the panel shows. It outlives `editing` so the panel can leave with its content. */
	let shown = $state({ id: '', opening: 0 });
	const shownProfile = $derived(voices.find((profile) => profile.id === shown.id));
	const changes = getOptionalUnsavedChanges();
	const changesKey = `voice-profile-${crypto.randomUUID()}`;
	const starterKey = `${changesKey}-starter`;
	let unsaved = $state(false);
	$effect(() => {
		changes?.set(changesKey, Boolean(editing) && unsaved, m.voice_unsaved());
	});
	onDestroy(() => {
		changes?.clear(changesKey);
		changes?.clear(starterKey);
	});

	function mayClose() {
		return unsaved && changes ? changes.confirmDiscard('navigation', changesKey) : true;
	}
	let busy = $state(false);
	let error = $state('');

	export function newVoice(): void {
		openEditor('new');
	}

	function accountCount(profile: VoiceProfile): number {
		return profile.assigned_account_ids?.length ?? 0;
	}

	function preview(profile: VoiceProfile): string {
		const text =
			profile.definition.examples?.[0]?.text ?? profile.definition.identity_summary ?? '';
		return text.replace(/\s+/g, ' ').trim();
	}

	function summary(profile: VoiceProfile): string {
		const parts: string[] = [];
		const examples = profile.definition.examples?.length ?? 0;
		const edits = profile.definition.corrections?.length ?? 0;
		if (examples)
			parts.push(
				examples === 1
					? m.create_voice_examples_one()
					: m.create_voice_examples_count({ count: examples })
			);
		if (edits)
			parts.push(
				edits === 1 ? m.create_voice_edits_one() : m.create_voice_edits_count({ count: edits })
			);
		const count = accountCount(profile);
		if (count)
			parts.push(count === 1 ? m.common_1_account() : m.analytics_account_total({ count }));
		return parts.join(' · ');
	}

	// Workspaces start with an empty default. Teach that same voice so assignments survive.
	let starterVoiceId = $state('');
	const starter = $derived(
		starterVoiceId
			? voices.find((voice) => voice.id === starterVoiceId)
			: voices.length === 1 &&
				  voices[0]?.is_default &&
				  !voices[0].definition.examples?.length &&
				  !voices[0].definition.corrections?.length
				? voices[0]
				: undefined
	);
	let starterName = $state('');
	let starterText = $state('');
	let starterPlatform = $state<string | undefined>();
	let starterPicking = $state(false);
	const owner = $derived({ workspaceId });
	$effect.pre(() => {
		void owner;
		untrack(resetStarter);
		busy = false;
		unsaved = false;
	});
	$effect(() => {
		const dirty = Boolean(starterText.trim() || starterName.trim());
		changes?.set(starterKey, dirty, m.voice_unsaved(), { onDiscard: resetStarter });
	});
	const starterTooLong = $derived(Array.from(starterText.trim()).length > 4000);
	const starterExamples = $derived(starter?.definition.examples ?? []);
	const alreadySaved = $derived(
		starterExamples.some((example) => example.text === starterText.trim())
	);
	const starterFull = $derived(starterExamples.length >= 20 && !alreadySaved);
	const missingStarter = $derived(Boolean(starterVoiceId && !starter));
	const chooseReplacement = $derived(missingStarter && voices.length > 0);
	const canSaveStarter = $derived(
		canEdit &&
			!busy &&
			Boolean(starterText.trim()) &&
			!starterTooLong &&
			!starterFull &&
			!chooseReplacement
	);

	async function openEditor(id: string) {
		const opening = owner;
		if (editing && (!(await mayClose()) || opening !== owner)) return;
		// Saving in the full editor can make an empty default ineligible for quick start.
		if (starterText.trim() && starter) starterVoiceId = starter.id;
		shown = { id, opening: shown.opening + 1 };
		unsaved = false;
		editing = id;
	}

	function editorSaved(saved: VoiceProfile) {
		// If there was no voice yet, the editor just created the first one.
		if (starterText.trim() && !starterVoiceId) starterVoiceId = saved.id;
		editing = '';
	}

	function resetStarter() {
		starterVoiceId = '';
		starterText = '';
		starterName = '';
		starterPlatform = undefined;
		starterPicking = false;
		error = '';
	}

	async function createStarter() {
		const text = starterText.trim();
		if (!canSaveStarter) return;
		const opening = owner;
		const workspace = opening.workspaceId;
		const session = captureQueryMutationSession();
		busy = true;
		error = '';
		try {
			const voice = starter;

			const body = {
				workspace_id: workspace,
				name: starterName.trim() || voice?.name || m.create_voice_default_name(),
				definition: {
					...voice?.definition,
					examples: alreadySaved
						? starterExamples
						: [...starterExamples, { text, platform: starterPlatform, why_it_fits: '' }]
				}
			};
			const result = voice
				? await client.PUT('/voice-profiles/{id}', {
						params: { path: { id: voice.id } },
						body: { ...body, expected_revision: voice.revision }
					})
				: await client.POST('/voice-profiles', { body: { ...body, is_default: true } });
			if (
				!settleQueryMutationSession(session, result.response) ||
				opening !== owner ||
				workspace !== workspaceCtx.currentWorkspace?.id
			)
				return;
			if (voice && (result.response.status === 409 || result.response.status === 404)) {
				starterVoiceId = voice.id;
				const latest = await profiles.refetch();
				if (opening !== owner) return;
				if (latest.error) throw latest.error;
				if (starter && !starterFull) error = m.create_voice_start_conflict();
				return;
			}
			if (result.error || !result.data) {
				throw { detail: result.error?.detail, status: result.response.status };
			}
			await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspace) });
			if (opening !== owner) return;
			resetStarter();
			showToast(m.ideate_voice_saved(), 'success');
		} catch (cause) {
			if (opening === owner) error = toUserMessage(cause, m.ideate_voice_save_failed());
		} finally {
			if (opening === owner) busy = false;
		}
	}

	async function assign(accountId: string, profileId: string) {
		if (!canEdit || busy) return;
		const opening = owner;
		const workspace = opening.workspaceId;
		const session = captureQueryMutationSession();
		busy = true;
		error = '';
		try {
			const result = await client.PUT('/voice-profile-assignments/{account_id}', {
				params: { path: { account_id: accountId } },
				body: { workspace_id: workspace, voice_profile_id: profileId }
			});
			if (
				!settleQueryMutationSession(session, result.response) ||
				workspace !== workspaceCtx.currentWorkspace?.id
			)
				return;
			if (result.error) throw { detail: result.error.detail, status: result.response.status };
			await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspace) });
		} catch (cause) {
			if (opening === owner) error = toUserMessage(cause, m.ideate_voice_save_failed());
		} finally {
			if (opening === owner) busy = false;
		}
	}
</script>

<div class="grid min-w-0 grid-cols-1 gap-8 wrap-anywhere">
	{#if profiles.error}
		<InlineNotice
			tone="error"
			message={toUserMessage(profiles.error, m.ideate_voice_load_failed())}
		>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void profiles.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}

	{#if profiles.isPending}
		<PageLoading layout="list" items={3} label={m.common_loading()} />
	{:else if voices.length === 0 && !canEdit}
		<EmptyState themeIconRole="edit" title={m.ideate_voice_empty()} variant="dashed" />
	{:else if canEdit && (!profiles.error || starterVoiceId) && (voices.length === 0 || starter || missingStarter)}
		<form
			class="grid max-w-2xl min-w-0 grid-cols-1 gap-4 rounded-xl border p-4 sm:p-6"
			aria-labelledby="voice-start-heading"
			data-testid="voice-quick-start"
			onsubmit={(event) => {
				event.preventDefault();
				void createStarter();
			}}
		>
			<div class="grid gap-1">
				<h2 id="voice-start-heading" class="text-base font-semibold">
					{m.create_voice_start_title()}
				</h2>
				<p class="text-sm text-muted-foreground">{m.create_voice_start_body()}</p>
			</div>
			<label class="grid gap-1.5 text-sm font-medium">
				{m.create_voice_start_example()}
				<Textarea
					bind:value={starterText}
					rows={6}
					dir="auto"
					required
					placeholder={m.create_voice_start_placeholder()}
					disabled={busy}
					oninput={() => (starterPlatform = undefined)}
				/>
			</label>
			{#if starterTooLong}
				<InlineNotice tone="error" message={m.voice_pick_excerpt()} />
			{/if}
			<div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					aria-expanded={starterPicking}
					multiline
					disabled={busy}
					onclick={() => (starterPicking = !starterPicking)}
				>
					{m.voice_choose_published()}
				</Button>
			</div>
			{#if starterPicking}
				<VoicePublishedExamples
					{workspaceId}
					selected={[starterText.trim()]}
					disabled={busy}
					onPick={(text, platform) => {
						starterText = text;
						starterPlatform = platform;
						starterPicking = false;
					}}
				/>
			{/if}
			<label class="grid gap-1.5 text-sm font-medium sm:max-w-xs">
				{m.media_sort_name()}
				<Input
					bind:value={starterName}
					maxlength={80}
					placeholder={starter?.name ?? m.create_voice_default_name()}
					disabled={busy}
				/>
			</label>
			{#if missingStarter}
				<InlineNotice tone="warning" message={m.create_voice_start_missing()}>
					{#snippet actions()}
						{#each voices as voice (voice.id)}
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={busy}
								onclick={() => {
									starterName = '';
									starterVoiceId = voice.id;
									error = '';
								}}
								multiline
							>
								{m.create_voice_start_use({ name: voice.name })}
							</Button>
						{/each}
					{/snippet}
				</InlineNotice>
			{:else if starterFull}
				<InlineNotice tone="warning" message={m.create_voice_start_full_examples()} />
			{/if}
			<div class="flex flex-wrap items-center gap-3">
				{#if !chooseReplacement}
					<Button type="submit" multiline disabled={!canSaveStarter} aria-busy={busy}>
						{starter ? m.create_voice_remember_save() : m.ideate_voice_create()}
					</Button>
					<Button
						type="button"
						variant={starterFull ? 'outline' : 'ghost'}
						multiline
						disabled={busy}
						onclick={() => openEditor(starter?.id ?? 'new')}
					>
						{starterFull ? m.create_voice_start_manage() : m.create_voice_start_full()}
					</Button>
				{/if}
				{#if starterVoiceId}
					<Button type="button" variant="ghost" disabled={busy} onclick={resetStarter}>
						{m.common_cancel()}
					</Button>
				{/if}
			</div>
		</form>
	{:else}
		<section class="grid gap-2" aria-labelledby="voice-list-heading">
			<h2 id="voice-list-heading" class="sr-only">{m.ideate_voice_profiles()}</h2>
			<ul class="-mx-3 divide-y">
				{#each voices as profile (profile.id)}
					<li>
						<button
							type="button"
							class="flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-3 text-start hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
							onclick={() => openEditor(profile.id)}
						>
							<span class="grid min-w-0 flex-1 gap-0.5">
								<span class="flex min-w-0 items-center gap-2">
									<span class="truncate text-ui-start text-sm font-medium" dir="auto">
										{profile.name}
									</span>
									{#if profile.is_default}
										<span
											class="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
										>
											{m.ideate_voice_default_badge()}
										</span>
									{/if}
								</span>
								{#if preview(profile)}
									<span class="line-clamp-2 text-ui-start text-sm text-muted-foreground" dir="auto">
										“{preview(profile)}”
									</span>
								{:else}
									<span class="text-sm text-muted-foreground">{m.create_voice_no_examples()}</span>
								{/if}
								{#if summary(profile)}
									<span class="text-xs text-muted-foreground">{summary(profile)}</span>
								{/if}
							</span>
							<ThemeIcon role="chevron-right" class="size-4 text-muted-foreground" />
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
	{#if voices.length && (accounts.data ?? []).length > 0}
		<section class="grid gap-3" aria-labelledby="voice-accounts-heading">
			<div class="grid gap-1">
				<h2 id="voice-accounts-heading" class="text-sm font-medium">
					{m.ideate_voice_accounts()}
				</h2>
				<p class="text-sm text-muted-foreground">{m.create_voice_scope_note()}</p>
			</div>
			{#each accounts.data ?? [] as account (account.id)}
				{@const assignment = voices.find((profile) =>
					profile.assigned_account_ids?.includes(account.id)
				)}
				{@const label = formatSocialAccountLabel(
					account.account_username,
					account.platform,
					account.alias ?? ''
				)}
				<div class="grid items-center gap-2 sm:grid-cols-2">
					<p class="text-ui-start text-sm" dir="auto">{label}</p>
					<AppSelect
						value={assignment?.id ?? ''}
						options={[
							{ value: '', label: m.common_workspace_default() },
							...voices.map((profile) => ({ value: profile.id, label: profile.name }))
						]}
						onValueChange={(id) => void assign(account.id, id)}
						ariaLabel={label}
						disabled={!canEdit || busy}
						class="w-full"
					/>
				</div>
			{/each}
		</section>
	{/if}
</div>

<Panel.Root
	bind:open={
		() => Boolean(editing),
		(open) => {
			if (!open) editing = '';
		}
	}
	onBeforeClose={mayClose}
>
	<Panel.Content size="lg">
		<Panel.Header
			title={shown.id === 'new'
				? m.ideate_new_voice()
				: (shownProfile?.name ?? m.ideate_voice_profiles())}
		/>
		{#key shown.opening}
			<VoiceProfileEditor
				{workspaceId}
				profile={shownProfile}
				{canEdit}
				bind:unsaved
				onSaved={editorSaved}
			>
				{#snippet cancel()}
					<Panel.Close>
						{#snippet child({ props })}
							<Button {...props} type="button" variant="outline">{m.common_cancel()}</Button>
						{/snippet}
					</Panel.Close>
				{/snippet}
			</VoiceProfileEditor>
		{/key}
	</Panel.Content>
</Panel.Root>
