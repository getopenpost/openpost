<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { get } from 'svelte/store';
	import ReauthDeleteDialog, {
		type ReauthDeletePreviewSummary
	} from '#lib/components/reauth-delete-dialog.svelte';
	import { Button } from '@openpost/ui/components/button';
	import DeletionSummary from '#lib/components/deletion-summary.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { client } from '#lib/api/client.ts';
	import { organizationQueryKeys, workspaceSettingsQueryKeys } from '@openpost/query-catalog';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { components } from '#lib/api/types.js';

	type Preview = components['schemas']['OrganizationDeletionPreview'];
	type Blocker = components['schemas']['WorkspaceDeletionBlocker'];

	interface Props {
		open?: boolean;
		organizationID: string;
		organizationName: string;
		hasPassword: boolean;
		onConfirm: (
			organizationID: string,
			confirmation: {
				confirmName: string;
				currentPassword: string;
				reauthGrant?: string;
			}
		) => void | boolean | Promise<void | boolean>;
	}

	let {
		open = $bindable(false),
		organizationID,
		organizationName,
		hasPassword,
		onConfirm
	}: Props = $props();
	let deletionPreview = $state<Preview | null>(null);
	let cancellingCheckouts = $state(false);

	function blockerMessage(blocker: Blocker): string {
		switch (blocker.code) {
			case 'active_billing':
				return m.organization_delete_blocker_active_billing();
			case 'pending_billing_checkout':
				return m.organization_delete_blocker_pending_billing_checkout();
			case 'pending_ownership_transfer':
				return m.organization_delete_blocker_ownership_transfer();
			case 'pending_external_writes':
				return m.organization_delete_blocker_pending_external_writes();
			case 'pending_cleanup':
				return m.organization_delete_blocker_pending_cleanup();
			default:
				return blocker.message;
		}
	}

	function impactMessage(item: string): string {
		switch (item) {
			case 'organization_memberships':
			case 'workspace_memberships':
				return m.organization_delete_members();
			case 'organization_credentials':
				return m.organization_delete_access_credentials();
			case 'required_audit_evidence':
				return m.organization_delete_retained_audit();
			case 'required_billing_evidence':
				return m.organization_delete_retained_billing();
			case 'content':
				return m.organization_delete_loss_content();
			case 'connected_accounts':
			case 'media':
			case 'settings':
				return m.workspace_delete_removed_assets();
			default:
				return item;
		}
	}

	/** Work that has not finished, without the kinds that have. */
	function runningWork(work: Preview['pending_work']): string[] {
		const writes = work.pending_provider_writes ?? 0;
		const jobs = work.pending_jobs ?? 0;
		const cleanup = work.pending_cleanup_jobs ?? 0;
		return [
			writes > 0 && m.organization_delete_pending_provider_writes({ count: writes }),
			jobs > 0 && m.organization_delete_pending_jobs({ count: jobs }),
			cleanup > 0 && m.organization_delete_pending_cleanup_jobs({ count: cleanup })
		].filter((line) => line !== false);
	}

	function billingStateLabel(state: string): string {
		const normalized = state.toLowerCase();
		if (normalized === 'none') return m.settings_billing_status_none();
		if (normalized === 'active') return m.settings_billing_status_active();
		if (normalized === 'trialing') return m.settings_billing_status_trialing();
		if (normalized === 'past_due') return m.settings_billing_status_past_due();
		if (normalized === 'canceled' || normalized === 'cancelled') {
			return m.settings_billing_status_canceled();
		}
		return state;
	}

	async function loadOrganizationPreview(
		targetOrganizationID: string,
		isCurrent: () => boolean
	): Promise<ReauthDeletePreviewSummary> {
		deletionPreview = null;
		const previewResult = await client.GET('/organizations/{id}/deletion-preview', {
			params: { path: { id: targetOrganizationID } }
		});
		if (previewResult.error || !previewResult.data) {
			throw new Error(previewResult.error?.detail ?? m.organization_delete_preview_failed());
		}
		if (!isCurrent()) return { blockers: [], expectedConfirm: '' };
		deletionPreview = previewResult.data;
		const billedWorkspaceID = previewResult.data.workspaces?.[0]?.workspace_id;
		return {
			blockers: (previewResult.data.blockers ?? []).map((blocker) => ({
				key: blocker.code,
				message: blockerMessage(blocker),
				link:
					blocker.code === 'active_billing' && billedWorkspaceID
						? {
								href: resolveAppPath(
									`/settings?tab=plan&workspace=${encodeURIComponent(billedWorkspaceID)}`
								),
								label: m.common_open_billing()
							}
						: undefined
			})),
			expectedConfirm: previewResult.data.organization_name
		};
	}

	async function cancelPendingCheckouts(actions: {
		reloadPreview: () => Promise<void>;
		reportError: (message: string) => void;
	}) {
		const targetOrganizationID = organizationID;
		const actorID = get(auth).user?.id ?? '';
		const workspaceIDs = (deletionPreview?.workspaces ?? []).map(
			(workspace) => workspace.workspace_id
		);
		if (!targetOrganizationID || !actorID) return;
		const isSameActor = () => get(auth).user?.id === actorID;
		const isCurrentDialog = () => isSameActor() && open && organizationID === targetOrganizationID;
		cancellingCheckouts = true;
		try {
			const result = await client.DELETE('/organizations/{id}/billing-checkout-attempts/pending', {
				params: { path: { id: targetOrganizationID } }
			});
			if (result.error) {
				throw new Error(result.error.detail ?? m.organization_delete_checkout_cancel_failed());
			}
			if (!isSameActor()) return;
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.auditRoot(targetOrganizationID)
				}),
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.instanceAuditRoot()
				}),
				...workspaceIDs.map((workspaceID) =>
					queryClient.invalidateQueries({
						queryKey: workspaceSettingsQueryKeys.setup(workspaceID),
						exact: true
					})
				)
			]);
			if (!isCurrentDialog()) return;
			await actions.reloadPreview();
		} catch (cause) {
			if (isCurrentDialog()) {
				actions.reportError(toUserMessage(cause, m.organization_delete_checkout_cancel_failed()));
			}
		} finally {
			cancellingCheckouts = false;
		}
	}
</script>

<ReauthDeleteDialog
	bind:open
	entityID={organizationID}
	title={m.organization_delete_title()}
	description={m.organization_delete_no_recovery()}
	confirmInputID="organization-delete-name"
	confirmLabelFor={(name) => m.common_enter_exactly({ name: name || organizationName })}
	passwordInputID="organization-delete-password"
	{hasPassword}
	reauthAction="organization.delete"
	previewLoader={loadOrganizationPreview}
	blockerTitle={m.workspace_delete_blockers_title()}
	confirmButtonLabel={m.organization_delete_confirm()}
	fallbackPreviewError={m.organization_delete_preview_failed()}
	fallbackDeleteError={m.organization_delete_failed()}
	externalBusy={cancellingCheckouts}
	onDelete={(payload) =>
		onConfirm(organizationID, {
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
						label: m.common_workspaces(),
						lines: [
							new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(
								(deletionPreview.workspaces ?? []).map((item) => item.workspace_name)
							)
						].filter(Boolean)
					},
					{
						label: m.workspace_delete_removed_title(),
						lines: [
							...(deletionPreview.irreversible_loss ?? []),
							...(deletionPreview.access_effects ?? [])
						]
							.filter((item) => item !== 'workspaces')
							.map(impactMessage)
					},
					{
						label: m.workspace_delete_retained_title(),
						lines: (deletionPreview.retained ?? []).map(impactMessage)
					},
					{
						label: m.settings_billing(),
						lines:
							deletionPreview.billing_state.toLowerCase() === 'none'
								? []
								: [billingStateLabel(deletionPreview.billing_state)]
					},
					{ label: m.deletion_running(), lines: runningWork(deletionPreview.pending_work) }
				]}
			/>
		{/if}
	{/snippet}
	{#snippet extraBlockerActions(actions)}
		{#if (deletionPreview?.blockers ?? []).some((blocker) => blocker.code === 'pending_billing_checkout')}
			<Button
				variant="outline"
				size="sm"
				disabled={actions.busy || cancellingCheckouts}
				onclick={() => void cancelPendingCheckouts(actions)}
				>{m.organization_delete_cancel_pending_checkout()}</Button
			>
		{/if}
	{/snippet}
</ReauthDeleteDialog>
