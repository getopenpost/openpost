<script lang="ts">
	// Connects an account without leaving the composer. Credential providers
	// finish in place and hand back the new account IDs; OAuth providers leave
	// for the provider and the draft is already saved (and kept on this device).
	import * as Dialog from '$lib/components/ui/dialog';
	import AccountManagement from '$lib/components/account-management.svelte';
	import type { AccountManagementContinuation } from '$lib/account-management';
	import { rememberAccountManagementContinuation } from '$lib/account-management-route';
	import { resolveAppPath } from '$lib/app-path';
	import { goto } from '$app/navigation';
	import { ui } from '$lib/stores/ui.svelte';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		onConnected
	}: { open?: boolean; onConnected: (accountIDs: string[]) => void } = $props();

	const links = {
		createWorkspaceHref: '/',
		billingHref: '/settings?tab=plan',
		mastodonCallbackHref: '/accounts/mastodon/callback',
		pixelfedCallbackHref: '/accounts/pixelfed/callback'
	};

	function continueConnection(continuation: AccountManagementContinuation) {
		rememberAccountManagementContinuation(continuation);
		if (continuation.kind === 'external-oauth') {
			window.location.assign(continuation.url);
			return;
		}
		void goto(resolveAppPath(continuation.href));
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-2xl" data-testid="composer-connect-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.compose_connect_account_title()}</Dialog.Title>
			<Dialog.Description>{m.compose_connect_account_description()}</Dialog.Description>
		</Dialog.Header>
		<AccountManagement
			connectOnly
			workspace={workspaceCtx.currentWorkspace}
			workspaces={workspaceCtx.workspaces}
			{links}
			onContinue={continueConnection}
			onAccountsChanged={() => ui.refreshWorkspaceSetup()}
			onConnected={(accountIDs) => {
				open = false;
				onConnected(accountIDs);
			}}
		/>
	</Dialog.Content>
</Dialog.Root>
