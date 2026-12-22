<script lang="ts">
	import { Slider } from '@openpost/ui/components/slider';
	import { ditherImage, resolveColor } from '@openpost/dither/engine';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import MoveHorizontal from '@lucide/svelte/icons/move-horizontal';
	import { onMount } from 'svelte';

	/** Drag the handle to develop a dithered print into the photo. */
	const CELL = 3;
	let frame: HTMLElement;
	let image: HTMLImageElement;
	let canvas: HTMLCanvasElement;
	let printed = $state(false);
	let position = $state(62);
	let touched = false;

	/** The slider moves one dither cell at a time under the pointer. Arrow keys take a real step. */
	function stride(event: KeyboardEvent) {
		const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key] ?? 0;
		position = Math.min(100, Math.max(0, position + direction * 3.75));
	}

	onMount(() => {
		const print = () => {
			const width = Math.ceil(frame.clientWidth / CELL);
			const height = Math.ceil(frame.clientHeight / CELL);
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context || !width || !height || !image.naturalWidth) return;
			canvas.width = width;
			canvas.height = height;
			// Match the photo's own `object-fit: cover` crop.
			const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
			const w = image.naturalWidth * scale;
			const h = image.naturalHeight * scale;
			context.filter = 'contrast(1.25) brightness(1.35)';
			context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
			const ink = (name: string) => resolveColor(name, frame);
			context.putImageData(
				ditherImage(context.getImageData(0, 0, width, height), {
					method: 'bayer4',
					palette: [ink('#17120f'), ink('#5a41b4'), ink('#ff7a1f'), ink('#ffc56b'), ink('#fff4e0')]
				}),
				0,
				0
			);
			printed = true;
		};
		const resize = new ResizeObserver(print);
		if (image.complete) resize.observe(frame);
		else image.addEventListener('load', () => resize.observe(frame), { once: true });

		// Sweep once on arrival to show that the handle moves.
		let raf = 0;
		const seen = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				seen.disconnect();
				if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
				const start = performance.now();
				const tick = (now: number) => {
					const t = Math.min(1, (now - start) / 2600);
					if (touched) return;
					const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
					position = 6 + 56 * eased;
					if (t < 1) raf = requestAnimationFrame(tick);
				};
				raf = requestAnimationFrame(tick);
			},
			{ threshold: 0.45 }
		);
		seen.observe(frame);
		return () => {
			resize.disconnect();
			seen.disconnect();
			cancelAnimationFrame(raf);
		};
	});
</script>

<article
	class="editor"
	aria-labelledby="tile-editor-title"
	bind:this={frame}
	style:--x="{position}%"
>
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
	<div class="copy">
		<h3 id="tile-editor-title">Make the picture, too.</h3>
		<p>Free image and video editors, in your browser. No account, no watermark.</p>
		<div class="links">
			<a href="/tools/social-media-image-editor"
				>Image Editor <ArrowRight size={17} aria-hidden="true" /></a
			>
			<a href="/tools/social-media-video-editor"
				>Video Editor <ArrowRight size={17} aria-hidden="true" /></a
			>
		</div>
	</div>
	<div class="handle">
		<Slider
			bind:value={position}
			step={0.25}
			dir="ltr"
			class="sweep"
			ariaLabel="Compare the dithered print with the photo"
			onValueChange={() => (touched = true)}
			onKeydown={stride}
		/>
		<span class="grip" aria-hidden="true"><MoveHorizontal size={20} /></span>
	</div>
</article>

<style>
	.editor {
		position: relative;
		isolation: isolate;
		overflow: clip;
		height: clamp(30rem, 44vw, 35rem);
		border-radius: 1rem;
		background: #17120f;
		color: #fffaf0;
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
	.copy {
		position: absolute;
		z-index: 2;
		inset: auto auto 0 0;
		max-width: 30rem;
		margin: clamp(0.75rem, 1.6vw, 1.25rem);
		padding: clamp(1.25rem, 2vw, 1.75rem);
		border-radius: 0.75rem;
		background: #17120f;
	}
	h3 {
		font-size: clamp(1.625rem, 2.5vw, 2.25rem);
		font-weight: 600;
		line-height: 1.05;
		letter-spacing: -0.035em;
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
		outline: 3px solid var(--art-orange);
		outline-offset: 3px;
	}
</style>
