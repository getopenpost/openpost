<!-- In the details of an account: where its new posts go, or the way to set that up. -->
<script lang="ts">
	import { workspaceAccountsQueryOptions } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { createQuery } from '@tanstack/svelte-query';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { crosspostSettingsQuery } from '#lib/query/crossposts.ts';
	import { copySentence } from './copy-text.ts';

	let {
		workspaceID,
		accountID,
		canManage
	}: { workspaceID: string; accountID: string; canManage: boolean } = $props();

	const settings = createQuery(() => crosspostSettingsQuery(workspaceID));
	const accounts = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceID));
	// A query reports only what was read from it, so read both before deciding.
	const ready = $derived([settings.data, accounts.data].every(Boolean));
	const rules = $derived(
		settings.data?.rules?.filter((rule) => rule.origin_account_id === accountID) ?? []
	);
	const canStart = $derived(
		canManage &&
			(accounts.data?.length ?? 0) > 1 &&
			settings.data?.origins?.some((item) => item.account_id === accountID && item.available)
	);
</script>

<!-- A line about another page. When it cannot load, the account's own details are still complete. -->
{#if ready && accounts.data && (rules.length || canStart)}
	<section class="space-y-3" aria-labelledby="account-copies-heading">
		<h3 id="account-copies-heading" class="text-sm font-semibold">{m.copies_title()}</h3>
		<div class="divide-y rounded-lg border bg-card px-3">
			{#each rules as rule (rule.id)}
				{@render line(
					rule.enabled ? copySentence(rule, accounts.data) : m.copies_off(),
					m.purchase_choice_change(),
					`/workflows/copies?rule=${encodeURIComponent(rule.id)}`
				)}
			{:else}
				{@render line(
					m.copies_intro(),
					m.accounts_provider_admin_configure(),
					`/workflows/copies?from=${encodeURIComponent(accountID)}`
				)}
			{/each}
		</div>
	</section>
{/if}

{#snippet line(text: string, action: string, href: string)}
	<div class="flex flex-wrap items-center justify-between gap-3 py-3">
		<p class="min-w-0 flex-1 basis-48 text-sm wrap-anywhere">{text}</p>
		{#if canManage}
			<Button href={resolveAppPath(href)} variant="outline" size="sm">{action}</Button>
		{/if}
	</div>
{/snippet}
