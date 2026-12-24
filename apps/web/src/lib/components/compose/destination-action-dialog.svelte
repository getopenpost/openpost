<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import AccountPickerList from '../account-picker/list.svelte';
	import AccountPickerRow from '../account-picker/row.svelte';
	import type { ComposerDestinationAction } from './destination-action.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';

	interface Props {
		action: ComposerDestinationAction;
		accounts: SocialAccount[];
		/** The account whose version is the source; it is not offered as a target. */
		activeAccountId: string | null;
		uploadsPending: boolean;
		accountLabel: (account: SocialAccount) => string;
	}

	let { action, accounts, activeAccountId, uploadsPending, accountLabel }: Props = $props();
	const targets = $derived(accounts.filter((account) => account.id !== activeAccountId));
</script>

<Dialog.Root bind:open={action.destinationActionOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>
				{action.destinationAction === 'copy' ? m.compose_copy_rendition() : m.compose_apply_media()}
			</Dialog.Title>
			<Dialog.Description>
				{action.destinationAction === 'copy'
					? m.compose_copy_rendition_description()
					: m.compose_apply_media_description()}
			</Dialog.Description>
		</Dialog.Header>
		<AccountPickerList accounts={targets} searchText={accountLabel} columns="single">
			{#snippet children(account)}
				<AccountPickerRow
					class="-mx-2 rounded-md px-2 hover:bg-muted"
					name={accountLabel(account)}
					platform={account.platform}
					avatarUrl={account.account_avatar_url}
					selected={action.destinationActionTargetIds.includes(account.id)}
					disabled={uploadsPending}
					onToggle={() => action.toggleDestinationActionTarget(account.id)}
				/>
			{/snippet}
		</AccountPickerList>
		{#if action.destinationCopyError}
			<InlineNotice tone="error" message={action.destinationCopyError} />
		{/if}
		<Dialog.Footer>
			<Button
				type="button"
				variant="outline"
				onclick={() => (action.destinationActionOpen = false)}
			>
				{m.common_cancel()}
			</Button>
			<Button
				type="button"
				disabled={uploadsPending || action.destinationActionTargetIds.length === 0}
				onclick={action.applyDestinationAction}
			>
				{action.destinationAction === 'copy' ? m.common_copy() : m.media_apply()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
