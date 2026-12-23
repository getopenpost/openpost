<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { LinkRow } from './link-tracking.svelte';

	let {
		rows,
		disabled = false,
		onclick
	}: { rows: LinkRow[]; disabled?: boolean; onclick: () => void } = $props();

	const tracked = $derived(rows.filter((row) => row.accounts.some(({ link }) => link)).length);
	const total = $derived(
		rows.filter((row) => row.eligibility === 'ready' || row.accounts.some(({ link }) => link))
			.length
	);
</script>

{#if rows.length > 0}
	<button
		type="button"
		class={[
			'flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 md:min-h-8 [@media(pointer:coarse)]:min-h-11',
			tracked ? 'text-foreground' : 'text-muted-foreground'
		]}
		{disabled}
		{onclick}
		aria-haspopup="dialog"
		data-testid="composer-links"
	>
		<ThemeIcon role="link" class="size-4" />
		{#if !tracked}
			{m.compose_links_title()}
		{:else if tracked < total}
			{m.compose_links_tracked_partial({ count: tracked, total })}
		{:else}
			{m.compose_links_tracked_count({ count: tracked })}
		{/if}
	</button>
{/if}
