<script lang="ts" module>
	import { appUrl } from '../_marketing';

	// The header and footer both show the count; one request serves every instance on a page.
	let starCountRequest: Promise<number | null> | undefined;
	export function loadStarCount() {
		// The app only answers the public site, so a local server shows a round sample count.
		if (import.meta.env.DEV) return Promise.resolve<number | null>(1500);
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
	 * Without a label the header pill always renders and reserves the count's width, so the
	 * navigation beside it never shifts when the count lands. With a label the count joins it.
	 */
	let { label, class: className = '' }: { label?: string; class?: string } = $props();

	let starCount = $state<number | null>(null);
	let loaded = $state(false);
	const count = $derived(starCount?.toLocaleString('en-US'));

	onMount(() => {
		let cancelled = false;
		void loadStarCount().then((count) => {
			if (cancelled) return;
			starCount = count;
			loaded = true;
		});
		return () => {
			cancelled = true;
		};
	});
</script>

<a
	href={githubUrl}
	target="_blank"
	rel="noreferrer"
	class={[
		'focus-ring inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium text-muted-foreground tabular-nums transition-colors hover:border-foreground/30 hover:bg-muted/70 hover:text-foreground [@media(pointer:coarse)]:min-h-11',
		className
	]}
	aria-label={label
		? undefined
		: count
			? `OpenPost on GitHub, ${count} stars`
			: 'Star OpenPost on GitHub'}
	title="OpenPost on GitHub"
	data-testid={label ? undefined : 'github-star-pill'}
>
	<Github class="size-3.5" aria-hidden="true" />
	{#if label}
		<span>{label}</span>
		{#if count}<span>{count}<span class="sr-only"> stars</span></span>{/if}
	{:else}
		<!-- Holds the count's width while it loads; "Star" stands in if it never arrives. -->
		<span class="count">{count ?? (loaded ? 'Star' : '')}</span>
	{/if}
</a>

<style>
	/* The hidden figure is as wide as the real one, so the pill is even on both sides. */
	.count {
		display: inline-grid;
		justify-items: center;
	}
	.count::after {
		content: '1,000';
		height: 0;
		overflow: hidden;
		visibility: hidden;
	}
</style>
