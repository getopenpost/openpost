<!--
	Filmstrip strip renderer: draws all visible tiles of a clip onto one
	single canvas so scrolling/zooming never mounts dozens of GPU canvas layers,
	and skips redrawing when only the clip's position changed. Falls back to
	img tags or dithered placeholders when ImageBitmaps are unavailable.
-->
<script lang="ts">
	import type { FilmstripFrame } from '#lib/video-editor/media/filmstrip-client.ts';
	import type { FilmstripTile } from '#lib/video-editor/media/filmstrip-plan.ts';
	import type { AnimatedImageTile } from '#lib/video-editor/media/animated-image-plan.ts';

	const FILMSTRIP_CANVAS_HEIGHT = 80;
	const MAX_CANVAS_WIDTH = 4096;

	type StripTile = FilmstripTile | AnimatedImageTile;

	let {
		tiles,
		frameByIndex,
		animatedFrames,
		displayScale = 1,
		offsetPx = 0
	}: {
		tiles: readonly StripTile[];
		frameByIndex?: ReadonlyMap<number, FilmstripFrame>;
		animatedFrames?: readonly ImageBitmap[];
		displayScale?: number;
		offsetPx?: number;
	} = $props();

	let canvas = $state<HTMLCanvasElement | null>(null);
	const detachedBitmaps = new WeakSet<ImageBitmap>();
	let detachedRevision = $state(0);

	const bounds = $derived.by(() => {
		if (tiles.length === 0) return null;
		const first = tiles[0]!;
		const last = tiles[tiles.length - 1]!;
		const left = first.x;
		const width = Math.max(1, last.x + last.width - left);
		return { left, width };
	});

	function bitmapForTile(tile: StripTile): ImageBitmap | null {
		void detachedRevision;
		const bitmap = frameByIndex
			? frameByIndex.get(tile.index)?.bitmap
			: animatedFrames?.[tile.index];
		if (!bitmap || detachedBitmaps.has(bitmap) || bitmap.width <= 0 || bitmap.height <= 0) {
			return null;
		}
		return bitmap;
	}

	const hasAnyBitmap = $derived.by(() => {
		for (let i = 0; i < tiles.length; i++) {
			if (bitmapForTile(tiles[i]!)) return true;
		}
		return false;
	});

	interface DrawnTileSpec {
		x: number;
		width: number;
		bitmap: ImageBitmap | null;
	}

	let lastDrawnCanvas: HTMLCanvasElement | null = null;
	let lastDrawnBoundsLeft = -1;
	let lastDrawnBoundsWidth = -1;
	let lastDrawnSpecs: DrawnTileSpec[] = [];

	function sameDrawnSpecs(
		nextLeft: number,
		nextWidth: number,
		nextTiles: readonly StripTile[]
	): boolean {
		if (
			nextLeft !== lastDrawnBoundsLeft ||
			nextWidth !== lastDrawnBoundsWidth ||
			nextTiles.length !== lastDrawnSpecs.length
		) {
			return false;
		}
		for (let i = 0; i < nextTiles.length; i++) {
			const tile = nextTiles[i]!;
			const prev = lastDrawnSpecs[i]!;
			if (tile.x !== prev.x || tile.width !== prev.width || bitmapForTile(tile) !== prev.bitmap) {
				return false;
			}
		}
		return true;
	}

	$effect(() => {
		if (!canvas || !bounds || !hasAnyBitmap) return;
		if (canvas === lastDrawnCanvas && sameDrawnSpecs(bounds.left, bounds.width, tiles)) {
			return;
		}
		const targetWidth = Math.max(1, Math.min(MAX_CANVAS_WIDTH, Math.ceil(bounds.width)));
		const targetHeight = FILMSTRIP_CANVAS_HEIGHT;
		if (canvas.width !== targetWidth) canvas.width = targetWidth;
		if (canvas.height !== targetHeight) canvas.height = targetHeight;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		const scaleX = targetWidth / bounds.width;
		ctx.clearRect(0, 0, targetWidth, targetHeight);
		const nextDetached: ImageBitmap[] = [];
		const nextSpecs: DrawnTileSpec[] = [];
		for (let i = 0; i < tiles.length; i++) {
			const tile = tiles[i]!;
			const bitmap = bitmapForTile(tile);
			nextSpecs.push({ x: tile.x, width: tile.width, bitmap });
			if (!bitmap) continue;
			const dx = (tile.x - bounds.left) * scaleX;
			const dw = tile.width * scaleX;
			try {
				ctx.drawImage(bitmap, dx, 0, dw, targetHeight);
			} catch (error) {
				if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error;
				nextDetached.push(bitmap);
			}
		}
		if (nextDetached.length > 0) {
			for (const bitmap of nextDetached) detachedBitmaps.add(bitmap);
			detachedRevision++;
			return;
		}
		lastDrawnCanvas = canvas;
		lastDrawnBoundsLeft = bounds.left;
		lastDrawnBoundsWidth = bounds.width;
		lastDrawnSpecs = nextSpecs;
	});
</script>

{#if bounds && hasAnyBitmap}
	<canvas
		bind:this={canvas}
		class="absolute top-0 h-full rounded-sm opacity-90"
		style="left:{bounds.left * displayScale + offsetPx}px;width:{bounds.width * displayScale}px"
		data-filmstrip-tile
	></canvas>
{:else}
	{#each tiles as tile (tile.slot)}
		{#if 'url' in tile && typeof tile.url === 'string'}
			<img
				src={tile.url}
				alt=""
				class="absolute top-0 h-full rounded-sm object-cover opacity-90"
				style="left:{tile.x * displayScale + offsetPx}px;width:{tile.width * displayScale}px"
				data-filmstrip-tile
			/>
		{:else}
			<!-- Until frames are extracted, a quiet dithered placeholder holds the tile. -->
			<div
				class="tile-placeholder absolute top-0 h-full rounded-sm"
				style="left:{tile.x * displayScale + offsetPx}px;width:{tile.width * displayScale}px"
				aria-hidden="true"
			></div>
		{/if}
	{/each}
{/if}

<style>
	.tile-placeholder {
		background-image: repeating-conic-gradient(
			color-mix(in oklch, var(--video-editor-clip-label) 14%, transparent) 0 25%,
			transparent 0 50%
		);
		background-size: 4px 4px;
	}
</style>
