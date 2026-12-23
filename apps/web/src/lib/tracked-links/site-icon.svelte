<!-- The site a link leads to: its own icon, our mark for a network, or its first letter. -->
<script lang="ts">
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import type { TrackedLink } from '#lib/query/tracked-links.ts';
	import { currentDestination } from './format.ts';
	import { siteInitial, siteNetwork, siteTone } from './sites.ts';
	import { parseDestination } from './utm.ts';

	let {
		link,
		size = 'md'
	}: {
		link: Pick<TrackedLink, 'destination' | 'icon_url' | 'next_destination' | 'switch_at'>;
		size?: 'sm' | 'md';
	} = $props();

	const host = $derived(parseDestination(currentDestination(link))?.hostname ?? '');
	const network = $derived(siteNetwork(host));
	// The stored icon belongs to the first destination, so a link that moved to another site drops it.
	const source = $derived(
		!network && host === parseDestination(link.destination)?.hostname ? link.icon_url : undefined
	);
	let loaded = $state('');
</script>

<span class={['site', size]} style:--tone={`var(--chart-${siteTone(host)})`} aria-hidden="true">
	{#if network}
		<PlatformIcon platform={network} class={size === 'sm' ? 'size-3.5' : 'size-4.5'} />
	{:else}
		{#if loaded !== source || !source}<span class="letter">{siteInitial(host)}</span>{/if}
		{#if source}
			<img
				src={source}
				alt=""
				loading="lazy"
				decoding="async"
				draggable="false"
				class:loaded={loaded === source}
				onload={() => (loaded = source)}
			/>
		{/if}
	{/if}
</span>

<style>
	.site {
		position: relative;
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border-radius: var(--theme-radius-md);
		background: var(--card);
	}
	.site::after {
		position: absolute;
		inset: 0;
		border: 1px solid var(--border);
		border-radius: inherit;
		content: '';
	}
	.md {
		width: 2.25rem;
		height: 2.25rem;
	}
	.sm {
		width: 1.5rem;
		height: 1.5rem;
		border-radius: var(--theme-radius-sm);
	}
	.letter {
		display: flex;
		width: 100%;
		height: 100%;
		align-items: center;
		justify-content: center;
		background: color-mix(in oklab, var(--tone) 14%, var(--card));
		color: color-mix(in oklab, var(--tone) 72%, var(--foreground));
		font-size: 0.875rem;
		font-weight: 600;
	}
	.sm .letter {
		font-size: 0.8125rem;
	}
	/* Sites draw their icons for a white tab, so they keep one in both schemes. */
	img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		padding: 0.4375rem;
		background: white;
		object-fit: contain;
		opacity: 0;
	}
	img.loaded {
		opacity: 1;
	}
	.sm img {
		padding: 0.25rem;
	}
</style>
