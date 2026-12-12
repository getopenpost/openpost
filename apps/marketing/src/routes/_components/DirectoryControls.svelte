<script lang="ts" generics="Category extends string">
	import { Search } from '@lucide/svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { NativeSelect } from '@openpost/ui/components/native-select';
	import { onMount } from 'svelte';

	let {
		kind,
		categories,
		category = $bindable(),
		query = $bindable(),
		count
	}: {
		kind: 'tool' | 'resource';
		categories: readonly Category[];
		category: Category;
		query: string;
		count: number;
	} = $props();

	let ready = $state(false);
	const filterLabel = $derived(`Filter ${kind}s by category`);
	let search: HTMLInputElement | null = $state(null);
	onMount(() => {
		ready = true;
	});

	function reset() {
		query = '';
		category = categories[0];
		search?.focus();
	}
</script>

<div class="controls">
	<div class="search">
		<Search size={18} aria-hidden="true" />
		<Input
			type="search"
			aria-label={kind === 'tool' ? 'Search free tools' : 'Search guides and comparisons'}
			placeholder="Search"
			disabled={!ready}
			bind:ref={search}
			bind:value={query}
		/>
	</div>
	<p role="status">{count} {kind}{count === 1 ? '' : 's'}</p>
	<NativeSelect
		class="category-picker"
		aria-label={filterLabel}
		disabled={!ready}
		bind:value={category}
	>
		{#each categories as item (item)}
			<option value={item}>{item}</option>
		{/each}
	</NativeSelect>
	<div class="categories" role="group" aria-label={filterLabel}>
		{#each categories as item (item)}
			<Button
				class="focus-ring"
				variant={category === item ? 'secondary' : 'ghost'}
				aria-pressed={category === item}
				disabled={!ready}
				onclick={() => (category = item)}>{item}</Button
			>
		{/each}
	</div>
</div>

{#if !count}
	<div class="empty">
		<h2>No {kind}s match that search.</h2>
		<Button variant="outline" onclick={reset}>Show all {kind}s</Button>
	</div>
{/if}

<style>
	.controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 16px;
		padding-block: 12px;
		border-block: 1px solid var(--border);
	}
	.search {
		position: relative;
		flex: 1 1 260px;
		max-width: 400px;
		min-width: 0;
	}
	.search > :global(svg) {
		position: absolute;
		inset-block-start: 13px;
		inset-inline-start: 14px;
		color: var(--muted-foreground);
		pointer-events: none;
	}
	.search :global(input) {
		padding-inline-start: 42px;
		min-height: 44px;
		font-size: 16px;
	}
	.controls :global(.category-picker) {
		display: none;
	}
	.categories {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.categories :global(button) {
		min-height: 44px;
		flex: none;
	}
	[role='status'] {
		order: 1;
		margin-inline-start: auto;
		font-size: 14px;
		color: var(--muted-foreground);
	}
	.empty {
		padding-block: 40px;
	}
	.empty h2 {
		font-size: 22px;
		font-weight: 550;
		margin-bottom: 16px;
	}
	@media (max-width: 1199px) {
		.search {
			max-width: none;
			flex-basis: 0;
		}
		.categories {
			order: 2;
			flex: 0 0 100%;
		}
	}
	@media (max-width: 899px) {
		.categories {
			display: none;
		}
		.controls :global(.category-picker) {
			display: block;
			order: 2;
			min-height: 44px;
			font-size: 16px;
		}
	}
</style>
