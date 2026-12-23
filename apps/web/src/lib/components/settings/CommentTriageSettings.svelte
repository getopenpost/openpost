<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		commentTriageQueryOptions,
		inboxQueryKeys,
		workspaceSettingsQueryKeys
	} from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import SettingGroup from '#lib/components/setting-group.svelte';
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
	import SectionLoading from '#lib/components/section-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';

	let { workspaceId }: { workspaceId: string } = $props();
	const settings = createQuery(() =>
		commentTriageQueryOptions(workspaceSettingsQueryAPI, workspaceId)
	);
	let pending = $state<boolean>();
	let announcement = $state('');
	const saving = $derived(pending !== undefined);
	async function change(enabled: boolean) {
		if (saving) return;
		const session = captureQueryMutationSession();
		const id = workspaceId;
		pending = enabled;
		announcement = '';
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
				announcement = m.settings_saved();
		} catch (cause) {
			if (queryMutationSessionIsCurrent(session))
				showToast(toUserMessage(cause, m.workspace_settings_save_failed()), 'error');
		} finally {
			pending = undefined;
		}
	}
</script>

<!-- The switch shows the result, so only screen readers are told. -->
<p class="sr-only" role="status">{announcement}</p>
<SettingGroup title={m.common_inbox()}>
	{#if settings.data}
		{@const disabled = !settings.data.enabled && !settings.data.available}
		<SettingSwitch
			id="comment-triage"
			label={m.engagement_triage_title()}
			description={settings.data.available
				? m.engagement_triage_description()
				: m.engagement_triage_unavailable()}
			busy={saving}
			{disabled}
			bind:checked={
				() => pending ?? settings.data?.enabled ?? false, (checked) => void change(checked)
			}
		/>
	{:else if settings.isError}
		<InlineNotice tone="error" class="my-3" message={m.settings_workspace_load_failed()}>
			{#snippet actions()}<Button
					variant="outline"
					size="sm"
					onclick={() => void settings.refetch()}>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{:else}
		<SectionLoading rows={1} class="py-3" />
	{/if}
</SettingGroup>
