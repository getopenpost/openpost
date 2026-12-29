<!--
	Edits one voice, or creates one when `profile` is undefined. Mount it keyed by
	the profile ID so each voice starts from its own saved values.
-->
<script lang="ts">
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import VoicePublishedExamples from './voice-published-examples.svelte';
	import { getPlatformName } from '#lib/utils.ts';
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import { voiceProfileQueryKeys, type VoiceProfile } from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import * as Panel from '@openpost/ui/components/panel';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		workspaceId,
		profile,
		canEdit,
		unsaved = $bindable(false),
		cancel,
		onSaved
	}: {
		workspaceId: string;
		profile?: VoiceProfile;
		canEdit: boolean;
		/** Whether closing now would lose something typed here. */
		unsaved?: boolean;
		/** The panel's way out, shown before Save. */
		cancel?: Snippet;
		onSaved: (profile: VoiceProfile) => void;
	} = $props();

	const initial = untrack(() => profile);
	let current = initial;
	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
	});
	let name = $state(initial?.name ?? '');
	let identity = $state(initial?.definition.identity_summary ?? '');
	let language = $state(initial?.definition.preferred_language ?? '');
	let guidance = $state(initial?.definition.traits?.join('\n') ?? '');
	let humor = $state(initial?.definition.humor ?? '');
	let formality = $state(initial?.definition.formality ?? '');
	let vocabulary = $state(initial?.definition.vocabulary?.join('\n') ?? '');
	let avoidances = $state(initial?.definition.forbidden_phrases?.join('\n') ?? '');
	let examples = $state(
		(initial?.definition.examples ?? []).map(({ text, platform, why_it_fits }) => ({
			text,
			platform,
			why_it_fits: why_it_fits ?? ''
		}))
	);
	let corrections = $state(
		(initial?.definition.corrections ?? []).map(({ original, preferred, lesson }) => ({
			original,
			preferred,
			lesson: lesson ?? ''
		}))
	);
	let picking = $state(false);
	const invalid = $derived(
		examples.some(({ text }) => !text.trim() || Array.from(text.trim()).length > 4000) ||
			corrections.some(({ original, preferred }) => !original.trim() || !preferred.trim())
	);
	let makeDefault = $state(false);
	let busy = $state(false);
	let error = $state('');

	const content = () =>
		JSON.stringify([
			[name, identity, language, guidance, humor, formality, vocabulary, avoidances],
			examples,
			corrections,
			makeDefault
		]);
	const opened = untrack(content);
	$effect(() => {
		unsaved = canEdit && !busy && content() !== opened;
	});

	function lines(value: string) {
		return value
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);
	}

	async function save() {
		if (!canEdit || !name.trim() || busy || invalid) return;
		const workspace = workspaceId;
		const session = captureQueryMutationSession();
		let saved: VoiceProfile | undefined;
		busy = true;
		error = '';
		const definition = {
			...current?.definition,
			identity_summary: identity.trim(),
			preferred_language: language.trim(),
			traits: lines(guidance),
			humor: humor.trim(),
			formality: formality.trim(),
			vocabulary: lines(vocabulary),
			forbidden_phrases: lines(avoidances),
			examples,
			corrections
		};
		try {
			const result = current
				? await client.PUT('/voice-profiles/{id}', {
						params: { path: { id: current.id } },
						body: {
							workspace_id: workspace,
							expected_revision: current.revision,
							name: name.trim(),
							definition
						}
					})
				: await client.POST('/voice-profiles', {
						body: {
							workspace_id: workspace,
							name: name.trim(),
							is_default: makeDefault,
							definition
						}
					});
			if (
				!settleQueryMutationSession(session, result.response) ||
				workspace !== workspaceCtx.currentWorkspace?.id
			)
				return;
			if (result.error || !result.data) {
				throw { detail: result.error?.detail, status: result.response.status };
			}
			saved = result.data;
			if (makeDefault && !saved.is_default) {
				const updated = await client.POST('/voice-profiles/{id}/default', {
					params: { path: { id: saved.id } },
					body: { workspace_id: workspace, expected_revision: saved.revision }
				});
				if (
					!settleQueryMutationSession(session, updated.response) ||
					workspace !== workspaceCtx.currentWorkspace?.id
				)
					return;
				if (updated.error || !updated.data) {
					throw { detail: updated.error?.detail, status: updated.response.status };
				}
				saved = updated.data;
			}
			await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspace) });
			if (destroyed || workspace !== workspaceId) return;
			showToast(m.ideate_voice_saved(), 'success');
			onSaved(saved);
		} catch (cause) {
			// The profile write can succeed even when making it the default fails.
			if (saved) {
				current = saved;
				await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspace) });
			}
			if (workspace === workspaceId) error = toUserMessage(cause, m.ideate_voice_save_failed());
		} finally {
			if (workspace === workspaceId) busy = false;
		}
	}
</script>

<form
	class="contents"
	onsubmit={(event) => {
		event.preventDefault();
		void save();
	}}
>
	<Panel.Body class="gap-5 sm:grid-cols-2">
		<label class="grid gap-1.5 text-sm font-medium">
			{m.media_sort_name()}<Input
				bind:value={name}
				maxlength={80}
				required
				disabled={!canEdit || busy}
			/>
		</label>
		<label class="grid gap-1.5 text-sm font-medium">
			{m.ideate_voice_language()}<Input
				bind:value={language}
				placeholder={m.ideate_voice_language_auto()}
				disabled={!canEdit || busy}
			/>
		</label>

		<section class="grid min-w-0 gap-3 sm:col-span-2">
			<div class="grid gap-0.5">
				<h3 class="text-sm font-medium">{m.ideate_voice_examples()}</h3>
				<p class="text-sm text-muted-foreground">{m.create_voice_examples_hint()}</p>
			</div>
			{#if canEdit}
				<div class="flex flex-wrap gap-2">
					<Button
						type="button"
						variant="outline"
						aria-expanded={picking}
						multiline
						disabled={busy || (!picking && examples.length >= 20)}
						onclick={() => (picking = !picking)}
					>
						{m.voice_choose_published()}
					</Button>
					<Button
						type="button"
						variant="outline"
						disabled={busy || examples.length >= 20}
						multiline
						onclick={() => {
							picking = false;
							examples.push({ text: '', platform: undefined, why_it_fits: '' });
						}}
					>
						{m.ideate_voice_add_example()}
					</Button>
				</div>
				{#if picking}
					<VoicePublishedExamples
						{workspaceId}
						selected={examples.map(({ text }) => text.trim())}
						disabled={busy || examples.length >= 20}
						onPick={(text, platform) => {
							examples.push({ text, platform, why_it_fits: '' });
							picking = false;
						}}
					/>
				{/if}
			{/if}
			{#each examples as example, i (example)}
				<div class="grid min-w-0 gap-2">
					<div class="flex items-center justify-between gap-2">
						<label class="text-sm font-medium" for={'voice-example-' + i}>
							{m.ideate_voice_example_number({ number: i + 1 })}
							{#if example.platform}
								· {getPlatformName(example.platform)}
							{/if}
						</label>
						{#if canEdit}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={busy}
								aria-label={m.voice_remove_example({ number: i + 1 })}
								onclick={() => examples.splice(i, 1)}
							>
								{m.common_remove()}
							</Button>
						{/if}
					</div>
					<Textarea
						id={'voice-example-' + i}
						bind:value={example.text}
						rows={4}
						required
						dir="auto"
						disabled={!canEdit || busy}
					/>
					{#if Array.from(example.text.trim()).length > 4000}
						<InlineNotice tone="error" message={m.voice_pick_excerpt()} />
					{/if}
					<Input
						bind:value={example.why_it_fits}
						maxlength={500}
						aria-label={m.voice_example_reason()}
						placeholder={m.voice_example_reason()}
						disabled={!canEdit || busy}
					/>
				</div>
			{/each}
		</section>
		<section class="grid min-w-0 gap-3 sm:col-span-2">
			<div class="grid gap-0.5">
				<h3 class="text-sm font-medium">{m.voice_preferences()}</h3>
				<p class="text-sm text-muted-foreground">{m.create_voice_edits_hint()}</p>
			</div>
			{#each corrections as edit, i (edit)}
				<div class="grid min-w-0 gap-2 sm:grid-cols-2">
					<label class="grid gap-1.5 text-sm font-medium">
						{m.voice_original()}
						<Textarea
							bind:value={edit.original}
							rows={2}
							required
							dir="auto"
							maxlength={3000}
							disabled={!canEdit || busy}
						/>
					</label>
					<label class="grid gap-1.5 text-sm font-medium">
						{m.voice_preferred()}
						<Textarea
							bind:value={edit.preferred}
							rows={2}
							required
							dir="auto"
							maxlength={3000}
							disabled={!canEdit || busy}
						/>
					</label>
					<div class="flex flex-wrap items-center gap-2 sm:col-span-2">
						<Input
							class="min-w-0 flex-1 basis-44"
							bind:value={edit.lesson}
							maxlength={600}
							aria-label={m.voice_lesson()}
							placeholder={m.voice_lesson()}
							disabled={!canEdit || busy}
						/>
						{#if canEdit}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={busy}
								aria-label={m.voice_remove_edit({ number: i + 1 })}
								onclick={() => corrections.splice(i, 1)}
							>
								{m.common_remove()}
							</Button>
						{/if}
					</div>
				</div>
			{/each}
			{#if canEdit}
				<Button
					class="w-fit"
					multiline
					type="button"
					variant="outline"
					disabled={busy || corrections.length >= 20}
					onclick={() => corrections.push({ original: '', preferred: '', lesson: '' })}
				>
					{m.voice_add_preference()}
				</Button>
			{/if}
		</section>
		<Disclosure class="sm:col-span-2" summary={m.common_advanced()}>
			<div class="grid gap-4 sm:grid-cols-2">
				<label class="grid gap-1.5 text-sm font-medium sm:col-span-2">
					{m.ideate_voice_identity()}<Textarea
						bind:value={identity}
						rows={2}
						disabled={!canEdit || busy}
					/>
				</label>
				<label class="grid gap-1.5 text-sm font-medium sm:col-span-2">
					{m.ideate_voice_guidance()}<Textarea
						bind:value={guidance}
						rows={3}
						placeholder={m.ideate_voice_guidance_placeholder()}
						disabled={!canEdit || busy}
					/>
				</label>
				<label class="grid gap-1.5 text-sm font-medium">
					{m.ideate_voice_humor()}<Input bind:value={humor} disabled={!canEdit || busy} />
				</label>
				<label class="grid gap-1.5 text-sm font-medium">
					{m.ideate_voice_formality()}<Input bind:value={formality} disabled={!canEdit || busy} />
				</label>
				<label class="grid gap-1.5 text-sm font-medium">
					{m.ideate_voice_words()}<Textarea
						bind:value={vocabulary}
						rows={3}
						disabled={!canEdit || busy}
					/>
				</label>
				<label class="grid gap-1.5 text-sm font-medium">
					{m.ideate_voice_avoid()}<Textarea
						bind:value={avoidances}
						rows={3}
						disabled={!canEdit || busy}
					/>
				</label>
			</div>
		</Disclosure>
		{#if profile?.is_default}
			<p class="text-sm text-muted-foreground sm:col-span-2">{m.ideate_voice_default_note()}</p>
		{:else}
			<SettingSwitch
				id="voice-default"
				class="sm:col-span-2"
				label={m.ideate_voice_default()}
				bind:checked={makeDefault}
				disabled={!canEdit || busy}
			/>
		{/if}
	</Panel.Body>
	<Panel.Footer>
		{#if error}<InlineNotice class="basis-full" tone="error" message={error} />{/if}
		{@render cancel?.()}
		<Button type="submit" disabled={!canEdit || busy || !name.trim() || invalid} aria-busy={busy}>
			{profile ? m.common_save() : m.ideate_voice_create()}
		</Button>
	</Panel.Footer>
</form>
