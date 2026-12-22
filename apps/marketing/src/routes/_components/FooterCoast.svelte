<script lang="ts">
	import { mode } from 'mode-watcher';
	import { onMount } from 'svelte';
	import { DISSOLVE_CELL, packColor, paintDissolve, slopeOrder } from './landing/dissolve';
	import ThemeImage from './ThemeImage.svelte';

	/** The coast from the top of the home page. Its hills break up along their own slopes into the footer. */
	let art: HTMLElement;
	let land: HTMLCanvasElement;
	let painted = $state(false);
	let repaint = () => {};

	$effect(() => {
		void mode.current;
		const frame = requestAnimationFrame(() => repaint());
		return () => cancelAnimationFrame(frame);
	});

	/** The ridge of the nearest hills in the painting, as [across, down] in the painted band. */
	const slopes = [
		[0, 0.36],
		[0.09, 0.4],
		[0.19, 0.5],
		[0.28, 0.6],
		[0.38, 0.74],
		[0.47, 0.8],
		[0.55, 0.78],
		[0.63, 0.63],
		[0.75, 0.54],
		[0.87, 0.45],
		[1, 0.38]
	] as const;
	function crest(across: number) {
		const next = Math.max(
			1,
			slopes.findIndex(([x]) => x >= across)
		);
		const [from, to] = [slopes[next - 1] ?? slopes[0], slopes[next] ?? slopes[0]];
		const t = (across - from[0]) / Math.max(0.001, to[0] - from[0]);
		return from[1] + (to[1] - from[1]) * t * t * (3 - 2 * t);
	}

	onMount(() => {
		const context = land.getContext('2d');
		const picture = art.querySelector('img');
		if (!context || !picture) return;
		/** The picture's brightness for each cell of the band. */
		const brightness = () => {
			if (!picture.complete || !picture.naturalWidth) return undefined;
			const [frame, band] = [picture.getBoundingClientRect(), land.getBoundingClientRect()];
			const probe = document.createElement('canvas');
			[probe.width, probe.height] = [land.width, land.height];
			const pen = probe.getContext('2d', { willReadFrequently: true });
			if (!pen || !frame.width) return undefined;
			const scale = land.width / band.width;
			pen.drawImage(
				picture,
				(frame.left - band.left) * scale,
				(frame.top - band.top) * scale,
				frame.width * scale,
				frame.height * scale
			);
			const { data } = pen.getImageData(0, 0, probe.width, probe.height);
			return Float32Array.from(
				{ length: data.length / 4 },
				(_, cell) =>
					(data[cell * 4] * 0.299 + data[cell * 4 + 1] * 0.587 + data[cell * 4 + 2] * 0.114) / 255
			);
		};
		repaint = () => {
			land.width = Math.ceil(land.clientWidth / DISSOLVE_CELL);
			land.height = Math.ceil(land.clientHeight / DISSOLVE_CELL);
			if (!land.width || !land.height) return;
			const order = slopeOrder(land.width, land.height, crest, brightness());
			paintDissolve(context, order, packColor(getComputedStyle(land).color), 0);
			painted = true;
		};
		const resized = new ResizeObserver(() => repaint());
		resized.observe(land);
		picture.addEventListener('load', repaint);
		return () => {
			resized.disconnect();
			picture.removeEventListener('load', repaint);
			repaint = () => {};
		};
	});
</script>

<div class="coast" class:painted bind:this={art} aria-hidden="true">
	<ThemeImage
		lightSrc="/assets/marketing/coast-morning-1344.webp"
		darkSrc="/assets/marketing/coast-evening-1344.webp"
		alt=""
		width={1344}
		height={756}
	/>
	<canvas bind:this={land}></canvas>
</div>

<style>
	.coast {
		--span: max(100vw, 62rem);
		position: absolute;
		z-index: -1;
		bottom: 0;
		left: 50%;
		width: var(--span);
		height: calc(var(--span) * 0.4);
		overflow: clip;
		translate: -50%;
		mask-image: linear-gradient(transparent, #000 55%);
	}
	.coast > :global(picture > img) {
		position: absolute;
		bottom: calc(var(--span) * -0.13);
		width: 100%;
		height: auto;
	}
	canvas {
		position: absolute;
		inset: auto 0 0;
		width: 100%;
		height: 58%;
		color: var(--marketing-mint);
		image-rendering: pixelated;
	}
	/* Until the land is painted, and without scripts, a plain fade ends the artwork. */
	.coast:not(.painted)::after {
		content: '';
		position: absolute;
		inset: auto 0 0;
		height: 40%;
		background: linear-gradient(transparent, var(--marketing-mint) 96%);
	}
</style>
