<script module lang="ts">
	import { tick, untrack } from 'svelte';
	import type { TimelineWaveformRenderData } from './timeline-media-tiles.svelte';
	import { TIMELINE_WAVEFORM_HEIGHT } from '#lib/video-editor/timeline/waveform-render-window.ts';
	import { canvasThemeVersion } from '#lib/video-editor/timeline/canvas-theme.ts';

	const CLIP_FILLS = new Set([
		'video',
		'audio',
		'image',
		'text',
		'subtitle',
		'shape',
		'adjustment',
		'composition'
	]);

	let cachedWaveformColor = '';
	let cachedWaveformTheme = -1;

	function resolveWaveformColor(node: HTMLElement): string {
		const theme = canvasThemeVersion();
		if (cachedWaveformColor && cachedWaveformTheme === theme) return cachedWaveformColor;
		const value = getComputedStyle(node).getPropertyValue('--video-editor-clip-label').trim();
		cachedWaveformColor = value || '#ffffff';
		cachedWaveformTheme = theme;
		return cachedWaveformColor;
	}

	function drawWaveformCanvas(
		canvas: HTMLCanvasElement,
		waveform: TimelineWaveformRenderData
	): void {
		const columns = waveform.columns;
		const columnCount = Math.floor(columns.length / 2);
		const density = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
		const width = Math.max(1, Math.round(Math.min(4096, Math.ceil(waveform.widthPx)) * density));
		const height = Math.round(TIMELINE_WAVEFORM_HEIGHT * density);
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		ctx.clearRect(0, 0, width, height);
		if (columnCount <= 0) return;

		ctx.fillStyle = resolveWaveformColor(canvas);
		ctx.globalAlpha = 0.85;
		const center = height / 2;
		const reverse = waveform.reverseColumns;

		// Separate bars on whole pixels draw several times faster than one path with all of them.
		let x = 0;
		for (let column = 0; column < columnCount; column += 1) {
			const sourceIndex = (reverse ? columnCount - column - 1 : column) * 2;
			const peak = columns[sourceIndex + 1] ?? 0;
			const clamped = peak > 1 ? 1 : peak < 0 ? 0 : peak;
			const halfH = Math.max(density / 2, clamped * center);
			const end = Math.round(((column + 1) * width) / columnCount);
			if (end > x) ctx.fillRect(x, center - halfH, end - x, halfH * 2);
			x = end;
		}
	}

	function waveformCanvasAction(canvas: HTMLCanvasElement, initial: TimelineWaveformRenderData) {
		let lastColumns = initial.columns;
		let lastWidthPx = initial.widthPx;
		let lastReverse = initial.reverseColumns;
		let current = initial;
		$effect(() => {
			canvasThemeVersion();
			untrack(() => drawWaveformCanvas(canvas, current));
		});
		return {
			update(next: TimelineWaveformRenderData) {
				current = next;
				// Skip redraw when only CSS displayScale changed during continuous zoom.
				if (
					next.columns === lastColumns &&
					next.widthPx === lastWidthPx &&
					next.reverseColumns === lastReverse
				) {
					return;
				}
				lastColumns = next.columns;
				lastWidthPx = next.widthPx;
				lastReverse = next.reverseColumns;
				drawWaveformCanvas(canvas, next);
			}
		};
	}
</script>

<!--
	One timeline clip. A label row on top, the filmstrip below it and, for
	clips that carry sound, the waveform in a bottom band, never over the
	filmstrip. With the Select tool, the pointer position on an edge chooses
	trim, ripple or roll (smart trim zones). The panel owns gestures; a clip
	only reports what was pressed where.
-->
<script lang="ts">
	import FocusStrip from './demo/focus-strip.svelte';
	import { demoSession } from '../demo/session.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '@openpost/ui/components/tooltip';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { isAnimatedImageMedia } from '#lib/video-editor/media/animated-image-plan.ts';
	import {
		AUDIO_VOLUME_DB_MAX,
		AUDIO_VOLUME_DB_MIN,
		audioVolumeLinePercent,
		audioVolumeWaveformScale,
		formatAudioVolumeDb
	} from '#lib/video-editor/timeline/audio-volume-line.ts';
	import {
		resolveSmartTrimIntent,
		smartTrimCursor,
		smartTrimIntentToHandle,
		smartTrimIntentToMode,
		SMART_TRIM_EDGE_ZONE_PX,
		type SmartTrimIntent
	} from '#lib/video-editor/timeline/smart-trim-zones.ts';
	import type { TimelineTool } from '#lib/video-editor/timeline/stores/timeline-tool-store.svelte.ts';
	import FilmstripTile from './filmstrip-tile.svelte';
	import TimelineFadeHandles from './timeline-fade-handles.svelte';
	import TimelineLinkedSyncBadge from './timeline-linked-sync-badge.svelte';
	import TimelineKeyframeTicks from './timeline-keyframe-ticks.svelte';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import type { TimelineMediaTiles } from './timeline-media-tiles.svelte';
	import type { TimelineAudioVolume } from './timeline-audio-volume.svelte';
	import type { TimelineDropTargets } from './timeline-drop-targets.svelte';

	export type ClipDragKind =
		| 'move'
		| 'track-push'
		| 'trim-start'
		| 'trim-end'
		| 'slip'
		| 'slide'
		| 'rate-stretch'
		| 'rate-stretch-start'
		| 'rate-stretch-end';

	export interface ClipTrimContext {
		hasLeftNeighbor: boolean;
		hasRightNeighbor: boolean;
		hasStartBridge: boolean;
		hasEndBridge: boolean;
	}

	let {
		item,
		displayItem,
		headerWidth,
		pxPerFrame,
		trackHeight,
		fps,
		selected,
		trackLocked,
		dimmed,
		tool,
		rippleTrimEnabled = false,
		pushAvailability,
		pushTitle,
		syncOffsetFrames,
		ariaLabel,
		keyboardMoving,
		ghost,
		trimPreviewing = false,
		suppressFadeHandles = false,
		tiles,
		audio,
		drops,
		trimContext,
		onstartdrag,
		onrazor,
		onselect,
		onopen,
		onkeyboardmove,
		ontrimkey,
		onhint,
		onedit
	}: {
		item: TimelineItem;
		/** The item with any sync-lock ripple preview applied. */
		displayItem: TimelineItem;
		headerWidth: number;
		pxPerFrame: number;
		trackHeight: number;
		fps: number;
		selected: boolean;
		trackLocked: boolean;
		/** The clip's track is hidden or muted. */
		dimmed: boolean;
		tool: TimelineTool;
		rippleTrimEnabled?: boolean;
		pushAvailability: 'ready' | 'no-gap' | 'locked';
		pushTitle: string | undefined;
		syncOffsetFrames: number | null;
		ariaLabel: string;
		keyboardMoving: boolean;
		/** Drag ghost offset in pixels while this clip moves. */
		ghost: { x: number; y: number } | undefined;
		/** True while a local trim preview overrides this clip's bounds. */
		trimPreviewing?: boolean;
		/** Suppresses mounting fade handles during marquee box selection. */
		suppressFadeHandles?: boolean;
		tiles: TimelineMediaTiles;
		audio: TimelineAudioVolume;
		drops: TimelineDropTargets;
		trimContext: (item: TimelineItem) => ClipTrimContext;
		onstartdrag: (event: PointerEvent, kind: ClipDragKind, mode: 'ripple' | 'roll' | null) => void;
		onrazor: (event: PointerEvent) => void;
		onselect: (event: MouseEvent) => void;
		onopen: () => void;
		onkeyboardmove: () => void;
		ontrimkey: (event: KeyboardEvent, kind: ClipDragKind) => void;
		onhint: (hint: string | null) => void;
		onedit: () => void;
	} = $props();

	const LABEL_ROW_MIN_TRACK_HEIGHT = 56;
	const left = $derived(headerWidth + displayItem.from * pxPerFrame);
	const width = $derived(displayItem.durationInFrames * pxPerFrame);
	const labelRow = $derived(trackHeight >= LABEL_ROW_MIN_TRACK_HEIGHT);
	const fill = $derived(
		`var(--video-editor-clip-${CLIP_FILLS.has(item.type) ? item.type : 'video'})`
	);
	const mediaItem = $derived(trimPreviewing ? item : displayItem);
	const mediaShiftPx = $derived(trimPreviewing ? (item.from - displayItem.from) * pxPerFrame : 0);
	const videoFilmstrip = $derived(
		editorSettings.showFilmstrips && item.type === 'video'
			? tiles.filmstripTilesFor(mediaItem)
			: null
	);
	const animatedFilmstrip = $derived(
		editorSettings.showFilmstrips &&
			item.type === 'image' &&
			item.mediaId &&
			isAnimatedImageMedia(mediaPool.get(item.mediaId))
			? tiles.animatedImageTilesFor(mediaItem)
			: null
	);
	const hasFilmstrip = $derived(
		(videoFilmstrip !== null && videoFilmstrip.tiles.length > 0) ||
			(animatedFilmstrip !== null && animatedFilmstrip.tiles.length > 0)
	);
	const waveform = $derived(
		editorSettings.showWaveforms && !mediaItem.audioDetached
			? tiles.timelineWaveform(mediaItem)
			: null
	);
	// Combined clips split their body: filmstrip on top, sound in a bottom band.
	const waveformBand = $derived(waveform !== null && hasFilmstrip);
	/** Keyframe ticks need about 40 px per second before they read as marks, not texture. */
	const showKeyframeTicks = $derived(
		item.type === 'video' && editorSession.snapCutsToKeyframes && pxPerFrame * fps >= 40
	);
	const volumeDb = $derived(item.type === 'audio' ? audio.audioVolumeDb(displayItem) : 0);
	const mountFadeHandles = $derived(
		!suppressFadeHandles &&
			selected &&
			(item.type === 'audio' || item.type === 'video' || item.type === 'composition')
	);
	const passiveFadeInPct = $derived.by(() => {
		if (mountFadeHandles) return 0;
		const fadeSec =
			item.type === 'audio'
				? Math.max(0, (displayItem.audioFadeIn ?? 0) - (displayItem.audioFadeOffsets?.in ?? 0))
				: item.type === 'video' || item.type === 'composition'
					? Math.max(0, (displayItem.fadeIn ?? 0) - (displayItem.videoFadeOffsets?.in ?? 0))
					: 0;
		if (!(fadeSec > 0) || !(displayItem.durationInFrames > 0) || !(fps > 0)) return 0;
		return Math.min(100, (fadeSec / (displayItem.durationInFrames / fps)) * 100);
	});
	const passiveFadeOutPct = $derived.by(() => {
		if (mountFadeHandles) return 0;
		const fadeSec =
			item.type === 'audio'
				? Math.max(0, (displayItem.audioFadeOut ?? 0) - (displayItem.audioFadeOffsets?.out ?? 0))
				: item.type === 'video' || item.type === 'composition'
					? Math.max(0, (displayItem.fadeOut ?? 0) - (displayItem.videoFadeOffsets?.out ?? 0))
					: 0;
		if (!(fadeSec > 0) || !(displayItem.durationInFrames > 0) || !(fps > 0)) return 0;
		return Math.min(100, (fadeSec / (displayItem.durationInFrames / fps)) * 100);
	});

	// Only track push has a tooltip. Adding it replaces the button, so keyboard focus moves along.
	const hasTip = $derived(Boolean(pushTitle));
	let bodyElement = $state.raw<HTMLButtonElement | null>(null);
	$effect.pre(() => {
		void hasTip;
		const body = untrack(() => bodyElement);
		if (!body || document.activeElement !== body) return;
		void tick().then(() => {
			if (bodyElement !== body) bodyElement?.focus({ preventScroll: true });
		});
	});

	let intent = $state<SmartTrimIntent>(null);
	const cursor = $derived(cursorFor(tool, intent));

	function cursorFor(current: TimelineTool, smart: SmartTrimIntent): string {
		if (trackLocked) return 'not-allowed';
		switch (current) {
			case 'razor':
				return 'crosshair';
			case 'track-push':
				return pushAvailability === 'ready' ? 'col-resize' : 'not-allowed';
			case 'rate-stretch':
				return 'ew-resize';
			case 'slip':
			case 'slide':
				return 'move';
			default:
				return smartTrimCursor(smart) ?? 'grab';
		}
	}

	function intentHint(next: SmartTrimIntent): string | null {
		const mode = smartTrimIntentToMode(next);
		if (mode === 'roll') return m.video_editor_smart_trim_roll();
		if (mode === 'ripple') return m.video_editor_smart_trim_ripple();
		return next ? m.video_editor_smart_trim_trim() : null;
	}

	function updateIntent(event: PointerEvent): void {
		if (tool !== 'select' || trackLocked || event.buttons !== 0 || event.pointerType === 'touch') {
			setIntent(null);
			return;
		}
		if (!(event.currentTarget instanceof HTMLElement)) return;
		const rect = event.currentTarget.getBoundingClientRect();
		const x = event.clientX - rect.left;
		if (x > SMART_TRIM_EDGE_ZONE_PX + 2 && x < rect.width - SMART_TRIM_EDGE_ZONE_PX - 2) {
			setIntent(null);
			return;
		}
		const context = trimContext(item);
		setIntent(
			resolveSmartTrimIntent({
				x,
				width: rect.width,
				...context,
				// Ripple trims only when the user explicitly opts in via the toolbar toggle.
				preferRippleOuterEdges: rippleTrimEnabled,
				currentIntent: intent
			})
		);
	}

	function setIntent(next: SmartTrimIntent): void {
		if (next === intent) return;
		intent = next;
		onhint(intentHint(next));
	}

	function clearIntent(): void {
		setIntent(null);
	}

	function pressBody(event: PointerEvent): void {
		if (tool === 'razor') {
			onrazor(event);
			return;
		}
		if (tool === 'select') {
			const handle = smartTrimIntentToHandle(intent);
			const mode = smartTrimIntentToMode(intent);
			setIntent(null);
			onstartdrag(
				event,
				handle === 'start' ? 'trim-start' : handle === 'end' ? 'trim-end' : 'move',
				mode
			);
			return;
		}
		if (tool === 'rate-stretch') {
			if (!(event.currentTarget instanceof HTMLElement)) return;
			const rect = event.currentTarget.getBoundingClientRect();
			const x = event.clientX - rect.left;
			onstartdrag(
				event,
				x <= SMART_TRIM_EDGE_ZONE_PX
					? 'rate-stretch-start'
					: x >= rect.width - SMART_TRIM_EDGE_ZONE_PX
						? 'rate-stretch-end'
						: 'rate-stretch',
				null
			);
			return;
		}
		onstartdrag(event, tool, null);
	}

	function bodyKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		event.stopPropagation();
		onkeyboardmove();
	}

	const edgeKinds = $derived<[ClipDragKind, ClipDragKind]>(
		tool === 'rate-stretch'
			? ['rate-stretch-start', 'rate-stretch-end']
			: tool === 'track-push'
				? ['track-push', 'trim-end']
				: ['trim-start', 'trim-end']
	);
	const edgeHighlight = $derived(smartTrimIntentToHandle(intent));
	const edgeMode = $derived(smartTrimIntentToMode(intent));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="group/timeline-item absolute top-1 flex h-[calc(100%-8px)] touch-none flex-col overflow-hidden rounded-sm border text-start {selected
		? 'border-[var(--video-editor-accent)] ring-1 ring-[var(--video-editor-accent)]'
		: 'border-transparent'} {keyboardMoving
		? 'outline-2 outline-offset-1 outline-[var(--video-editor-focus)] outline-dashed'
		: ''} {ghost ? 'z-[60] opacity-90 shadow-lg will-change-transform' : ''} {trackLocked
		? 'opacity-75'
		: ''} {item.disabled ? 'opacity-40 saturate-0' : ''}"
	style:left="{left}px"
	style:width="{width}px"
	style:background={fill}
	style:transform={ghost ? `translate(${ghost.x}px, ${ghost.y}px)` : undefined}
	style:contain="layout style"
	data-timeline-item-id={item.id}
	data-clip-disabled={item.disabled ? '' : undefined}
	data-editor-shortcuts-enabled
	ondragenter={(event) => drops.previewCatalogDrop(event, item.id)}
	ondragover={(event) => drops.previewCatalogDrop(event, item.id)}
	ondragleave={(event) => drops.leaveCatalogDrop(event, item.id)}
	ondrop={(event) => drops.dropCatalogItem(event, item.id)}
>
	<!-- The label starts after the fade handle, which sits in the clip's top corner. -->
	{#if labelRow}
		<div
			class="relative z-10 flex h-[18px] shrink-0 items-center gap-1 overflow-hidden ps-5 pe-2 text-[11px] leading-none font-medium tracking-[-0.005em] text-[var(--video-editor-clip-label)]"
		>
			<span class="min-w-0 flex-1 truncate" dir="auto">{item.label}</span>
			{#if syncOffsetFrames !== null}
				<TimelineLinkedSyncBadge offsetFrames={syncOffsetFrames} {fps} clipWidthPx={width} />
			{/if}
			{#if item.isReversed}
				<Tip label={m.video_editor_clip_reverse()}>
					{#snippet trigger(props)}
						<span {...props} class="shrink-0 font-semibold"
							>{m.video_editor_clip_reverse_badge()}</span
						>
					{/snippet}
				</Tip>
			{/if}
		</div>
	{/if}
	<div class="relative min-h-0 flex-1">
		{#if videoFilmstrip && videoFilmstrip.tiles.length > 0}
			<div
				class="pointer-events-none absolute inset-x-0 top-0 overflow-hidden {waveformBand
					? 'bottom-[40%]'
					: 'bottom-0'}"
				data-filmstrip
			>
				<FilmstripTile
					tiles={videoFilmstrip.tiles}
					frameByIndex={videoFilmstrip.frameByIndex}
					displayScale={videoFilmstrip.displayScale}
					offsetPx={mediaShiftPx}
				/>
			</div>
		{:else if animatedFilmstrip && animatedFilmstrip.tiles.length > 0}
			<div
				class="pointer-events-none absolute inset-x-0 top-0 overflow-hidden {waveformBand
					? 'bottom-[40%]'
					: 'bottom-0'}"
				data-filmstrip
			>
				<FilmstripTile
					tiles={animatedFilmstrip.tiles}
					animatedFrames={animatedFilmstrip.frames.frames}
				/>
			</div>
		{/if}
		{#if waveform}
			<div
				class="pointer-events-none absolute inset-x-0 bottom-0 overflow-hidden {waveformBand
					? 'h-[40%] border-t border-[color-mix(in_oklch,var(--video-editor-clip-label)_20%,transparent)] bg-[color-mix(in_oklch,var(--video-editor-clip-audio)_70%,transparent)]'
					: 'top-0'}"
				data-waveform-band={waveformBand ? '' : undefined}
			>
				<canvas
					class="absolute inset-y-0 h-full origin-center"
					style="left:{waveform.leftPx * waveform.displayScale +
						mediaShiftPx}px;width:{waveform.widthPx *
						waveform.displayScale}px;transform:scaleY({item.type === 'audio'
						? audioVolumeWaveformScale(volumeDb)
						: 1})"
					use:waveformCanvasAction={waveform}
					data-waveform-window
					data-render-width={waveform.widthPx}
					data-clip-width={waveform.clipWidthPx}
				></canvas>
			</div>
		{/if}
		{#if !labelRow}
			<span
				class="pointer-events-none absolute start-4 top-0.5 z-10 max-w-[calc(100%-20px)] truncate rounded-sm px-1.5 text-[10.5px] leading-4 font-medium text-[var(--video-editor-clip-label)]"
				style:background="color-mix(in oklch, {fill} 80%, transparent)"
				dir="auto">{item.label}</span
			>
		{/if}
	</div>

	{#if showKeyframeTicks}
		<TimelineKeyframeTicks item={displayItem} {fps} {pxPerFrame} />
	{/if}
	{#if dimmed}
		<div class="clip-dither pointer-events-none absolute inset-0 z-20" aria-hidden="true"></div>
	{/if}

	{#if drops.transitionDropPreview?.hoveredItemId === item.id}
		<div
			class="pointer-events-none absolute inset-y-0 z-40 w-1/3 border border-dashed border-[var(--video-editor-accent-strong)] bg-[var(--video-editor-accent-soft)] {drops
				.transitionDropPreview.edge === 'left'
				? 'start-0 rounded-s-sm'
				: 'end-0 rounded-e-sm'}"
			data-transition-drop-preview
			data-transition-edge={drops.transitionDropPreview.edge}
		></div>
	{/if}
	{#if drops.effectDropTargetIds.includes(item.id)}
		<div
			class="pointer-events-none absolute inset-0 z-40 rounded-sm border border-dashed border-[var(--video-editor-accent)] bg-[var(--video-editor-accent-soft)]"
			data-effect-drop-preview
		>
			{#if drops.effectDropHoveredItemId === item.id}
				<span class="sr-only" role="status" aria-live="polite">
					{m.video_editor_effects_drop_ready({ count: drops.effectDropTargetIds.length })}
				</span>
				{#if drops.effectDropTargetIds.length > 1}
					<span
						class="absolute end-1 top-1 rounded-full bg-[var(--video-editor-accent)] px-1.5 py-0.5 text-xs font-medium text-[var(--video-editor-accent-text)]"
					>
						{m.video_editor_effects_drop_count({ count: drops.effectDropTargetIds.length })}
					</span>
				{/if}
			{/if}
		</div>
	{/if}

	{#snippet bodyButton(extraProps: Record<string, unknown>)}
		<button
			{...extraProps}
			bind:this={bodyElement}
			type="button"
			class="absolute inset-0 z-[25] text-start"
			style:cursor
			aria-pressed={selected}
			aria-label={ariaLabel}
			aria-disabled={tool === 'track-push' && pushAvailability !== 'ready'}
			onpointermove={updateIntent}
			onpointerleave={clearIntent}
			onclick={(event) => {
				event.stopPropagation();
				if (event.detail === 0) onselect(event);
			}}
			ondblclick={(event) => {
				if (!item.compositionId) return;
				event.stopPropagation();
				onopen();
			}}
			onkeydown={bodyKeydown}
			onpointerdown={pressBody}
		></button>
	{/snippet}

	{#if hasTip}
		<Tip label={pushTitle ?? ''} side="top">
			{#snippet trigger(props)}
				{@render bodyButton(props)}
			{/snippet}
		</Tip>
	{:else}
		{@render bodyButton({})}
	{/if}

	{#if edgeHighlight}
		<div
			class="pointer-events-none absolute inset-y-0 z-30 w-1 {edgeHighlight === 'start'
				? 'start-0'
				: 'end-0'} {edgeMode === 'roll'
				? 'bg-[var(--video-editor-accent-strong)]'
				: edgeMode === 'ripple'
					? 'bg-[var(--video-editor-accent)]'
					: 'bg-[var(--video-editor-clip-label)]'}"
			data-smart-trim={intent}
			aria-hidden="true"
		></div>
	{/if}

	{#if item.demo?.role === 'screen' && item.demo.focus?.length}
		{#if demoSession.editing === item.id && !trackLocked && tool === 'select'}
			{#each item.demo.focus as z (z.id)}<FocusStrip {item} {fps} {pxPerFrame} {z} />{/each}
		{:else}
			<span
				class="pointer-events-none absolute end-1 bottom-1 z-30 rounded-sm bg-[var(--video-editor-panel)] px-1 text-[10px] text-[var(--video-editor-text)]"
				>{m.demo_count({ count: item.demo.focus.length })}</span
			>
		{/if}
	{/if}
	{#if mountFadeHandles}
		<TimelineFadeHandles
			item={displayItem}
			clipWidthPx={width}
			{selected}
			{trackLocked}
			activeEditTool={tool === 'select' ? null : tool}
			{onedit}
		/>
	{:else if passiveFadeInPct > 0 || passiveFadeOutPct > 0}
		{#if passiveFadeInPct > 0}
			<div
				class="pointer-events-none absolute inset-y-0 start-0 z-10 bg-gradient-to-r from-[color-mix(in_oklch,var(--video-editor-canvas)_45%,transparent)] to-transparent"
				style="width:{passiveFadeInPct}%"
				aria-hidden="true"
			></div>
		{/if}
		{#if passiveFadeOutPct > 0}
			<div
				class="pointer-events-none absolute inset-y-0 end-0 z-10 bg-gradient-to-l from-[color-mix(in_oklch,var(--video-editor-canvas)_45%,transparent)] to-transparent"
				style="width:{passiveFadeOutPct}%"
				aria-hidden="true"
			></div>
		{/if}
	{/if}

	{#if item.type === 'audio' && selected && tool === 'select'}
		<button
			type="button"
			role="slider"
			class="absolute inset-x-0 z-30 h-3 -translate-y-1/2 cursor-ns-resize touch-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-clip-label)] [@media(pointer:coarse)]:h-11"
			style="top:{audioVolumeLinePercent(volumeDb)}%"
			aria-label={`${m.video_editor_clip_volume()}: ${formatAudioVolumeDb(volumeDb)}`}
			aria-valuemin={AUDIO_VOLUME_DB_MIN}
			aria-valuemax={AUDIO_VOLUME_DB_MAX}
			aria-valuenow={volumeDb}
			aria-valuetext={formatAudioVolumeDb(volumeDb)}
			onpointerdown={(event) => audio.startAudioVolumeDrag(event, item)}
			onkeydown={(event) => audio.adjustAudioVolumeWithKeyboard(event, item)}
			ondblclick={(event) => {
				event.preventDefault();
				event.stopPropagation();
				audio.setAudioVolumeFromTimeline(item, 0);
			}}
		>
			<span
				class="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[color-mix(in_oklch,var(--video-editor-clip-label)_75%,transparent)]"
			></span>
			{#if audio.audioVolumeDrag?.itemId === item.id}
				<span
					class="pointer-events-none absolute end-1 bottom-full mb-1 rounded bg-[var(--video-editor-overlay)] px-1.5 py-0.5 font-mono text-xs text-[var(--video-editor-overlay-text)] shadow-lg"
					data-audio-volume-readout
				>
					{formatAudioVolumeDb(volumeDb)}
				</span>
			{/if}
		</button>
	{/if}

	<!-- Keyboard trim: focus an edge and use the arrow keys. The pointer uses the
	     smart trim zones on the clip body instead. -->
	{#each [0, 1] as const as edge (edge)}
		<button
			type="button"
			class="pointer-events-none absolute inset-y-0 z-20 w-2 opacity-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-clip-label)] {edge ===
			0
				? 'start-0'
				: 'end-0'}"
			aria-label={tool === 'rate-stretch'
				? m.video_editor_rate_stretch()
				: edge === 0
					? m.video_editor_trim_start()
					: m.video_editor_trim_end()}
			onkeydown={(event) => ontrimkey(event, edgeKinds[edge])}
		></button>
	{/each}
</div>

<style>
	/* Hidden and muted tracks dim their clips with the ordered-dither signature. */
	.clip-dither {
		background-color: color-mix(in oklch, var(--video-editor-panel) 30%, transparent);
		background-image: repeating-conic-gradient(var(--video-editor-panel) 0 25%, transparent 0 50%);
		background-size: 2px 2px;
	}
</style>
