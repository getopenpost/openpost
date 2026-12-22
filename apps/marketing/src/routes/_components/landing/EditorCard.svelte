<script lang="ts">
	import { Slider } from '@openpost/ui/components/slider';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import MoveHorizontal from '@lucide/svelte/icons/move-horizontal';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { paintPrint, prints, type Print } from './prints';

	/** Drag the handle to develop a print into the photo. The chips change the print. */
	let frame: HTMLElement;
	let image: HTMLImageElement;
	let canvas: HTMLCanvasElement;
	let print = $state<Print>(prints[0]);
	let printed = $state(false);
	let position = $state(46);
	let touched = false;
	let sweep = 0;

	/** The slider moves one dither cell at a time under the pointer. Arrow keys take a real step. */
	function stride(event: KeyboardEvent) {
		const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key] ?? 0;
		position = Math.min(100, Math.max(0, position + direction * 3.75));
	}

	const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
	function slide(from: number, to: number, duration: number) {
		cancelAnimationFrame(sweep);
		const start = performance.now();
		const tick = (now: number) => {
			const t = Math.min(1, (now - start) / duration);
			position = from + (to - from) * (1 - Math.pow(1 - t, 4));
			if (t < 1) sweep = requestAnimationFrame(tick);
		};
		sweep = requestAnimationFrame(tick);
	}
	function paint() {
		const { clientWidth: width, clientHeight: height } = frame;
		if (!width || !height || !image.naturalWidth) return;
		paintPrint(print, canvas, image, width, height);
		printed = true;
	}
	/** A new print rolls in from the right, over the photo. */
	function choose(next: Print) {
		print = next;
		touched = true;
		paint();
		if (still()) return;
		slide(100, Math.min(position, 46), 900);
	}

	onMount(() => {
		const resize = new ResizeObserver(paint);
		if (image.complete) resize.observe(frame);
		else image.addEventListener('load', () => resize.observe(frame), { once: true });

		// Roll the print in once on arrival to show that the handle moves.
		const seen = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				seen.disconnect();
				if (!still() && !touched) slide(100, 46, 1800);
			},
			{ threshold: 0.45 }
		);
		seen.observe(frame);
		return () => {
			resize.disconnect();
			seen.disconnect();
			cancelAnimationFrame(sweep);
		};
	});
</script>

<article class="editor" aria-labelledby="tile-editor-title">
	<div class="picture" bind:this={frame} style:--x="{position}%">
		<img
			bind:this={image}
			src="/assets/marketing/lisbon-tram.webp"
			srcset="/assets/marketing/lisbon-tram-800.webp 800w, /assets/marketing/lisbon-tram.webp 1600w"
			sizes="(max-width: 1280px) 100vw, 1248px"
			alt="An orange tram in Lisbon at dusk"
			width="1600"
			height="681"
			loading="lazy"
		/>
		<canvas bind:this={canvas} class:printed aria-hidden="true"></canvas>
		<div class="handle">
			<Slider
				bind:value={position}
				step={0.25}
				dir="ltr"
				class="sweep"
				ariaLabel="Compare the print with the photo"
				onValueChange={() => {
					touched = true;
					cancelAnimationFrame(sweep);
				}}
				onKeydown={stride}
			/>
			<span class="grip" aria-hidden="true"><MoveHorizontal size={20} /></span>
		</div>
	</div>
	<div class="prints" role="group" aria-label="Effect">
		{#each prints as name (name)}
			<button type="button" aria-pressed={print === name} onclick={() => choose(name)}
				>{name}</button
			>
		{/each}
	</div>
	<div class="copy">
		<h2 id="tile-editor-title">Edit the images and video before you post</h2>
		<p>Both editors are free in your browser, with no account and no watermark.</p>
		<div class="links">
			<a href={resolve('/tools/[slug]', { slug: 'social-media-image-editor' })}
				>Open Image Editor <ArrowRight size={17} aria-hidden="true" /></a
			>
			<a href={resolve('/tools/[slug]', { slug: 'social-media-video-editor' })}
				>Open Video Editor <ArrowRight size={17} aria-hidden="true" /></a
			>
		</div>
	</div>
</article>

<style>
	.editor {
		position: relative;
		isolation: isolate;
		overflow: clip;
		border-radius: var(--landing-radius);
		background: #17120f;
		color: #fffaf0;
	}
	.picture {
		position: relative;
		height: 21rem;
	}
	img,
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	canvas {
		image-rendering: pixelated;
		opacity: 0;
		clip-path: inset(0 0 0 var(--x));
	}
	canvas.printed {
		opacity: 1;
	}
	/* On a phone the controls sit under the picture. Wider, they float on it. */
	.prints {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		padding: 0.5rem;
		background: #17120f;
	}
	.prints button {
		flex: 1 0 auto;
		min-height: 2.75rem;
		padding-inline: 0.625rem;
		border-radius: 0.625rem;
		font-size: 0.875rem;
		font-weight: 550;
		cursor: pointer;
	}
	.prints button:hover {
		background: #3a3029;
	}
	.prints button[aria-pressed='true'] {
		background: #fffaf0;
		color: #17120f;
	}
	.prints button:focus-visible {
		outline: 2px solid #f0a683;
		outline-offset: 2px;
	}
	@media (scripting: none) {
		.prints,
		.handle {
			display: none;
		}
	}
	.copy {
		padding: 0.75rem 1.25rem 1rem;
		background: #17120f;
	}
	@media (min-width: 760px) {
		.editor {
			height: clamp(30rem, 44vw, 35rem);
		}
		.picture {
			height: 100%;
		}
		.prints {
			position: absolute;
			z-index: 2;
			inset-block-start: 1rem;
			inset-inline-end: 1rem;
			display: flex;
			padding: 0.25rem;
			border-radius: 0.875rem;
		}
		.copy {
			position: absolute;
			z-index: 2;
			inset: auto auto 1rem 1rem;
			max-width: 30rem;
			padding: clamp(1.25rem, 2vw, 1.75rem);
			border-radius: 0.75rem;
		}
	}
	h2 {
		font-size: clamp(1.625rem, 2.5vw, 2.25rem);
		font-weight: 550;
		line-height: 1.12;
		letter-spacing: -0.03em;
		text-wrap: balance;
	}
	p {
		margin-top: 0.625rem;
		font-size: 1.0625rem;
		line-height: 1.45;
	}
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0 1.5rem;
		margin-top: 0.5rem;
	}
	.links a {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 2.75rem;
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: #fffaf066;
		text-underline-offset: 5px;
	}
	.links a:hover {
		text-decoration-color: currentColor;
	}
	.links a:focus-visible {
		outline: 2px solid currentColor;
		outline-offset: 2px;
		border-radius: 0.25rem;
	}
	.handle {
		position: absolute;
		z-index: 1;
		inset: 0;
	}
	/* The whole picture is the track; the line and grip below are what it looks like. */
	.handle :global(.sweep) {
		position: absolute;
		inset: 0;
		height: 100%;
		opacity: 0;
		cursor: ew-resize;
		touch-action: pan-y;
	}
	.handle::before {
		position: absolute;
		inset: 0 auto 0 var(--x);
		width: 3px;
		margin-inline-start: -1.5px;
		background: #fffaf0;
		content: '';
		pointer-events: none;
	}
	.grip {
		position: absolute;
		inset: 38% auto auto var(--x);
		display: grid;
		place-items: center;
		width: 3rem;
		height: 3rem;
		margin: -1.5rem 0 0 -1.5rem;
		border-radius: 999px;
		background: #fffaf0;
		color: #17120f;
		pointer-events: none;
	}
	.handle:has(:global([role='slider']:focus-visible)) .grip {
		outline: 3px solid #f0a683;
		outline-offset: 3px;
	}
</style>
