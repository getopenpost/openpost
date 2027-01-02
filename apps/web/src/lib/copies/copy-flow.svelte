<!-- The account posts are copied from and the ones they go to. Decorative: a sentence says the same. -->
<script lang="ts">
	import type { SocialAccount } from '@openpost/query-catalog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { accountName } from './copy-text.ts';

	let {
		from,
		to,
		accounts
	}: { from: string; to: readonly string[]; accounts: readonly SocialAccount[] } = $props();

	const shown = $derived(to.length > 3 ? 2 : 3);
</script>

{#snippet mark(id: string)}
	{@const account = accounts.find((item) => item.id === id)}
	{#if account}
		<SocialAccountAvatar
			name={accountName(account)}
			platform={account.platform}
			avatarUrl={account.account_avatar_url}
		/>
	{:else}
		<span class="size-8 shrink-0 rounded-full border border-dashed border-muted-foreground"></span>
	{/if}
{/snippet}

<span class="flex items-center gap-2" aria-hidden="true">
	{@render mark(from)}
	<ThemeIcon role="arrow-right" class="size-4 shrink-0 text-muted-foreground" />
	{#each to.slice(0, shown) as id (id)}{@render mark(id)}{:else}{@render mark('')}{/each}
	{#if to.length > shown}
		<span class="text-xs text-muted-foreground tabular-nums">+{to.length - shown}</span>
	{/if}
</span>
