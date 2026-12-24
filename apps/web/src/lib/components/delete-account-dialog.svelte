<script lang="ts">
	import { get } from 'svelte/store';
	import ReauthDeleteDialog from '#lib/components/reauth-delete-dialog.svelte';
	import DeletionSummary from '#lib/components/deletion-summary.svelte';
	import { client, type AccountDeletionImpact } from '#lib/api/client.ts';
	import { apiProblem, errorStatus, UserFacingError } from '#lib/errors.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	interface Props {
		open?: boolean;
		email: string;
		impact: AccountDeletionImpact;
		hasPassword: boolean;
		reauthProviderID?: string;
		hasPasskey?: boolean;
		onDeleted: () => void | Promise<void>;
	}

	let {
		open = $bindable(false),
		email,
		impact,
		hasPassword,
		reauthProviderID = '',
		hasPasskey = false,
		onDeleted
	}: Props = $props();

	const blockers = $derived(
		(impact.blockers ?? []).map((blocker) => {
			const key = `${blocker.code}${blocker.organization_id ?? ''}${blocker.workspace_id ?? ''}`;
			const workspace = workspaceCtx.workspaces.find(
				(candidate) => candidate.organization_id === blocker.organization_id
			);
			if (blocker.code !== 'active_billing' || !workspace) return { key, message: blocker.message };
			return {
				key,
				message: m.settings_delete_blocker_billing({ workspace: workspace.name }),
				link: {
					href: resolveAppPath(`/settings?tab=plan&workspace=${encodeURIComponent(workspace.id)}`),
					label: m.common_open_billing()
				}
			};
		})
	);
	const ownershipTransfers = $derived(impact.ownership_transfers ?? []);
	const instanceAdminTransfer = $derived(impact.instance_admin_transfer);

	async function deleteAccount(payload: {
		confirmText: string;
		currentPassword: string;
		reauthGrant?: string;
	}): Promise<boolean | void> {
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return false;
		const isCurrentDialog = () => open && get(auth).user?.id === actorID;
		const {
			data,
			error: responseError,
			response
		} = await client.DELETE('/auth/account', {
			body: {
				confirm_email: payload.confirmText.trim(),
				current_password: payload.currentPassword,
				reauth_grant: payload.reauthGrant
			}
		});
		if (responseError || !data?.deleted) {
			if (isCurrentDialog()) {
				const problem = apiProblem({ error: responseError, response });
				// A 401 here is the password check, not a lost session.
				if (errorStatus(problem) === 401 && payload.currentPassword) {
					throw new UserFacingError(m.workspace_delete_password_incorrect(), { cause: problem });
				}
				throw problem;
			}
			return false;
		}
		if (get(auth).user?.id !== actorID) return false;
		if (!isCurrentDialog()) return false;
		// Navigate while the session is still recognized so the layout guard does not
		// redirect to /login before the destination page loads; local state is cleared
		// even if navigation fails because the server already deleted the account.
		try {
			await onDeleted();
		} finally {
			auth.clearLocal();
			localStorage.removeItem('oauth_workspace_id');
			localStorage.removeItem('oauth_mastodon_server');
			localStorage.removeItem('oauth_mastodon_instance_url');
		}
	}
</script>

<ReauthDeleteDialog
	bind:open
	entityID={email}
	title={m.settings_delete_dialog_title()}
	description={m.settings_delete_dialog_description()}
	confirmInputID="delete-confirm-email"
	confirmLabelFor={() => m.settings_delete_confirm_email()}
	confirmMode="email"
	passwordInputID="delete-current-password"
	{hasPassword}
	reauthAction="account.delete"
	manageReauthCapabilities={false}
	{reauthProviderID}
	{hasPasskey}
	fallbackBlockers={blockers}
	fallbackExpectedConfirm={email}
	blockerTitle={m.workspace_delete_blockers_title()}
	confirmButtonLabel={m.settings_delete_account()}
	pendingButtonLabel={m.settings_delete_deleting()}
	fallbackPreviewError={m.settings_delete_failed()}
	fallbackDeleteError={m.settings_delete_failed()}
	onDelete={deleteAccount}
>
	{#snippet preview()}
		<DeletionSummary
			rows={[
				{
					label: m.workspace_delete_removed_title(),
					counts: [
						{ label: m.common_workspaces(), value: impact.workspaces },
						{ label: m.common_connected_accounts(), value: impact.social_accounts },
						{ label: m.common_posts(), value: impact.publications },
						{ label: m.common_media(), value: impact.media }
					]
				},
				{
					label: m.deletion_passed_on(),
					lines: [
						...ownershipTransfers.map((transfer) =>
							m.settings_delete_transfer_item({
								organization: transfer.organization_name,
								email: transfer.successor_email
							})
						),
						...(instanceAdminTransfer
							? [m.settings_delete_admin_transfer({ email: instanceAdminTransfer.successor_email })]
							: [])
					]
				}
			]}
		/>
	{/snippet}
</ReauthDeleteDialog>
