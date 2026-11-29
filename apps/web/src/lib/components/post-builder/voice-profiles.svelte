<!--
	Voice profiles: the list of voices with the default marked, which voice each
	account writes in, and an editor per voice. The page header owns "New voice"
	through `newVoice()`.
-->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		voiceProfilesQueryOptions,
		voiceProfileQueryKeys,
		workspaceAccountsQueryOptions,
		type VoiceProfile
	} from '@openpost/query-catalog';
	import { voiceProfileQueryAPI } from '$lib/query/voice-profiles';
	import { queryAPI } from '$lib/query/api';
	import { queryClient } from '$lib/query/client';
	import { client } from '$lib/api/client';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '$lib/query/authorization-boundary';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { toUserMessage } from '$lib/errors';
	import { Button } from '$lib/components/ui/button';
	import AppSelect from '$lib/components/app-select.svelte';
	import EmptyState from '$lib/components/empty-state.svelte';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import PageLoading from '$lib/components/page-loading.svelte';
	import { ThemeIcon } from '$lib/themes/icons';
	import { formatSocialAccountLabel } from '$lib/utils';
	import { m } from '$lib/paraglide/messages';
	import VoiceProfileEditor from './voice-profile-editor.svelte';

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

	/** The open editor: a voice ID, 'new', or '' for the list. Closes when the Workspace changes. */
	let editing = $derived.by(() => {
		void workspaceId;
		return '';
	});
	const editingProfile = $derived(voices.find((profile) => profile.id === editing));
	let busy = $state(false);
	let error = $state('');

	export function newVoice(): void {
		editing = 'new';
	}

	function accountCount(profile: VoiceProfile): number {
		return profile.assigned_account_ids?.length ?? 0;
	}

	async function assign(accountId: string, profileId: string) {
		if (!canEdit || busy) return;
		const workspace = workspaceId;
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
			if (workspace === workspaceId) error = toUserMessage(cause, m.ideate_voice_save_failed());
		} finally {
			if (workspace === workspaceId) busy = false;
		}
	}
</script>

{#if editing}
	<div class="grid max-w-4xl gap-6">
		<Button variant="ghost" size="sm" class="-ms-2 w-fit" onclick={() => (editing = '')}>
			<ThemeIcon role="chevron-left" class="size-4 rtl:-scale-x-100" />
			{m.ideate_voice_back()}
		</Button>
		<h2 class="text-lg font-semibold" dir="auto">
			{editingProfile?.name ?? m.ideate_new_voice()}
		</h2>
		{#key editing}
			<VoiceProfileEditor
				{workspaceId}
				profile={editingProfile}
				{canEdit}
				onSaved={() => (editing = '')}
			/>
		{/key}
	</div>
{:else}
	<div class="grid max-w-4xl gap-8">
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
		{:else if voices.length === 0}
			<EmptyState
				themeIconRole="edit"
				title={m.ideate_voice_empty()}
				description={m.ideate_voice_description()}
				actionLabel={canEdit ? m.ideate_new_voice() : undefined}
				onAction={canEdit ? newVoice : undefined}
				variant="dashed"
			/>
		{:else}
			<section class="grid gap-2" aria-labelledby="voice-list-heading">
				<h2 id="voice-list-heading" class="sr-only">{m.ideate_voice_profiles()}</h2>
				<p class="text-sm text-muted-foreground">{m.ideate_voice_description()}</p>
				<ul class="divide-y rounded-xl border">
					{#each voices as profile (profile.id)}
						<li>
							<button
								type="button"
								class="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-start hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
								onclick={() => (editing = profile.id)}
							>
								<span class="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">
									{profile.name}
								</span>
								{#if profile.is_default}
									<span
										class="rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
									>
										{m.ideate_voice_default_badge()}
									</span>
								{/if}
								{#if accountCount(profile) > 0}
									<span class="text-xs text-muted-foreground">
										{accountCount(profile) === 1
											? m.ideate_voice_accounts_one()
											: m.ideate_voice_accounts_many({ count: accountCount(profile) })}
									</span>
								{/if}
								<ThemeIcon
									role="chevron-right"
									class="size-4 text-muted-foreground rtl:-scale-x-100"
								/>
							</button>
						</li>
					{/each}
				</ul>
			</section>

			{#if (accounts.data ?? []).length > 0}
				<section class="grid gap-3" aria-labelledby="voice-accounts-heading">
					<h2 id="voice-accounts-heading" class="text-sm font-medium">
						{m.ideate_voice_accounts()}
					</h2>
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
							<p class="text-sm">{label}</p>
							<AppSelect
								value={assignment?.id ?? ''}
								options={[
									{ value: '', label: m.ideate_voice_inherit() },
									...voices.map((profile) => ({ value: profile.id, label: profile.name }))
								]}
								onValueChange={(id) => void assign(account.id, id)}
								ariaLabel={label}
								disabled={!canEdit || busy}
								class="min-h-11 w-full"
							/>
						</div>
					{/each}
				</section>
			{/if}
		{/if}
	</div>
{/if}
