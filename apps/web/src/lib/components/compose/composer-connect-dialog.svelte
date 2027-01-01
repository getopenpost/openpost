<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	// Connects an account without leaving the composer. Credential providers
	// finish in place and hand back the new account IDs; OAuth providers leave
	// for the provider and the draft is already saved (and kept on this device).
	import * as Dialog from '@openpost/ui/components/dialog';
	import AccountManagement from '#lib/components/account-management.svelte';
	import type { AccountManagementContinuation } from '#lib/account-management.ts';
	import { rememberAccountManagementContinuation } from '#lib/account-management-route.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { goto } from '$app/navigation';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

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
			navigateTo(continuation.url);
			return;
		}
		void goto(resolveAppPath(continuation.href));
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content size="wide" data-testid="composer-connect-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.common_connect_an_account()}</Dialog.Title>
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
