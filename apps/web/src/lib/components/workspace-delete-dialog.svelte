<script lang="ts">
	import ReauthDeleteDialog, {
		type ReauthDeletePreviewSummary
	} from '#lib/components/reauth-delete-dialog.svelte';
	import DeletionSummary from '#lib/components/deletion-summary.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { components } from '#lib/api/types.js';

	type DeletionPreview = components['schemas']['WorkspaceDeletionPreview'];
	type DeletionBlocker = components['schemas']['WorkspaceDeletionBlocker'];

	interface Props {
		open?: boolean;
		workspaceID: string;
		workspaceName: string;
		hasPassword: boolean;
		onConfirm: (
			workspaceID: string,
			confirmation: {
				confirmName: string;
				currentPassword: string;
				reauthGrant?: string;
			}
		) => void | boolean | Promise<void | boolean>;
	}

	let {
		open = $bindable(false),
		workspaceID,
		workspaceName,
		hasPassword,
		onConfirm
	}: Props = $props();
	let deletionPreview = $state<DeletionPreview | null>(null);

	function impactMessage(item: string): string {
		switch (item) {
			case 'access':
				return m.workspace_delete_removed_access();
			case 'content':
				return m.workspace_delete_removed_content();
			case 'connected_assets':
				return m.workspace_delete_removed_assets();
			case 'required_records':
				return m.workspace_delete_retained_required_records();
			default:
				return item;
		}
	}

	function blockerMessage(blocker: DeletionBlocker): string {
		switch (blocker.code) {
			case 'final_workspace':
				return m.workspace_delete_blocker_final_workspace();
			case 'active_billing':
				return m.workspace_delete_blocker_active_billing();
			case 'pending_external_writes':
				return m.workspace_delete_blocker_pending_external_writes();
			case 'pending_cleanup':
				return m.workspace_delete_blocker_pending_cleanup();
			default:
				return blocker.message;
		}
	}

	async function loadWorkspacePreview(
		targetWorkspaceID: string,
		isCurrent: () => boolean
	): Promise<ReauthDeletePreviewSummary> {
		deletionPreview = null;
		const previewResult = await client.GET('/workspaces/{id}/deletion-preview', {
			params: { path: { id: targetWorkspaceID } }
		});
		if (previewResult.error || !previewResult.data) {
			throw new Error(previewResult.error?.detail ?? m.workspace_delete_preview_failed());
		}
		if (!isCurrent()) return { blockers: [], expectedConfirm: '' };
		deletionPreview = previewResult.data;
		return {
			blockers: (previewResult.data.blockers ?? []).map((blocker) => ({
				key: blocker.code,
				message: blockerMessage(blocker),
				link:
					blocker.code === 'active_billing'
						? {
								href: resolveAppPath(
									`/settings?tab=plan&workspace=${encodeURIComponent(targetWorkspaceID)}`
								),
								label: m.common_open_billing()
							}
						: undefined
			})),
			expectedConfirm: previewResult.data.workspace_name
		};
	}
</script>

<ReauthDeleteDialog
	bind:open
	entityID={workspaceID}
	title={m.workspace_delete_title()}
	description={deletionPreview?.recovery_possible
		? m.workspace_delete_recovery_available()
		: m.workspace_delete_no_recovery()}
	confirmInputID="workspace-delete-name"
	confirmLabelFor={(name) => m.common_enter_exactly({ name: name || workspaceName })}
	passwordInputID="workspace-delete-password"
	{hasPassword}
	reauthAction="workspace.delete"
	previewLoader={loadWorkspacePreview}
	blockerTitle={m.workspace_delete_blockers_title()}
	confirmButtonLabel={m.workspace_delete_confirm()}
	fallbackPreviewError={m.workspace_delete_preview_failed()}
	fallbackDeleteError={m.workspace_delete_failed()}
	onDelete={(payload) =>
		onConfirm(workspaceID, {
			confirmName: payload.confirmText,
			currentPassword: payload.currentPassword,
			reauthGrant: payload.reauthGrant
		})}
>
	{#snippet preview()}
		{#if deletionPreview}
			<DeletionSummary
				rows={[
					{
						label: m.workspace_delete_removed_title(),
						lines: (deletionPreview.removed ?? []).map(impactMessage)
					},
					{
						label: m.workspace_delete_retained_title(),
						lines: (deletionPreview.retained ?? []).map(impactMessage)
					}
				]}
			/>
		{/if}
	{/snippet}
</ReauthDeleteDialog>
