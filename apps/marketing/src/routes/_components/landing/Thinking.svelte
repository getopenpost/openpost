<script lang="ts">
	import { BAYER_8, createFrameLoop } from '@openpost/dither/engine';
	import { onMount } from 'svelte';

	/** A small dithered pulse, shown while the sample assistant works. */
	const CELLS = 12;
	let canvas: HTMLCanvasElement;

	onMount(() => {
		const context = canvas.getContext('2d');
		if (!context) return;
		const color = getComputedStyle(canvas).color;
		const middle = (CELLS - 1) / 2;
		const loop = createFrameLoop(
			(time) => {
				context.clearRect(0, 0, CELLS, CELLS);
				context.fillStyle = color;
				for (let y = 0; y < CELLS; y++) {
					for (let x = 0; x < CELLS; x++) {
						const reach = Math.hypot(x - middle, y - middle);
						if (reach > CELLS / 2) continue;
						const light = 0.56 + 0.5 * Math.sin(reach * 1.05 - time * 6);
						if (light > BAYER_8.thresholds[(y % 8) * 8 + (x % 8)]) context.fillRect(x, y, 1, 1);
					}
				}
			},
			{ target: canvas, fps: 24 }
		);
		return () => loop.destroy();
	});
</script>

<canvas bind:this={canvas} width={CELLS} height={CELLS} aria-hidden="true"></canvas>

<style>
	canvas {
		display: block;
		width: 1.5rem;
		height: 1.5rem;
		color: var(--primary);
		image-rendering: pixelated;
	}
</style>
