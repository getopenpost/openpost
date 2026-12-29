<script lang="ts">
	import { mode } from 'mode-watcher';
	import { onMount } from 'svelte';
	import ThemeImage from '../ThemeImage.svelte';
	import { DISSOLVE_CELL, dissolveOrder, packColor, paintDissolve } from './dissolve';

	/** The coast behind the product window: morning in the light scheme, last light in the dark one. */
	let art: HTMLElement;
	let edge: HTMLCanvasElement;
	let painted = $state(false);
	let repaint = () => {};

	$effect(() => {
		void mode.current;
		// The class that switches the page colour lands with the same update.
		const frame = requestAnimationFrame(() => repaint());
		return () => cancelAnimationFrame(frame);
	});

	onMount(() => {
		const context = edge.getContext('2d');
		if (!context) return;
		const reduced = matchMedia('(prefers-reduced-motion: reduce)');
		let order: Float32Array = new Float32Array();
		let color = 0;
		let frame = 0;
		let shown = -1;
		const draw = () => {
			frame = 0;
			const box = art.getBoundingClientRect();
			// Holds until the window has settled, then breaks up as the artwork leaves the screen.
			const travelled = (innerHeight * 0.92 - box.bottom) / (innerHeight * 0.72);
			const progress = reduced.matches ? 0 : Math.min(1, Math.max(0, travelled));
			if (progress === shown) return;
			shown = progress;
			paintDissolve(context, order, color, progress);
			painted = true;
		};
		const schedule = () => {
			frame ||= requestAnimationFrame(draw);
		};
		repaint = () => {
			color = packColor(getComputedStyle(document.body).backgroundColor);
			shown = -1;
			schedule();
		};
		const resized = new ResizeObserver(() => {
			edge.width = Math.ceil(edge.clientWidth / DISSOLVE_CELL);
			edge.height = Math.ceil(edge.clientHeight / DISSOLVE_CELL);
			order = dissolveOrder(edge.width, edge.height);
			repaint();
		});
		resized.observe(edge);
		addEventListener('scroll', schedule, { passive: true });
		reduced.addEventListener('change', repaint);
		return () => {
			cancelAnimationFrame(frame);
			resized.disconnect();
			removeEventListener('scroll', schedule);
			reduced.removeEventListener('change', repaint);
			repaint = () => {};
		};
	});
</script>

<div class="landscape" class:painted bind:this={art} aria-hidden="true">
	<div class="view">
		<!-- A phone shows the middle of a soft painting. The 1344px file is sharp enough at any density. -->
		<ThemeImage
			lightSrc="/assets/marketing/coast-morning.webp"
			darkSrc="/assets/marketing/coast-evening.webp"
			lightSrcset="/assets/marketing/coast-morning-1344.webp 1344w, /assets/marketing/coast-morning.webp 2688w"
			darkSrcset="/assets/marketing/coast-evening-1344.webp 1344w, /assets/marketing/coast-evening.webp 2688w"
			sizes="(max-width: 48rem) 448px, max(100vw, 992px)"
			alt=""
			width={2688}
			height={1512}
			loading="eager"
			fetchpriority="high"
			data-hero-coast=""
		/>
	</div>
	<div class="horizon"><span class="sun"></span></div>
	<canvas bind:this={edge}></canvas>
</div>

<style>
	/*
	 * The horizon meets the top edge of the window, so the sun comes up from behind the product.
	 * It lies 52% of the way down the artwork, and a strip of sea stays clear above the window.
	 */
	.landscape {
		--span: max(100vw, 62rem);
		position: absolute;
		z-index: -1;
		top: calc(var(--span) * -0.5625 * 0.565);
		left: 50%;
		width: var(--span);
		aspect-ratio: 16 / 9;
		translate: -50%;
	}
	.view {
		position: absolute;
		inset: 0;
		/* The sky starts as the page and becomes the artwork. */
		mask-image: linear-gradient(transparent, #000 40%);
	}
	/* The evening glow stays below the words. */
	:global(.dark) .view {
		mask-image: linear-gradient(transparent 8%, rgb(0 0 0 / 42%) 45.5%, #000 52%);
	}
	.view :global(img) {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	/* The sun is separate from the artwork. It rises on load, then climbs with the scroll. */
	.horizon {
		position: absolute;
		inset: auto auto 47.86% 58.46%;
		width: calc(var(--span) * 0.05);
		height: calc(var(--span) * 0.08);
		overflow: hidden;
		translate: -50%;
	}
	.sun {
		position: absolute;
		bottom: 0;
		left: 50%;
		width: calc(var(--span) * 0.0275);
		aspect-ratio: 1;
		margin-inline-start: calc(var(--span) * -0.01375);
		border-radius: 50%;
		background: radial-gradient(circle at 50% 62%, #f0a683, #ea8a5e 72%);
		transform: translateY(50%);
	}
	:global(.dark) .horizon {
		display: none;
	}
	@media (prefers-reduced-motion: no-preference) {
		:global(html.landing) .sun {
			animation: sunrise 2.2s var(--marketing-ease-out) 200ms backwards;
		}
		@supports (animation-timeline: scroll()) {
			.sun {
				animation: climb linear both;
				animation-timeline: scroll(root);
				animation-range: 0 30rem;
			}
			:global(html.landing) .sun {
				animation:
					sunrise 2.2s var(--marketing-ease-out) 200ms backwards,
					climb linear both;
				animation-timeline: auto, scroll(root);
				animation-range:
					normal,
					0 30rem;
			}
		}
	}
	@keyframes sunrise {
		from {
			transform: translateY(105%);
		}
	}
	@keyframes climb {
		to {
			translate: 0 -120%;
		}
	}
	canvas {
		position: absolute;
		inset: auto 0 0;
		width: 100%;
		height: 34%;
		image-rendering: pixelated;
	}
	/* Until the cells are painted, and without scripts, a plain fade ends the artwork. */
	.landscape:not(.painted)::after {
		content: '';
		position: absolute;
		inset: auto 0 0;
		height: 34%;
		background: linear-gradient(transparent, var(--background) 92%);
	}
</style>
