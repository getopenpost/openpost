<script lang="ts" module>
	import { appUrl } from '../_marketing';

	// The header and footer both show the count; one request serves every instance on a page.
	let starCountRequest: Promise<number | null> | undefined;
	function loadStarCount() {
		starCountRequest ??= fetch(`${appUrl}/api/v1/github-stars`, { cache: 'no-store' })
			.then(async (response) => {
				if (!response.ok) return null;
				// SAFETY: The value is checked for an integer and non-negative range immediately below.
				const data = (await response.json()) as { count?: number };
				const count = data.count;
				if (count === undefined || !Number.isSafeInteger(count) || count < 0) return null;
				return count;
			})
			.catch(() => null);
		return starCountRequest;
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import Github from '@lucide/svelte/icons/github';
	import { githubUrl } from '../_marketing';

	/**
	 * With a label the link always renders (as a button) and the count joins it once loaded.
	 * `compact` always renders a small mark-and-number pill whose number slot keeps its width,
	 * showing "Star" until the count arrives (or if it never does).
	 */
	let {
		label,
		compact = false,
		class: className = ''
	}: { label?: string; compact?: boolean; class?: string } = $props();

	let starCount = $state<number | null>(null);
	const compactCount = $derived(
		starCount === null
			? 'Star'
			: new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(
					starCount
				)
	);

	onMount(() => {
		let cancelled = false;
		void loadStarCount().then((count) => {
			if (!cancelled) starCount = count;
		});
		return () => {
			cancelled = true;
		};
	});
</script>

{#if compact}
	<a
		href={githubUrl}
		target="_blank"
		rel="noreferrer"
		class={[
			'focus-ring inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium text-muted-foreground tabular-nums transition-colors hover:border-foreground/30 hover:bg-muted/70 hover:text-foreground [@media(pointer:coarse)]:h-11',
			className
		]}
		aria-label={starCount === null
			? 'Star OpenPost on GitHub'
			: `OpenPost on GitHub, ${starCount.toLocaleString('en-US')} stars`}
		title="OpenPost on GitHub"
		data-testid="github-star-pill"
	>
		<Github class="size-4" aria-hidden="true" />
		<span class="compact-count">{compactCount}</span>
	</a>
{:else if label}
	<a
		href={githubUrl}
		target="_blank"
		rel="noreferrer"
		class={[
			'focus-ring inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md border px-3.5 text-sm font-medium tabular-nums transition-colors',
			className
		]}
	>
		<Github class="size-4" aria-hidden="true" />
		{label}
		{#if starCount !== null}
			<span class="star-count rounded-full px-2 py-0.5 text-xs"
				>{starCount}<span class="sr-only"> stars</span></span
			>
		{/if}
	</a>
{:else if starCount !== null}
	<a
		href={githubUrl}
		target="_blank"
		rel="noreferrer"
		class="focus-ring inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium text-muted-foreground tabular-nums transition-colors hover:border-foreground/30 hover:bg-muted/70 hover:text-foreground"
		aria-label="OpenPost on GitHub"
		title="OpenPost on GitHub"
		data-testid="github-star-pill"
	>
		<Github class="size-3.5" aria-hidden="true" />
		<span>{starCount}</span>
	</a>
{/if}

<style>
	/* Wide enough for "Star" or "9.9K", so the pill never changes width when the count lands. */
	.compact-count {
		display: inline-block;
		min-width: 4.2ch;
		text-align: start;
	}
	.star-count {
		background: color-mix(in oklch, currentColor 10%, transparent);
	}
</style>
