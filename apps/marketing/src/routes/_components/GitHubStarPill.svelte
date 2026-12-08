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
	 * Without a label the pill shows only once the count has loaded. With a label the link
	 * always renders and the count joins it.
	 */
	let { label, class: className = '' }: { label?: string; class?: string } = $props();

	let starCount = $state<number | null>(null);
	const count = $derived(starCount?.toLocaleString('en-US'));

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

{#if label || starCount !== null}
	<a
		href={githubUrl}
		target="_blank"
		rel="noreferrer"
		class={[
			'focus-ring inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium text-muted-foreground tabular-nums transition-colors hover:border-foreground/30 hover:bg-muted/70 hover:text-foreground [@media(pointer:coarse)]:min-h-11',
			className
		]}
		aria-label={label ? undefined : 'OpenPost on GitHub'}
		title="OpenPost on GitHub"
		data-testid={label ? undefined : 'github-star-pill'}
	>
		<Github class="size-3.5" aria-hidden="true" />
		{#if label}<span>{label}</span>{/if}
		{#if count}<span>{count}<span class="sr-only"> stars</span></span>{/if}
	</a>
{/if}
