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

	/** With a label the link always renders (as a button) and the count joins it once loaded. */
	let { label, class: className = '' }: { label?: string; class?: string } = $props();

	let starCount = $state<number | null>(null);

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

{#if label}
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
	.star-count {
		background: color-mix(in oklch, currentColor 10%, transparent);
	}
</style>
