<script lang="ts">
	import { client } from '#lib/api/client.ts';
	import type { NormalizedAccountConnection } from '#lib/account-management-route.ts';
	import { m } from '#lib/paraglide/messages.js';
	import CredentialConnectDialog from './credential-connect-dialog.svelte';

	let {
		workspaceID,
		isCurrent,
		onClose,
		onConnected
	}: {
		workspaceID: string;
		isCurrent: () => boolean;
		onClose: () => void;
		onConnected: (connection: NormalizedAccountConnection) => Promise<void>;
	} = $props();

	let token = $state('');
	let channel = $state('');
	let loading = $state(false);
	let error = $state('');

	async function connect() {
		if (loading || !isCurrent()) return;
		loading = true;
		error = '';
		try {
			const { data } = await client.POST('/accounts/slack/channel', {
				body: { workspace_id: workspaceID, channel_id: channel.trim(), bot_token: token.trim() },
				cache: 'no-store'
			});
			if (!data) {
				error = m.accounts_slack_failed();
				return;
			}
			token = '';
			await onConnected({
				workspaceID: data.workspace_id,
				accountIDs: data.account_ids ?? [],
				openFreshComposer: data.open_fresh_composer
			});
		} catch {
			// Never render a provider or proxy error containing a submitted credential.
			error = m.accounts_slack_failed();
		} finally {
			loading = false;
		}
	}
</script>

<CredentialConnectDialog
	bind:open={
		() => true,
		(value) => {
			if (!value && !loading) onClose();
		}
	}
	title={m.accounts_connect_slack()}
	description={m.accounts_slack_help()}
	fields={[
		{
			id: 'slack-channel',
			label: m.accounts_slack_channel(),
			placeholder: 'C0123456789',
			autocomplete: 'off',
			get value() {
				return channel;
			},
			set value(next) {
				channel = next;
			}
		},
		{
			id: 'slack-bot-token',
			label: m.accounts_slack_token(),
			kind: 'password',
			autocomplete: 'off',
			placeholder: 'xoxb-…',
			get value() {
				return token;
			},
			set value(next) {
				token = next;
			}
		}
	]}
	{loading}
	{error}
	onSubmit={connect}
	onErrorDismiss={() => (error = '')}
/>
