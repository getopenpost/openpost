<script lang="ts">
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		commentTriageQueryOptions,
		inboxQueryKeys,
		workspaceSettingsQueryKeys
	} from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
	import { showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';

	let { workspaceId }: { workspaceId: string } = $props();
	const settings = createQuery(() =>
		commentTriageQueryOptions(workspaceSettingsQueryAPI, workspaceId)
	);
	let saving = $state(false);
	async function change(enabled: boolean) {
		if (saving) return;
		const session = captureQueryMutationSession();
		const id = workspaceId;
		saving = true;
		try {
			const { error, response } = await client.PUT('/engagement/triage', {
				body: { workspace_id: id, enabled }
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (error) throw error;
			const key = workspaceSettingsQueryKeys.commentTriage(id);
			const affected = [{ queryKey: key }, { queryKey: inboxQueryKeys.engagementRoot(id) }];
			if (
				await reconcileQueryMutation(queryClient, session, {
					cancel: affected,
					invalidate: affected
				})
			)
				showToast(m.settings_saved());
		} catch (cause) {
			if (queryMutationSessionIsCurrent(session))
				showToast(toUserMessage(cause, m.workspace_settings_save_failed()), 'error');
		} finally {
			saving = false;
		}
	}
</script>

<section class="mt-10 space-y-4">
	<SectionHeader title={m.common_inbox()} />
	{#if settings.data}
		<div class="flex items-start gap-3">
			<Checkbox
				id="comment-triage"
				aria-describedby="comment-triage-description"
				checked={settings.data.enabled}
				disabled={saving || (!settings.data.enabled && !settings.data.available)}
				onCheckedChange={(checked) => void change(checked)}
			/>
			<div class="min-w-0 flex-1">
				<Label for="comment-triage" class="font-medium">{m.engagement_triage_title()}</Label>
				<p class="mt-1 max-w-2xl text-sm text-muted-foreground" id="comment-triage-description">
					{settings.data.available
						? m.engagement_triage_description()
						: m.engagement_triage_unavailable()}
				</p>
			</div>
		</div>
	{:else if settings.isError}
		<p class="text-sm text-muted-foreground">{m.settings_workspace_load_failed()}</p>
	{:else}
		<p class="text-sm text-muted-foreground">{m.common_loading()}</p>
	{/if}
</section>
