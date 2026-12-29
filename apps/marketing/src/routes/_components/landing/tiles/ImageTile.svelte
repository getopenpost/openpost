<script lang="ts">
	import MousePointer2 from '@lucide/svelte/icons/mouse-pointer-2';
	import { onMount } from 'svelte';
	import { live } from '../../motion/live';
	import { createDitherPrint, type DitherPrint } from '../dither-print';

	/**
	 * The Image Editor's canvas with a sample post on it. The title and the sticker can be dragged and
	 * snap to the middle, and the looks are the editor's own. Left alone, it designs itself.
	 */
	type Layer = 'title' | 'sticker';
	type Spot = { x: number; y: number };
	const looks = ['Original', 'Warm', 'Mono', 'Dither'] as const;
	type Look = (typeof looks)[number];
	const placed = {
		title: { x: 50, y: 21 },
		sticker: { x: 79, y: 83 }
	} satisfies Record<Layer, Spot>;
	const loose = {
		title: { x: 36, y: 27 },
		sticker: { x: 30, y: 72 }
	} satisfies Record<Layer, Spot>;
	/** How close, in percent, a layer has to be to the middle to snap to it. */
	const SNAP = 3;
	const CROP = 0.62;

	let board: HTMLElement;
	let photo: HTMLImageElement;
	let canvas: HTMLCanvasElement;
	let print: DitherPrint | undefined;
	let spots = $state<Record<Layer, Spot>>({ ...placed });
	let chosen = $state<Layer | undefined>('title');
	let look = $state<Look>('Original');
	let held = $state<Layer>();
	let auto = $state(false);
	let hand = $state<Spot>({ x: 70, y: 60 });
	let timer: ReturnType<typeof setTimeout> | undefined;
	let frame = 0;
	let developed = 0;
	let touched = false;
	const active = $derived(chosen ? spots[chosen] : undefined);
	const guides = $derived({
		x: (held || auto) && active ? Math.abs(active.x - 50) < 0.01 : false,
		y: (held || auto) && active ? Math.abs(active.y - 50) < 0.01 : false
	});

	/** The print develops when Dither is picked and lifts off again when it is not. */
	function develop(goal: number) {
		cancelAnimationFrame(frame);
		if (!print) return;
		const from = developed;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
			print.draw((developed = goal));
			return;
		}
		const began = performance.now();
		frame = requestAnimationFrame(function tick(now) {
			const t = Math.min(1, (now - began) / 900);
			developed = from + (goal - from) * t;
			print?.draw(developed);
			if (t < 1) frame = requestAnimationFrame(tick);
		});
	}
	$effect(() => develop(look === 'Dither' ? 1.01 : 0));

	const acts: [hold: number, act: () => void][] = [
		[
			900,
			() => {
				look = 'Original';
				spots = { ...loose };
				chosen = undefined;
				hand = { x: 66, y: 58 };
			}
		],
		[700, () => (hand = { ...loose.title })],
		[
			1500,
			() => {
				chosen = 'title';
				spots.title = { ...placed.title };
				hand = { ...placed.title };
			}
		],
		[700, () => (hand = { ...loose.sticker })],
		[
			1500,
			() => {
				chosen = 'sticker';
				spots.sticker = { ...placed.sticker };
				hand = { ...placed.sticker };
			}
		],
		[
			3600,
			() => {
				chosen = undefined;
				look = 'Dither';
				hand = { x: 88, y: 103 };
			}
		]
	];
	function perform(index: number) {
		clearTimeout(timer);
		if (touched) return;
		const [hold, act] = acts[index % acts.length]!;
		act();
		timer = setTimeout(() => perform(index + 1), hold);
	}
	function play(visible: boolean) {
		clearTimeout(timer);
		auto = visible && !touched;
		if (auto) perform(0);
	}
	function takeOver() {
		touched = true;
		auto = false;
		clearTimeout(timer);
	}

	function move(layer: Layer, x: number, y: number) {
		const settle = (value: number, low: number, high: number) => {
			const inside = Math.min(high, Math.max(low, value));
			return Math.abs(inside - 50) < SNAP ? 50 : inside;
		};
		spots[layer] = { x: settle(x, 12, 88), y: settle(y, 10, 90) };
	}
	function grab(event: PointerEvent, layer: Layer) {
		if (held || event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) return;
		takeOver();
		const node = event.currentTarget;
		const box = board.getBoundingClientRect();
		const start = { ...spots[layer] };
		const from = { x: event.clientX, y: event.clientY };
		node.setPointerCapture(event.pointerId);
		chosen = held = layer;
		const drag = (next: PointerEvent) => {
			if (next.pointerId !== event.pointerId) return;
			move(
				layer,
				start.x + ((next.clientX - from.x) / box.width) * 100,
				start.y + ((next.clientY - from.y) / box.height) * 100
			);
		};
		const drop = (end: PointerEvent) => {
			if (end.pointerId !== event.pointerId) return;
			if (end.type === 'pointercancel') spots[layer] = start;
			held = undefined;
			node.removeEventListener('pointermove', drag);
			node.removeEventListener('pointerup', drop);
			node.removeEventListener('pointercancel', drop);
			node.removeEventListener('lostpointercapture', drop);
		};
		node.addEventListener('pointermove', drag);
		node.addEventListener('pointerup', drop);
		node.addEventListener('pointercancel', drop);
		node.addEventListener('lostpointercapture', drop);
	}
	function nudge(event: KeyboardEvent, layer: Layer) {
		const by = { ArrowLeft: [-4, 0], ArrowRight: [4, 0], ArrowUp: [0, -4], ArrowDown: [0, 4] }[
			event.key
		];
		if (!by) return;
		event.preventDefault();
		takeOver();
		chosen = layer;
		move(layer, spots[layer].x + by[0]!, spots[layer].y + by[1]!);
	}

	onMount(() => {
		const prepare = () => {
			print = createDitherPrint(canvas, photo, CROP);
			print?.draw(developed);
		};
		const resized = new ResizeObserver(prepare);
		const observe = () => resized.observe(board);
		if (photo.complete) observe();
		else photo.addEventListener('load', observe, { once: true });
		return () => {
			photo.removeEventListener('load', observe);
			resized.disconnect();
			clearTimeout(timer);
			cancelAnimationFrame(frame);
		};
	});
</script>

<div class="editor" use:live={play}>
	<div class="board" class:auto bind:this={board} dir="ltr">
		<div class="art">
			<img
				bind:this={photo}
				class={look.toLowerCase()}
				src="/assets/marketing/studio-cup.webp"
				alt=""
				loading="lazy"
				style:object-position="{CROP * 100}% 50%"
			/>
			<canvas bind:this={canvas} aria-hidden="true"></canvas>
			{#if guides.x}<span class="guide down"></span>{/if}
			{#if guides.y}<span class="guide over"></span>{/if}
		</div>
		{#each ['title', 'sticker'] as const as layer (layer)}
			<button
				type="button"
				class="layer {layer}"
				class:chosen={chosen === layer}
				class:held={held === layer}
				style:left="{spots[layer].x}%"
				style:top="{spots[layer].y}%"
				aria-label="Move the sample {layer}. Drag it or use the arrow keys."
				onpointerdown={(event) => grab(event, layer)}
				onkeydown={(event) => nudge(event, layer)}
			>
				{#if layer === 'title'}Fresh from<br />the kiln{:else}<b>12</b>new cups{/if}
				<i></i><i></i><i></i><i></i>
			</button>
		{/each}
		<span class="hand" style:left="{hand.x}%" style:top="{hand.y}%" aria-hidden="true">
			<MousePointer2 size={22} fill="currentColor" stroke="#fff" />
		</span>
	</div>
	<div class="looks" role="group" aria-label="Look">
		{#each looks as name (name)}
			<button
				type="button"
				aria-pressed={look === name}
				onclick={() => {
					takeOver();
					look = name;
				}}
			>
				{name}
			</button>
		{/each}
	</div>
</div>

<style>
	.editor {
		display: grid;
		grid-template-rows: minmax(0, 1fr) auto;
		justify-items: center;
		gap: 0.875rem;
		height: 100%;
		padding: 1.25rem 1rem 1rem;
		background: color-mix(in oklab, var(--foreground) 9%, var(--card));
	}
	.board {
		position: relative;
		height: 100%;
		max-width: 100%;
		aspect-ratio: 4 / 5;
		container-type: inline-size;
	}
	.art {
		position: absolute;
		inset: 0;
		overflow: clip;
		box-shadow: 0 0.75rem 2rem -0.75rem color-mix(in oklab, var(--art-shade) 55%, transparent);
	}
	img,
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	img {
		object-fit: cover;
		transition: filter 420ms ease-out;
	}
	img.warm {
		filter: sepia(0.35) saturate(1.5) hue-rotate(-12deg);
	}
	img.mono {
		filter: grayscale(1) contrast(1.15);
	}
	canvas {
		image-rendering: pixelated;
		pointer-events: none;
	}
	.layer {
		position: absolute;
		padding: 0.25em 0.4em;
		translate: -50% -50%;
		cursor: grab;
		touch-action: none;
		user-select: none;
	}
	.layer.held {
		cursor: grabbing;
	}
	.auto .layer {
		transition:
			left 900ms cubic-bezier(0.5, 0, 0.15, 1),
			top 900ms cubic-bezier(0.5, 0, 0.15, 1);
	}
	.title {
		font-size: 13.5cqw;
		font-weight: 700;
		line-height: 0.95;
		letter-spacing: -0.045em;
		text-align: center;
		white-space: nowrap;
		color: #182a21;
	}
	.sticker {
		display: grid;
		place-content: center;
		width: 30cqw;
		aspect-ratio: 1;
		font-size: 4.6cqw;
		font-weight: 600;
		line-height: 1.05;
		text-align: center;
		color: #fff6ea;
	}
	.sticker::before {
		position: absolute;
		z-index: -1;
		inset: 6%;
		border-radius: 999px;
		background: #c8501a;
		content: '';
	}
	.sticker b {
		font-size: 2.5em;
		font-weight: 700;
		line-height: 0.9;
		letter-spacing: -0.04em;
	}
	/* The selection box and its four corners. */
	.chosen {
		outline: 1.5px solid #ff7a33;
	}
	.layer:hover:not(.chosen) {
		outline: 1.5px solid rgb(255 122 51 / 55%);
	}
	.layer:focus-visible {
		outline: 2.5px solid #ff7a33;
	}
	i {
		position: absolute;
		display: none;
		width: 0.5rem;
		height: 0.5rem;
		border: 1.5px solid #ff7a33;
		border-radius: 1px;
		background: #fff;
	}
	.chosen i {
		display: block;
	}
	i:nth-of-type(1) {
		inset: -0.3125rem auto auto -0.3125rem;
	}
	i:nth-of-type(2) {
		inset: -0.3125rem -0.3125rem auto auto;
	}
	i:nth-of-type(3) {
		inset: auto auto -0.3125rem -0.3125rem;
	}
	i:nth-of-type(4) {
		inset: auto -0.3125rem -0.3125rem auto;
	}
	.guide {
		position: absolute;
		background: #ff2f7d;
	}
	.guide.down {
		inset: 0 auto 0 50%;
		width: 1px;
	}
	.guide.over {
		inset: 50% 0 auto;
		height: 1px;
	}
	.hand {
		position: absolute;
		z-index: 2;
		margin: 0.25rem 0 0 0.5rem;
		color: #17120f;
		opacity: 0;
		pointer-events: none;
		transition:
			left 900ms cubic-bezier(0.5, 0, 0.15, 1),
			top 900ms cubic-bezier(0.5, 0, 0.15, 1),
			opacity 200ms ease-out;
	}
	.auto .hand {
		opacity: 1;
	}
	.looks {
		display: flex;
		padding: 0.1875rem;
		border-radius: 0.6875rem;
		background: var(--card);
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--foreground) 12%, transparent);
	}
	.looks button {
		min-height: 2rem;
		padding-inline: 0.75rem;
		border-radius: 0.5rem;
		font-size: 0.8125rem;
		font-weight: 550;
		color: var(--muted-foreground);
		cursor: pointer;
	}
	.looks button:hover {
		color: var(--foreground);
	}
	.looks button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 9%, transparent);
		color: var(--foreground);
	}
	.looks button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	@media (pointer: coarse) {
		.looks button {
			min-height: 2.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		img,
		.layer {
			transition: none !important;
		}
	}
</style>
