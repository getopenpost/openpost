<script lang="ts">
	import { resolve } from '$app/paths';
	import Store from '@lucide/svelte/icons/store';
	import { availableChannelCount, availablePlatforms } from '../../_marketing';
	import PlatformGlyph from '../PlatformGlyph.svelte';
	import { reveal } from '../motion/reveal';
</script>

<section class="strip marketing-shell" aria-labelledby="channels-title">
	<h2 id="channels-title">{availableChannelCount} channels, one login to remember</h2>
	<ul use:reveal={{ kind: 'fade' }}>
		{#each availablePlatforms as platform (platform.slug)}
			<li>
				<a class="focus-ring" href={resolve(`platforms/${platform.slug}`)} title={platform.name}>
					<span class="sr-only">{platform.name} publishing guide</span>
					{#if platform.slug === 'googlebusiness'}
						<Store class="glyph" aria-hidden="true" />
					{:else}
						<PlatformGlyph platform={platform.slug} class="glyph" />
					{/if}
				</a>
			</li>
		{/each}
	</ul>
</section>

<style>
	.strip {
		display: grid;
		justify-items: center;
		gap: 1rem;
	}
	h2 {
		font-size: 1rem;
		font-weight: 500;
		text-align: center;
		text-wrap: balance;
		color: var(--muted-foreground);
	}
	ul {
		display: grid;
		grid-template-columns: repeat(6, 2.75rem);
		justify-content: center;
		gap: 0.25rem 0.5rem;
	}
	a {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		border-radius: 0.75rem;
		color: color-mix(in oklab, var(--foreground) 62%, transparent);
		transition:
			color var(--theme-duration-normal, 160ms) var(--marketing-ease-out),
			background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	a :global(.glyph) {
		width: 1.5rem;
		height: 1.5rem;
	}
	@media (hover: hover) and (pointer: fine) {
		a:hover {
			background: var(--muted);
			color: var(--foreground);
		}
	}
	@media (min-width: 48rem) {
		ul {
			grid-template-columns: repeat(9, 2.75rem);
			column-gap: 1.25rem;
		}
	}
	@media (min-width: 72rem) {
		ul {
			grid-template-columns: repeat(18, 2.75rem);
			column-gap: 1.125rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		a {
			transition: none;
		}
	}
</style>
