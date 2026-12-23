<script lang="ts">
	import { canvasThemeVersion } from '#lib/video-editor/timeline/canvas-theme.ts';
	import { onDestroy, onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		buildTimelineDensityBuckets,
		timelineNavigatorMetrics,
		timelineNavigatorPan,
		timelineNavigatorResize
	} from '#lib/video-editor/timeline/timeline-viewport.ts';

	let {
		timelineWidth,
		viewportWidth,
		scrollLeft,
		headerWidth,
		contentFrames,
		zoomLevel,
		items,
		onscroll,
		onzoom
	}: {
		timelineWidth: number;
		viewportWidth: number;
		scrollLeft: number;
		headerWidth: number;
		contentFrames: number;
		zoomLevel: number;
		items: readonly TimelineItem[];
		onscroll: (scrollLeft: number) => void;
		onzoom: (zoomLevel: number, scrollLeft: number) => void;
	} = $props();

	type DragTarget = 'thumb' | 'left' | 'right';
	interface DragSnapshot {
		target: DragTarget;
		pointerId: number;
		startX: number;
		startScrollLeft: number;
		startZoomLevel: number;
		thumbLeft: number;
		thumbWidth: number;
		thumbTravel: number;
		maxScrollLeft: number;
		trackWidth: number;
	}
	interface DragPreview {
		thumbLeft: number;
		thumbWidth: number;
		scrollLeft: number;
		zoomLevel?: number;
	}

	let trackNode: HTMLDivElement | null = $state(null);
	let trackWidth = $state(0);
	let dragTarget: DragTarget | null = $state(null);
	let dragSnapshot: DragSnapshot | null = null;
	let pendingPreview: DragPreview | null = null;
	let dragPreview = $state<DragPreview | null>(null);
	let animationFrame: number | null = null;
	let resizeObserver: ResizeObserver | null = null;
	let navigatorFrame: number | null = null;
	let pointerMediaQuery: MediaQueryList | null = null;
	let pointerMediaListener: (() => void) | null = null;
	let coarsePointer = $state(false);

	const metrics = $derived(
		timelineNavigatorMetrics({
			timelineWidth,
			viewportWidth,
			trackWidth,
			scrollLeft,
			minThumbWidth: coarsePointer ? 88 : undefined
		})
	);
	const renderedThumbLeft = $derived(dragPreview?.thumbLeft ?? metrics.thumbLeft);
	const renderedThumbWidth = $derived(dragPreview?.thumbWidth ?? metrics.thumbWidth);
	const scrollPercent = $derived(
		metrics.maxScrollLeft > 0 ? Math.round((scrollLeft / metrics.maxScrollLeft) * 100) : 0
	);
	const overviewBuckets = $derived(buildTimelineDensityBuckets(items, 256));
	let overviewCanvas = $state<HTMLCanvasElement | null>(null);
	let cachedTheme = -1;
	let cachedClipColors: { audio: string; text: string; image: string; video: string } | null = null;

	function resolveClipColors(node: HTMLElement) {
		const theme = canvasThemeVersion();
		if (cachedClipColors && cachedTheme === theme) return cachedClipColors;
		const style = getComputedStyle(node);
		cachedClipColors = {
			audio: style.getPropertyValue('--video-editor-clip-audio').trim() || '#3b82f6',
			text: style.getPropertyValue('--video-editor-clip-text').trim() || '#a855f7',
			image: style.getPropertyValue('--video-editor-clip-image').trim() || '#10b981',
			video: style.getPropertyValue('--video-editor-clip-video').trim() || '#f97316'
		};
		cachedTheme = theme;
		return cachedClipColors;
	}

	function bucketColorFor(
		colors: { audio: string; text: string; image: string; video: string },
		type: TimelineItem['type']
	): string {
		switch (type) {
			case 'audio':
				return colors.audio;
			case 'text':
			case 'subtitle':
				return colors.text;
			case 'image':
			case 'shape':
				return colors.image;
			default:
				return colors.video;
		}
	}

	$effect(() => {
		const canvas = overviewCanvas;
		const buckets = overviewBuckets;
		const width = Math.max(1, Math.round(trackWidth));
		const frames = Math.max(1, contentFrames);
		if (!canvas || width <= 0) return;
		const height = 16;
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.clearRect(0, 0, width, height);
		if (buckets.length === 0) return;
		const colors = resolveClipColors(canvas);
		ctx.globalAlpha = 0.5;
		let lastColor = '';
		for (let i = 0; i < buckets.length; i++) {
			const bucket = buckets[i]!;
			const sample = bucket.items[0]!;
			const color = bucketColorFor(colors, sample.type);
			if (color !== lastColor) {
				ctx.fillStyle = color;
				lastColor = color;
			}
			const x = (bucket.from / frames) * width;
			const w = Math.max(1, (bucket.durationInFrames / frames) * width);
			ctx.fillRect(x, 2, w, height - 4);
		}
		ctx.globalAlpha = 1;
	});

	function flushPreview(): void {
		animationFrame = null;
		const preview = pendingPreview;
		pendingPreview = null;
		if (!preview) return;
		dragPreview = preview;
		if (preview.zoomLevel === undefined) onscroll(preview.scrollLeft);
		else onzoom(preview.zoomLevel, preview.scrollLeft);
	}

	function schedulePreview(preview: DragPreview): void {
		pendingPreview = preview;
		if (animationFrame === null) animationFrame = requestAnimationFrame(flushPreview);
	}

	function startDrag(event: PointerEvent, target: DragTarget): void {
		if (event.button !== 0 || trackWidth <= 0) return;
		event.preventDefault();
		event.stopPropagation();
		dragSnapshot = {
			target,
			pointerId: event.pointerId,
			startX: event.clientX,
			startScrollLeft: scrollLeft,
			startZoomLevel: zoomLevel,
			thumbLeft: metrics.thumbLeft,
			thumbWidth: metrics.thumbWidth,
			thumbTravel: metrics.thumbTravel,
			maxScrollLeft: metrics.maxScrollLeft,
			trackWidth
		};
		dragTarget = target;
		window.addEventListener('pointermove', moveDrag);
		window.addEventListener('pointerup', finishPointerDrag);
		window.addEventListener('pointercancel', cancelPointerDrag);
		window.addEventListener('keydown', onWindowKeydown);
	}

	function moveDrag(event: PointerEvent): void {
		const snapshot = dragSnapshot;
		if (!snapshot || event.pointerId !== snapshot.pointerId) return;
		const deltaX = event.clientX - snapshot.startX;
		if (snapshot.target === 'thumb') {
			const pan = timelineNavigatorPan({
				startThumbLeft: snapshot.thumbLeft,
				deltaX,
				thumbTravel: snapshot.thumbTravel,
				maxScrollLeft: snapshot.maxScrollLeft
			});
			schedulePreview({
				thumbLeft: pan.thumbLeft,
				thumbWidth: snapshot.thumbWidth,
				scrollLeft: pan.scrollLeft
			});
			return;
		}
		const resized = timelineNavigatorResize({
			handle: snapshot.target,
			deltaX,
			startThumbLeft: snapshot.thumbLeft,
			startThumbWidth: snapshot.thumbWidth,
			trackWidth: snapshot.trackWidth,
			viewportWidth,
			headerWidth,
			contentFrames,
			minThumbWidth: coarsePointer ? 88 : undefined
		});
		schedulePreview({
			thumbLeft: resized.thumbLeft,
			thumbWidth: resized.thumbWidth,
			scrollLeft: resized.scrollLeft,
			zoomLevel: resized.zoomLevel
		});
	}

	function stopDrag(cancelled: boolean): void {
		const snapshot = dragSnapshot;
		if (!snapshot) return;
		if (animationFrame !== null) {
			cancelAnimationFrame(animationFrame);
			animationFrame = null;
		}
		if (!cancelled) flushPreview();
		else if (snapshot.target === 'thumb') onscroll(snapshot.startScrollLeft);
		else onzoom(snapshot.startZoomLevel, snapshot.startScrollLeft);
		pendingPreview = null;
		dragPreview = null;
		dragSnapshot = null;
		dragTarget = null;
		window.removeEventListener('pointermove', moveDrag);
		window.removeEventListener('pointerup', finishPointerDrag);
		window.removeEventListener('pointercancel', cancelPointerDrag);
		window.removeEventListener('keydown', onWindowKeydown);
	}

	function finishPointerDrag(event: PointerEvent): void {
		if (event.pointerId === dragSnapshot?.pointerId) stopDrag(false);
	}

	function cancelPointerDrag(event: PointerEvent): void {
		if (event.pointerId === dragSnapshot?.pointerId) stopDrag(true);
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		stopDrag(true);
	}

	function clickTrack(event: MouseEvent): void {
		if (!trackNode || dragTarget || metrics.thumbTravel <= 0) return;
		const x = event.clientX - trackNode.getBoundingClientRect().left;
		const thumbLeft = Math.min(metrics.thumbTravel, Math.max(0, x - metrics.thumbWidth / 2));
		onscroll((thumbLeft / metrics.thumbTravel) * metrics.maxScrollLeft);
	}

	function onTrackKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Home' && event.key !== 'End') return;
		event.preventDefault();
		onscroll(event.key === 'Home' ? 0 : metrics.maxScrollLeft);
	}

	function onThumbKeydown(event: KeyboardEvent): void {
		const step = event.shiftKey ? viewportWidth : Math.max(1, viewportWidth * 0.1);
		let next: number | null = null;
		if (event.key === 'ArrowLeft') next = scrollLeft - step;
		else if (event.key === 'ArrowRight') next = scrollLeft + step;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = metrics.maxScrollLeft;
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		onscroll(Math.min(metrics.maxScrollLeft, Math.max(0, next)));
	}

	function onHandleKeydown(event: KeyboardEvent, handle: 'left' | 'right'): void {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		event.stopPropagation();
		const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 20 : 5);
		const resized = timelineNavigatorResize({
			handle,
			deltaX: delta,
			startThumbLeft: metrics.thumbLeft,
			startThumbWidth: metrics.thumbWidth,
			trackWidth,
			viewportWidth,
			headerWidth,
			contentFrames,
			minThumbWidth: coarsePointer ? 88 : undefined
		});
		onzoom(resized.zoomLevel, resized.scrollLeft);
	}

	onMount(() => {
		if (!trackNode) return;
		// Let ResizeObserver deliver the initial width after first layout instead of
		// forcing a synchronous layout via clientWidth during mount.
		resizeObserver = new ResizeObserver(([entry]) => {
			if (!entry) return;
			const nextWidth = Math.round(entry.contentRect.width);
			if (trackWidth === 0) {
				if (nextWidth > 0) trackWidth = nextWidth;
				return;
			}
			if (navigatorFrame !== null) return;
			// trackWidth drives thumb/zoom math, which can toggle scrollbars and
			// change the observed width again: round, coalesce, and skip equals.
			navigatorFrame = requestAnimationFrame(() => {
				navigatorFrame = null;
				const latestWidth = Math.round(entry.contentRect.width);
				if (latestWidth !== Math.round(trackWidth)) trackWidth = latestWidth;
			});
		});
		resizeObserver.observe(trackNode);
		pointerMediaQuery = window.matchMedia('(pointer: coarse)');
		pointerMediaListener = () => (coarsePointer = pointerMediaQuery?.matches ?? false);
		pointerMediaListener();
		pointerMediaQuery.addEventListener('change', pointerMediaListener);
	});

	onDestroy(() => {
		resizeObserver?.disconnect();
		if (navigatorFrame !== null) cancelAnimationFrame(navigatorFrame);
		if (pointerMediaListener)
			pointerMediaQuery?.removeEventListener('change', pointerMediaListener);
		if (dragSnapshot) stopDrag(true);
		if (animationFrame !== null) cancelAnimationFrame(animationFrame);
	});
</script>

<div
	class="editor-protected-surface h-6 border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-2 py-1 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:py-0"
	data-editor-protected="timeline-navigator"
	data-timeline-navigator
	role="group"
	aria-label={m.video_editor_timeline_navigator()}
>
	<div
		bind:this={trackNode}
		class="relative h-full overflow-hidden rounded-sm bg-[var(--video-editor-control)]"
		role="toolbar"
		tabindex="0"
		aria-label={m.video_editor_timeline_navigator()}
		aria-controls="video-editor-timeline-scroll"
		onclick={clickTrack}
		onkeydown={onTrackKeydown}
	>
		<canvas
			bind:this={overviewCanvas}
			class="pointer-events-none absolute inset-0 size-full"
			aria-hidden="true"
		></canvas>
		<div
			class="absolute top-0 z-10 flex h-full touch-none items-center justify-between rounded-sm border border-[var(--video-editor-border)] bg-[var(--video-editor-control-hover)]/80 focus-visible:border-[var(--video-editor-focus-border)] focus-visible:outline-none {dragTarget
				? 'cursor-grabbing bg-[var(--video-editor-control-hover)]'
				: 'cursor-grab hover:bg-[var(--video-editor-control-hover)]'}"
			style="left:{renderedThumbLeft}px;width:{renderedThumbWidth}px"
			role="scrollbar"
			tabindex="0"
			aria-label={m.video_editor_timeline_navigator_view()}
			aria-orientation="horizontal"
			aria-controls="video-editor-timeline-scroll"
			aria-valuemin="0"
			aria-valuemax="100"
			aria-valuenow={scrollPercent}
			data-timeline-navigator-thumb
			onpointerdown={(event) => startDrag(event, 'thumb')}
			onkeydown={onThumbKeydown}
			onclick={(event) => event.stopPropagation()}
		>
			<button
				onpointerdown={(event: PointerEvent) => startDrag(event, 'left')}
				onkeydown={(event: KeyboardEvent) => onHandleKeydown(event, 'left')}
				onclick={(event: MouseEvent) => event.stopPropagation()}
				type="button"
				class="relative z-20 flex h-full w-3 shrink-0 cursor-ew-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:w-11"
				aria-label={m.video_editor_timeline_navigator_zoom_start()}
			>
				<span class="size-1 rounded-full bg-[var(--video-editor-text)] opacity-85"></span>
			</button>
			<span
				class="h-0.5 w-8 max-w-[35%] rounded-full bg-[var(--video-editor-text)] opacity-30"
				aria-hidden="true"
			></span>
			<button
				onpointerdown={(event: PointerEvent) => startDrag(event, 'right')}
				onkeydown={(event: KeyboardEvent) => onHandleKeydown(event, 'right')}
				onclick={(event: MouseEvent) => event.stopPropagation()}
				type="button"
				class="relative z-20 flex h-full w-3 shrink-0 cursor-ew-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:w-11"
				aria-label={m.video_editor_timeline_navigator_zoom_end()}
			>
				<span class="size-1 rounded-full bg-[var(--video-editor-text)] opacity-85"></span>
			</button>
		</div>
	</div>
</div>
