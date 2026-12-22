<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import type { Snippet } from 'svelte';
	import { live } from '../../motion/live';

	/** A flat colour with one sentence and one moving scene. */
	let {
		id,
		title,
		text,
		href,
		link,
		tone,
		onlive,
		scene,
		children
	}: {
		id: string;
		title: string;
		text: string;
		href: string;
		/** Accessible name for the corner link. */
		link: string;
		tone: 'violet' | 'blue' | 'ink' | 'green' | 'orange';
		onlive?: (live: boolean) => void;
		/** What the tile draws behind its content. Every tile draws something else. */
		scene?: Snippet;
		children: Snippet;
	} = $props();
</script>

<article class="tile {tone}" aria-labelledby="{id}-title" use:live={onlive}>
	{#if scene}<div class="scene">{@render scene()}</div>{/if}
	<div class="copy">
		<h3 id="{id}-title">{title}</h3>
		<p>{text}</p>
	</div>
	<a class="corner" {href} aria-label={link} title={link} data-sveltekit-reload>
		<ArrowUpRight size={20} aria-hidden="true" />
	</a>
	<div class="visual">{@render children()}</div>
</article>

<style>
	.tile {
		position: relative;
		isolation: isolate;
		overflow: clip;
		display: flex;
		min-width: 0;
		height: 100%;
		min-height: 27rem;
		flex-direction: column;
		border-radius: 1rem;
		background: var(--tile);
		color: #fffaf0;
	}
	.scene {
		position: absolute;
		z-index: -1;
		inset: 0;
	}
	.violet {
		--tile: #5a41b4;
	}
	.blue {
		--tile: #17529c;
	}
	.ink {
		--tile: #17120f;
	}
	.green {
		--tile: #17402f;
	}
	.orange {
		--tile: #b94700;
	}
	.copy {
		padding: clamp(1.25rem, 2.4vw, 2rem);
		padding-inline-end: 4.5rem;
	}
	h3 {
		font-size: clamp(1.625rem, 2.5vw, 2.25rem);
		font-weight: 600;
		line-height: 1.05;
		letter-spacing: -0.035em;
		text-wrap: balance;
	}
	p {
		margin-top: 0.625rem;
		max-width: 38ch;
		font-size: 1.0625rem;
		line-height: 1.45;
		text-wrap: pretty;
	}
	.corner {
		position: absolute;
		inset-block-start: clamp(0.75rem, 1.8vw, 1.5rem);
		inset-inline-end: clamp(0.75rem, 1.8vw, 1.5rem);
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		border-radius: 999px;
		background: color-mix(in oklab, currentColor 14%, transparent);
		transition: background-color 160ms var(--marketing-ease-out);
	}
	.corner:focus-visible {
		outline: 2px solid currentColor;
		outline-offset: 3px;
	}
	@media (hover: hover) and (pointer: fine) {
		.corner:hover {
			background: color-mix(in oklab, currentColor 28%, transparent);
		}
	}
	.visual {
		position: relative;
		flex: 1;
		min-height: 0;
	}
</style>
