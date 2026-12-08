<script lang="ts">
	import { onMount } from 'svelte';
	let root: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let ready = $state(false);

	onMount(() => {
		const glyphs = '.:+*#@';
		const motion = matchMedia('(prefers-reduced-motion: reduce)');
		let context: CanvasRenderingContext2D | null = null;
		let cells: { x: number; y: number; level: number }[] = [];
		let heat = new Float32Array(0);
		let width = 0;
		let height = 0;
		let step = 0;
		let ink = '';
		let pointer: { x: number; y: number } | null = null;
		let frame = 0;
		let resizeObserver: ResizeObserver | undefined;
		let disposed = false;

		function draw() {
			if (!context) return;
			context.clearRect(0, 0, width, height);
			context.fillStyle = ink;
			context.font = `${step * 1.1}px ui-monospace, monospace`;
			context.textBaseline = 'top';
			for (let index = 0; index < cells.length; index++) {
				const cell = cells[index]!;
				const warmth = heat[index]!;
				// Warm cells climb the density ramp instead of all swapping to one glyph.
				const level = Math.min(glyphs.length - 1, cell.level + Math.round(warmth * glyphs.length));
				context.globalAlpha = 0.55 + warmth * 0.45;
				context.fillText(glyphs[level]!, cell.x, cell.y);
			}
			context.globalAlpha = 1;
		}

		function tick() {
			frame = 0;
			let active = false;
			const radius = width * 0.12;
			for (let index = 0; index < cells.length; index++) {
				const cell = cells[index]!;
				let target = 0;
				if (pointer) {
					const distance = Math.hypot(cell.x - pointer.x, cell.y - pointer.y);
					target = Math.max(0, 1 - distance / radius);
				}
				// Rise quickly toward the pointer, decay into a short trail once it moves away.
				const next = target > heat[index]! ? target : heat[index]! * 0.88;
				heat[index] = next < 0.02 ? 0 : next;
				if (heat[index]! > 0) active = true;
			}
			draw();
			if (active || pointer) frame = requestAnimationFrame(tick);
		}
		const schedule = () => {
			if (!frame && !disposed) frame = requestAnimationFrame(tick);
		};

		function build(nextWidth: number, nextHeight: number) {
			if (disposed || !context || !nextWidth) return;
			width = nextWidth;
			height = nextHeight;
			const scale = Math.min(devicePixelRatio, 2);
			canvas.width = Math.round(width * scale);
			canvas.height = Math.round(height * scale);
			context.setTransform(scale, 0, 0, scale, 0, 0);
			const mask = document.createElement('canvas');
			const maskContext = mask.getContext('2d', { willReadFrequently: true });
			if (!maskContext) return;
			mask.width = Math.ceil(width);
			mask.height = Math.ceil(height);
			maskContext.font = `600 ${height}px Geist Variable, sans-serif`;
			const fontSize = (height * width) / maskContext.measureText('OpenPost').width;
			maskContext.font = `600 ${fontSize * 0.98}px Geist Variable, sans-serif`;
			maskContext.textBaseline = 'middle';
			maskContext.fillText('OpenPost', 0, height * 0.5);
			const pixels = maskContext.getImageData(0, 0, mask.width, mask.height).data;
			// Phones get fewer, larger cells so the letters stay legible at a small size.
			step = width / (width < 500 ? 84 : 170);
			cells = [];
			for (let y = 0, row = 0; y < height - step; y += step, row++) {
				for (let x = 0, col = 0; x < width - step; x += step, col++) {
					const alpha =
						pixels[(Math.floor(y + step / 2) * mask.width + Math.floor(x + step / 2)) * 4 + 3];
					// Resting cells stay in the light half of the ramp so warmth has room to climb.
					if (alpha! > 100) cells.push({ x, y, level: (col * 7 + row * 3) % 5 });
				}
			}
			heat = new Float32Array(cells.length);
			ink = getComputedStyle(canvas).color;
			draw();
			ready = true;
		}

		function start() {
			context = canvas.getContext('2d');
			if (!context) return;
			resizeObserver = new ResizeObserver(([entry]) => {
				if (entry) build(entry.contentRect.width, entry.contentRect.height);
			});
			void document.fonts.ready.then(() => {
				if (!disposed) resizeObserver?.observe(canvas);
			});
			themeObserver.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ['class']
			});
			canvas.addEventListener('pointermove', move);
			canvas.addEventListener('pointerleave', leave);
		}

		function move(event: PointerEvent) {
			if (motion.matches) return;
			const rect = canvas.getBoundingClientRect();
			pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
			schedule();
		}
		function leave() {
			pointer = null;
			schedule();
		}
		const themeObserver = new MutationObserver(() => {
			ink = getComputedStyle(canvas).color;
			draw();
		});

		// Nothing is measured or drawn until the footer is close to the viewport.
		const nearObserver = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				nearObserver.disconnect();
				start();
			},
			{ rootMargin: '300px 0px' }
		);
		nearObserver.observe(root);

		return () => {
			disposed = true;
			cancelAnimationFrame(frame);
			nearObserver.disconnect();
			resizeObserver?.disconnect();
			themeObserver.disconnect();
			canvas.removeEventListener('pointermove', move);
			canvas.removeEventListener('pointerleave', leave);
		};
	});
</script>

<div class="ascii-wordmark" aria-hidden="true" bind:this={root}>
	<span class:hidden={ready}>OpenPost</span><canvas bind:this={canvas} class:ready></canvas>
</div>

<style>
	.ascii-wordmark {
		position: relative;
		height: auto;
		aspect-ratio: 5.5;
		color: var(--marketing-mint-ink);
		overflow: hidden;
	}
	span {
		position: absolute;
		inset: 0;
		font-weight: 600;
		font-size: clamp(50px, 15vw, 200px);
		letter-spacing: -0.04em;
		line-height: 1;
		opacity: 0.6;
		text-align: center;
	}
	span.hidden {
		visibility: hidden;
	}
	canvas {
		display: block;
		width: 100%;
		height: 100%;
		opacity: 0;
	}
	canvas.ready {
		opacity: 1;
	}
</style>
