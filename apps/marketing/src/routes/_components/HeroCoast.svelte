<script lang="ts">
	import { mode } from 'mode-watcher';
	import { onMount } from 'svelte';
	import { fieldOrder, watchEdge } from './landing/dissolve';
	import ThemeImage from './ThemeImage.svelte';

	/**
	 * The home page's coast beside the title of an inner page. It breaks into cells toward the words
	 * and toward the content below, so it never sits behind text.
	 */
	let { view = '50% 58%' }: { view?: string } = $props();
	let edge: HTMLCanvasElement;
	let painted = $state(false);
	let repaint = () => {};

	$effect(() => {
		void mode.current;
		const frame = requestAnimationFrame(() => repaint());
		return () => cancelAnimationFrame(frame);
	});

	const ramp = (value: number, from: number, to: number) => {
		const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
		return t * t * (3 - 2 * t);
	};
	/** Gone at the left and at the bottom, where the land gives way a little sooner than the sea. */
	const cover = (across: number, down: number) => {
		const land = 0.1 * Math.cos((across - 0.5) * Math.PI * 2);
		return Math.max(1 - ramp(across, 0.1, 0.6), ramp(down + land * 0.6, 0.66, 0.95));
	};

	onMount(() => {
		const canvas = watchEdge(
			edge,
			(columns, rows) => fieldOrder(columns, rows, cover),
			() => (painted = true)
		);
		repaint = canvas.repaint;
		return () => {
			canvas.destroy();
			repaint = () => {};
		};
	});
</script>

<div class="coast" class:painted style:--view={view} aria-hidden="true">
	<ThemeImage
		lightSrc="/assets/marketing/coast-morning-1344.webp"
		darkSrc="/assets/marketing/coast-evening-1344.webp"
		alt=""
		width={1344}
		height={756}
		loading="eager"
	/>
	<canvas bind:this={edge}></canvas>
</div>

<style>
	.coast {
		display: none;
	}
	@media (min-width: 56.25rem) {
		.coast {
			display: block;
			position: absolute;
			z-index: -1;
			/* From under the navigation, out to the edge of the window. */
			inset-block: -4rem 0;
			inset-inline-end: calc(50% - 50vw);
			width: var(--coast-width, 58vw);
			overflow: clip;
		}
	}
	.coast :global(img) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: var(--view);
		/* The sky starts as the page. */
		mask-image: linear-gradient(transparent, #000 55%);
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		color: var(--background);
		image-rendering: pixelated;
	}
	/* Until the cells are painted, and without scripts, plain fades end the artwork. */
	.coast:not(.painted)::after {
		content: '';
		position: absolute;
		inset: 0;
		background:
			linear-gradient(to right, var(--background) 10%, transparent 60%),
			linear-gradient(to top, var(--background) 4%, transparent 34%);
	}
</style>
