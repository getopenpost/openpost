<script module lang="ts">
	import { canvasThemeVersion } from '#lib/video-editor/timeline/canvas-theme.ts';

	interface DensityColors {
		audio: string;
		text: string;
		image: string;
		adjustment: string;
		video: string;
		accent: string;
	}

	let cachedTheme = -1;
	let cachedColors: DensityColors | null = null;

	function resolveDensityColors(node: HTMLElement): DensityColors {
		const theme = canvasThemeVersion();
		if (cachedColors && cachedTheme === theme) return cachedColors;
		const style = getComputedStyle(node);
		cachedColors = {
			audio: style.getPropertyValue('--video-editor-clip-audio').trim() || '#3b82f6',
			text: style.getPropertyValue('--video-editor-clip-text').trim() || '#a855f7',
			image: style.getPropertyValue('--video-editor-clip-image').trim() || '#10b981',
			adjustment: style.getPropertyValue('--video-editor-clip-adjustment').trim() || '#eab308',
			video: style.getPropertyValue('--video-editor-clip-video').trim() || '#f97316',
			accent: style.getPropertyValue('--video-editor-accent-strong').trim() || '#ffffff'
		};
		cachedTheme = theme;
		return cachedColors;
	}

	function fillForType(colors: DensityColors, type: string): string {
		switch (type) {
			case 'audio':
				return colors.audio;
			case 'text':
			case 'subtitle':
				return colors.text;
			case 'image':
			case 'shape':
				return colors.image;
			case 'adjustment':
				return colors.adjustment;
			default:
				return colors.video;
		}
	}
</script>

<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		findTimelineDensityBucketItem,
		type TimelineDensityBucket
	} from '#lib/video-editor/timeline/timeline-viewport.ts';

	let {
		buckets,
		selectedItemIds,
		locked,
		scrollLeft,
		viewportWidth,
		headerWidth,
		pxPerFrame,
		trackHeight,
		onpointeritem,
		onselectitem
	}: {
		buckets: readonly TimelineDensityBucket[];
		selectedItemIds: readonly string[];
		locked: boolean;
		scrollLeft: number;
		viewportWidth: number;
		headerWidth: number;
		pxPerFrame: number;
		trackHeight: number;
		onpointeritem: (event: PointerEvent, item: TimelineItem) => void;
		onselectitem: (event: MouseEvent, item: TimelineItem) => void;
	} = $props();

	let canvas = $state<HTMLCanvasElement | null>(null);
	const selectedIds = $derived(new Set(selectedItemIds));
	const canvasWidth = $derived(
		Math.max(1, Math.round((viewportWidth > 0 ? viewportWidth : 1440) - headerWidth))
	);
	const totalItems = $derived.by(() => {
		let total = 0;
		for (let i = 0; i < buckets.length; i++) total += buckets[i]!.items.length;
		return total;
	});

	/** One-pixel bars still need a target a pointer can hit. */
	const HIT_SLOP_PX = 3;
	let overClip = $state(false);

	/** The clip under the pointer, or null over empty track, which belongs to the track itself. */
	function findItemAtClientX(clientX: number, target: HTMLElement): TimelineItem | null {
		if (buckets.length === 0) return null;
		const rect = target.getBoundingClientRect();
		const localX = clientX - rect.left;
		const frame = Math.max(0, (scrollLeft + localX) / Math.max(0.0001, pxPerFrame));
		let low = 0;
		let high = buckets.length - 1;
		let best = buckets[0]!;
		let bestDist = Number.POSITIVE_INFINITY;
		while (low <= high) {
			const mid = (low + high) >>> 1;
			const bucket = buckets[mid]!;
			const end = bucket.from + bucket.durationInFrames;
			if (frame >= bucket.from && frame <= end) {
				return findTimelineDensityBucketItem(bucket, frame);
			}
			const dist = frame < bucket.from ? bucket.from - frame : frame - end;
			if (dist < bestDist) {
				bestDist = dist;
				best = bucket;
			}
			if (frame < bucket.from) high = mid - 1;
			else low = mid + 1;
		}
		if (bestDist * pxPerFrame > HIT_SLOP_PX) return null;
		return findTimelineDensityBucketItem(best, frame);
	}

	$effect(() => {
		const el = canvas;
		if (!el) return;
		const width = canvasWidth;
		const height = Math.max(8, Math.round(trackHeight));
		if (el.width !== width) el.width = width;
		if (el.height !== height) el.height = height;
		const ctx = el.getContext('2d');
		if (!ctx) return;
		ctx.clearRect(0, 0, width, height);
		if (buckets.length === 0) return;

		const colors = resolveDensityColors(el);
		const padY = 4;
		const barH = Math.max(2, height - padY * 2);
		ctx.globalAlpha = locked ? 0.45 : 0.72;

		let lastFill = '';
		for (let i = 0; i < buckets.length; i++) {
			const bucket = buckets[i]!;
			const x = bucket.from * pxPerFrame - scrollLeft;
			const w = Math.max(1, bucket.durationInFrames * pxPerFrame);
			if (x + w < 0 || x > width) continue;
			const fill = fillForType(colors, bucket.items[0]!.type);
			if (fill !== lastFill) {
				ctx.fillStyle = fill;
				lastFill = fill;
			}
			ctx.fillRect(x, padY, w, barH);
		}

		if (selectedIds.size > 0) {
			ctx.globalAlpha = 1;
			ctx.strokeStyle = colors.accent;
			ctx.lineWidth = 1;
			for (let i = 0; i < buckets.length; i++) {
				const bucket = buckets[i]!;
				if (!bucket.items.some((item) => selectedIds.has(item.id))) continue;
				const x = bucket.from * pxPerFrame - scrollLeft;
				const w = Math.max(2, bucket.durationInFrames * pxPerFrame);
				if (x + w < 0 || x > width) continue;
				ctx.strokeRect(x + 0.5, padY + 0.5, Math.max(1, w - 1), Math.max(1, barH - 1));
			}
		}
		ctx.globalAlpha = 1;
	});
</script>

<!-- Single sticky canvas replaces hundreds of compact bucket buttons during zoomed-out views. -->
<div
	class="pointer-events-none absolute inset-0"
	style="contain:layout style paint"
	data-timeline-density-overview
	data-density-bucket-count={buckets.length}
>
	<div
		role="button"
		tabindex={buckets.length > 0 ? 0 : -1}
		aria-label={m.video_editor_timeline_density_bucket({ count: totalItems })}
		aria-disabled={locked}
		class="pointer-events-auto sticky top-0 h-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] {!overClip
			? ''
			: locked
				? 'cursor-not-allowed'
				: 'cursor-pointer'}"
		style="left:{headerWidth}px;width:{canvasWidth}px"
		data-editor-shortcuts-enabled
		onpointermove={(event) => {
			overClip = findItemAtClientX(event.clientX, event.currentTarget) !== null;
		}}
		onpointerdown={(event) => {
			if (locked || event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) return;
			const item = findItemAtClientX(event.clientX, event.currentTarget);
			if (!item) return;
			event.stopPropagation();
			onpointeritem(event, item);
		}}
		onclick={(event) => {
			if (locked || event.detail !== 0) return;
			const first = buckets[0]?.items[0];
			if (!first) return;
			event.stopPropagation();
			onselectitem(event, first);
		}}
		onkeydown={(event) => {
			if (locked || (event.key !== 'Enter' && event.key !== ' ')) return;
			const first = buckets[0]?.items[0];
			if (!first) return;
			event.preventDefault();
			event.stopPropagation();
			onselectitem(event as unknown as MouseEvent, first);
		}}
	>
		<canvas bind:this={canvas} class="pointer-events-none block h-full w-full" aria-hidden="true"
		></canvas>
	</div>
</div>
