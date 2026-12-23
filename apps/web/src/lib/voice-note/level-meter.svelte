<!-- What the microphone hears, newest at the end. Dithered in themes that dither. -->
<script lang="ts">
	import { DITHER_CELL_SIZE, ditherThreshold } from '@openpost/dither/paint';
	import { prefersReducedMotion } from 'svelte/motion';

	let { level, label }: { level: () => number; label: string } = $props();

	const ROWS = 12;
	/** Cells per bar with its gap. The mask repeats every 4, so bars move without shimmering. */
	const PITCH = 4;
	const BAR = 2;
	const STEP_MS = 120;

	function meter(canvas: HTMLCanvasElement) {
		const context = canvas.getContext('2d');
		if (!context) return;
		const heights: number[] = [];
		const dithered = document.documentElement.dataset.themeDecoration === 'dither';
		let width = 0;
		let peak = 0;
		let stepped = performance.now();
		let frame = 0;
		const resized = new ResizeObserver(([entry]) => {
			width = Math.floor(entry.contentRect.width / DITHER_CELL_SIZE);
			const scale = Math.max(1, Math.round(devicePixelRatio));
			canvas.width = width * DITHER_CELL_SIZE * scale;
			canvas.height = ROWS * DITHER_CELL_SIZE * scale;
			context.setTransform(DITHER_CELL_SIZE * scale, 0, 0, DITHER_CELL_SIZE * scale, 0, 0);
			draw();
		});
		function draw() {
			const style = getComputedStyle(canvas);
			context!.clearRect(0, 0, width, ROWS);
			context!.fillStyle = style.color;
			const bars = Math.floor(width / PITCH);
			const rtl = style.direction === 'rtl';
			for (let bar = 0; bar < bars; bar += 1) {
				// Without motion the whole meter shows the level of the moment.
				const height = prefersReducedMotion.current
					? bar / bars < (heights.at(-1) ?? 0)
						? 0.6
						: 0
					: (heights[heights.length - bars + bar] ?? 0);
				const x = (rtl ? bars - 1 - bar : bar) * PITCH;
				const reach = Math.max(0.5, (height * ROWS) / 2);
				for (let row = 0; row < ROWS; row += 1) {
					const away = Math.abs(row + 0.5 - ROWS / 2);
					if (away > reach) continue;
					const cover = 1.15 - (away / reach) ** 2;
					for (let cell = x; cell < x + BAR; cell += 1)
						if (!dithered || reach <= 1 || cover > ditherThreshold(cell, row))
							context!.fillRect(cell, row, 1, 1);
				}
			}
		}
		function tick(now: number) {
			frame = requestAnimationFrame(tick);
			peak = Math.max(peak, level());
			if (now - stepped < STEP_MS) return;
			stepped = now;
			heights.push(Math.min(1, Math.sqrt(peak) * 1.4));
			if (heights.length > 600) heights.shift();
			peak = 0;
			draw();
		}
		resized.observe(canvas);
		frame = requestAnimationFrame(tick);
		return () => {
			resized.disconnect();
			cancelAnimationFrame(frame);
		};
	}
</script>

<div role="img" aria-label={label} class="h-6 min-w-0 flex-1 text-(--action-focal)">
	<canvas {@attach meter} class="size-full" style="image-rendering: pixelated"></canvas>
</div>
