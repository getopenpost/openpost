<script lang="ts" generics="T extends { id: string }">
	import type { Snippet } from 'svelte';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { accountSearch } from './search';

	let {
		accounts,
		searchText,
		children,
		query = $bindable(''),
		showSearch = true,
		bounded = true,
		columns = 'auto',
		emptyLabel = m.compose_no_accounts()
	}: {
		accounts: T[];
		searchText: (account: T) => string;
		children: Snippet<[T]>;
		query?: string;
		showSearch?: boolean;
		bounded?: boolean;
		columns?: 'auto' | 'single';
		emptyLabel?: string;
	} = $props();

	const visibleAccounts = $derived.by(() => {
		if (!query.trim()) return accounts;
		const matches = accountSearch(query);
		return accounts.filter((account) => matches(searchText(account)));
	});

	let search = $state<HTMLInputElement | null>(null);
	let results: HTMLDivElement;

	const checkbox = '[role="checkbox"]:enabled';

	function moveFocus(target: HTMLElement, down: boolean) {
		const rows = Array.from(results.querySelectorAll<HTMLElement>(checkbox));
		const index = rows.indexOf(target);
		if (down) rows[index + 1]?.focus();
		else if (target === search) rows.at(-1)?.focus();
		else (rows[index - 1] ?? search)?.focus();
	}

	function clearSearch(event: KeyboardEvent) {
		if (search && query) {
			event.preventDefault();
			event.stopPropagation();
			query = '';
			search?.focus();
		}
	}

	function selectAccount(target: HTMLElement) {
		const choice = target === search ? results.querySelector<HTMLElement>(checkbox) : target;
		choice?.click();
	}

	function isShortcut(event: KeyboardEvent) {
		return event.isComposing || event.altKey || event.ctrlKey || event.metaKey;
	}

	function handleKey(event: KeyboardEvent) {
		if (isShortcut(event)) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		if (target !== search && !target.matches(checkbox)) return;
		if (event.key === 'Escape') return clearSearch(event);
		if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key !== 'Enter') return moveFocus(target, event.key === 'ArrowDown');
		if (!event.repeat) selectAccount(target);
	}
</script>

<div
	class="account-picker-list min-w-0 space-y-2"
	class:bounded
	class:single-column={columns === 'single'}
	onkeydowncapture={handleKey}
>
	{#if showSearch && (accounts.length >= 8 || query)}
		<Input
			type="search"
			bind:ref={search}
			bind:value={query}
			aria-label={m.account_picker_search()}
			placeholder={m.account_picker_search()}
		/>
	{/if}
	<div class="account-picker-results" bind:this={results}>
		<div class="account-picker-grid">
			{#each visibleAccounts as account (account.id)}
				{@render children(account)}
			{:else}
				<p class="col-span-full px-2 py-3 text-sm text-muted-foreground" role="status">
					{query.trim() ? m.account_picker_no_matches() : emptyLabel}
				</p>
			{/each}
		</div>
	</div>
</div>

<style>
	.account-picker-list {
		container-type: inline-size;
	}
	.account-picker-results {
		min-width: 0;
	}
	.bounded .account-picker-results {
		max-height: min(24rem, 55dvh);
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-gutter: stable;
	}
	.account-picker-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.25rem 0.75rem;
	}
	@container (min-width: 28rem) {
		.account-picker-list:not(.single-column) .account-picker-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
