import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	getWaveform,
	cachedWaveform,
	subscribeWaveform
} from '#lib/video-editor/media/waveform-client.ts';
import type { WaveformData } from '#lib/video-editor/media/waveform-client.ts';
import { parseWaveformKey, waveformKey } from '#lib/video-editor/media/waveform-key.ts';
import { planTimelineWaveformDemand } from '#lib/video-editor/timeline/waveform-demand.ts';
import {
	mappedTimelineWaveformSourceBoundaries,
	planTimelineWaveformRenderWindow
} from '#lib/video-editor/timeline/waveform-render-window.ts';
import { peaksForMappedWindow, peaksForWindow } from '#lib/video-editor/media/peaks.ts';
import { filmstripCache, type FilmstripFrame } from '#lib/video-editor/media/filmstrip-client.ts';
import {
	animatedImageCache,
	type AnimatedImageFrames
} from '#lib/video-editor/media/animated-image-client.ts';
import {
	computeAnimatedImageTiles,
	isAnimatedImageMedia
} from '#lib/video-editor/media/animated-image-plan.ts';
import {
	computeFilmstripTiles,
	visibleFilmstripTargetIndices,
	type FilmstripTile
} from '#lib/video-editor/media/filmstrip-plan.ts';
import {
	hasVariableSpeed,
	timelineOffsetToSourceFrame
} from '#lib/video-editor/timeline/source-time-map.ts';
import {
	buildTimelineItemRangeIndex,
	type TimelineItemRangeIndex
} from '#lib/video-editor/timeline/timeline-viewport.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';

export const FILMSTRIP_TILE_WIDTH_PX = 96;
export const FILMSTRIP_OVERSCAN_PX = FILMSTRIP_TILE_WIDTH_PX * 2;
const FILMSTRIP_FULL_CLIP_MAX_PX = 2048;
const FILMSTRIP_WINDOW_QUANTUM_PX = 512;
/** After a failure the next scroll or zoom asks again, but not in a tight loop. */
const FILMSTRIP_RETRY_MS = 2000;
const WAVEFORM_DEMAND_DELAY_MS = 90;
const ZOOM_RASTER_SETTLE_MS = 100;
const ZOOM_RASTER_MIN_RATIO = 0.55;
const ZOOM_RASTER_MAX_RATIO = 1.85;

export interface TimelineWaveformRenderData {
	columns: Float32Array;
	reverseColumns: boolean;
	leftPx: number;
	widthPx: number;
	clipWidthPx: number;
	displayScale: number;
}

export interface TimelineFilmstripRenderData {
	tiles: FilmstripTile[];
	frames: readonly FilmstripFrame[];
	frameByIndex: ReadonlyMap<number, FilmstripFrame>;
	clipWidthPx: number;
	displayScale: number;
}

export interface TimelineAnimatedImageRenderData {
	tiles: ReturnType<typeof computeAnimatedImageTiles>;
	frames: AnimatedImageFrames;
}

export interface TimelineMediaTilesInput {
	viewport: () => { scrollLeft: number; width: number };
	pxPerFrame: () => number;
	fps: () => number;
	visibleItemIds: () => ReadonlySet<string>;
	frameToPx: (frame: number) => number;
	headerWidth: number;
	isFrozen?: () => boolean;
}

interface FilmstripStateEntry {
	frames: readonly FilmstripFrame[];
	frameByIndex: Map<number, FilmstripFrame>;
	failed: boolean;
}

interface WaveformCacheEntry {
	peaks: Float32Array;
	loadedSamples: number;
	isComplete: boolean;
	key: string;
	value: TimelineWaveformRenderData;
}

interface FilmstripTileCacheEntry {
	frames: readonly FilmstripFrame[];
	key: string;
	value: TimelineFilmstripRenderData;
}

function hasMissingTarget(
	targets: Set<number>,
	requested: Set<number>,
	current?: FilmstripStateEntry
): boolean {
	for (const index of targets) {
		if (!requested.has(index) && !current?.frameByIndex.has(index)) return true;
	}
	return false;
}

function buildFrameByIndex(frames: readonly FilmstripFrame[]): Map<number, FilmstripFrame> {
	const map = new Map<number, FilmstripFrame>();
	for (let i = 0; i < frames.length; i++) {
		const frame = frames[i]!;
		map.set(frame.index, frame);
	}
	return map;
}

/**
 * Media tile data layer for the timeline: waveforms, filmstrips and animated
 * image previews. Owns subscription state, demand scheduling and tile
 * computation; the panel keeps thin $effects that call sync*() so reactivity
 * wiring stays at the seam.
 */
export class TimelineMediaTiles {
	waveforms = $state.raw<Record<string, { data: WaveformData | null; failed: boolean }>>({});
	private waveformUnsubscribers = new Map<string, () => void>();
	private waveformRenderCache = new Map<string, WaveformCacheEntry>();
	private filmstripTileCache = new Map<string, FilmstripTileCacheEntry>();
	private lastWaveformItemRangeIndex: TimelineItemRangeIndex = buildTimelineItemRangeIndex([]);
	private lastWaveformMediaSignature: readonly TimelineItem[][] = [];
	private waveformItemRangeIndex = $derived.by(() => {
		if (this.input.isFrozen?.()) return this.lastWaveformItemRangeIndex;
		// Reuse the previous range index when no track carrying video/audio media changed.
		const lists: TimelineItem[][] = [];
		let mediaItems: TimelineItem[] | null = null;
		for (const list of timelineStore.itemsByTrackId.values()) {
			lists.push(list);
		}
		if (
			lists.length === this.lastWaveformMediaSignature.length &&
			lists.every((list, idx) => list === this.lastWaveformMediaSignature[idx])
		) {
			return this.lastWaveformItemRangeIndex;
		}
		mediaItems = [];
		for (let i = 0; i < lists.length; i++) {
			const list = lists[i]!;
			for (let j = 0; j < list.length; j++) {
				const item = list[j]!;
				if ((item.type === 'video' || item.type === 'audio') && item.mediaId) {
					mediaItems.push(item);
				}
			}
		}
		const next = buildTimelineItemRangeIndex(mediaItems);
		this.lastWaveformMediaSignature = lists;
		this.lastWaveformItemRangeIndex = next;
		return next;
	});
	private waveformDemandTimer: ReturnType<typeof setTimeout> | null = null;
	private previousWaveformScrollLeft = 0;
	/** What was already asked for, per media: a relinked file or a new setting asks again. */
	private requestedFilmstripTargets = new Map<
		string,
		{ media: MediaMetadata; allowExtraction: boolean; targets: Set<number>; retryAt: number }
	>();
	private rasterPxPerFrame = $state.raw(0);
	private rasterSettleTimer: ReturnType<typeof setTimeout> | null = null;

	filmstrips = $state.raw<Record<string, FilmstripStateEntry>>({});
	private filmstripUnsubscribers = new Map<string, () => void>();

	animatedImages = $state.raw<
		Record<string, { frames: AnimatedImageFrames | null; failed: boolean }>
	>({});
	private animatedImageUnsubscribers = new Map<string, () => void>();

	constructor(private readonly input: TimelineMediaTilesInput) {}

	private setWaveformEntry(
		mediaId: string,
		entry: { data: WaveformData | null; failed: boolean } | undefined
	): void {
		const next = { ...this.waveforms };
		if (entry) next[mediaId] = entry;
		else delete next[mediaId];
		this.waveforms = next;
	}

	private setFilmstripEntry(mediaId: string, entry: FilmstripStateEntry | undefined): void {
		const next = { ...this.filmstrips };
		if (entry) next[mediaId] = entry;
		else delete next[mediaId];
		this.filmstrips = next;
	}

	private setAnimatedImageEntry(
		mediaId: string,
		entry: { frames: AnimatedImageFrames | null; failed: boolean } | undefined
	): void {
		const next = { ...this.animatedImages };
		if (entry) next[mediaId] = entry;
		else delete next[mediaId];
		this.animatedImages = next;
	}

	syncWaveformDemand(): void | (() => void) {
		this.clearWaveformDemandTimer();
		if (!editorSettings.showWaveforms) {
			this.clearWaveformSubscriptions();
			return;
		}
		const viewport = this.input.viewport();
		const currentScrollLeft = viewport.scrollLeft;
		const mediaIds = planTimelineWaveformDemand({
			itemIndex: this.waveformItemRangeIndex,
			scrollLeft: currentScrollLeft,
			previousScrollLeft: this.previousWaveformScrollLeft,
			viewportWidth: viewport.width,
			headerWidth: this.input.headerWidth,
			pixelsPerFrame: this.input.pxPerFrame()
		});
		this.previousWaveformScrollLeft = currentScrollLeft;
		if (viewport.width <= this.input.headerWidth) return;
		this.waveformDemandTimer = setTimeout(() => {
			this.waveformDemandTimer = null;
			this.reconcileWaveformDemand(mediaIds);
		}, WAVEFORM_DEMAND_DELAY_MS);
		return () => this.clearWaveformDemandTimer();
	}

	pruneWaveformRenderCache(itemIds: { has(itemId: string): boolean }): void {
		for (const itemId of this.waveformRenderCache.keys()) {
			if (!itemIds.has(itemId)) this.waveformRenderCache.delete(itemId);
		}
		for (const itemId of this.filmstripTileCache.keys()) {
			if (!itemIds.has(itemId)) this.filmstripTileCache.delete(itemId);
		}
	}

	private reconcileWaveformDemand(mediaIds: readonly string[]): void {
		const neededMediaIds = new Set(mediaIds);
		let removedAny = false;
		const nextWaveforms = { ...this.waveforms };
		for (const [mediaId, unsubscribe] of this.waveformUnsubscribers) {
			if (neededMediaIds.has(mediaId)) continue;
			unsubscribe();
			this.waveformUnsubscribers.delete(mediaId);
			delete nextWaveforms[mediaId];
			removedAny = true;
		}

		let addedAny = false;
		for (const mediaId of mediaIds) {
			const { mediaId: baseId, audioStreamIndex } = parseWaveformKey(mediaId);
			const media = mediaPool.get(baseId);
			const hasAudio =
				media?.audioCodecSupported !== false &&
				(media?.tags.includes('audio') || Boolean(media?.audioCodec));
			if (!media || !hasAudio || this.waveformUnsubscribers.has(mediaId)) continue;
			nextWaveforms[mediaId] = { data: cachedWaveform(mediaId), failed: false };
			addedAny = true;
			const unsubscribe = subscribeWaveform(mediaId, (data) => {
				this.setWaveformEntry(mediaId, { data, failed: false });
			});
			this.waveformUnsubscribers.set(mediaId, unsubscribe);
			void getWaveform(media, audioStreamIndex)
				.then((data) => {
					if (this.waveformUnsubscribers.get(mediaId) !== unsubscribe) return;
					if (this.waveforms[mediaId]?.data === data && !this.waveforms[mediaId]?.failed) return;
					this.setWaveformEntry(mediaId, { data, failed: false });
				})
				.catch(() => {
					if (this.waveformUnsubscribers.get(mediaId) !== unsubscribe) return;
					this.setWaveformEntry(mediaId, { data: null, failed: true });
				});
		}
		if (removedAny || addedAny) this.waveforms = nextWaveforms;
	}

	/**
	 * Track a coarse rasterization density during continuous zoom gestures so
	 * existing waveform/filmstrip canvases stretch smoothly via CSS instead of
	 * reallocating and redrawing on every 15% wheel tick, then snap crisp when
	 * zoom settles.
	 */
	syncRasterZoom(): void {
		const current = this.input.pxPerFrame();
		if (!(current > 0)) return;
		if (this.rasterPxPerFrame <= 0) {
			this.rasterPxPerFrame = current;
			return;
		}
		const ratio = current / this.rasterPxPerFrame;
		if (ratio < ZOOM_RASTER_MIN_RATIO || ratio > ZOOM_RASTER_MAX_RATIO) {
			this.rasterPxPerFrame = current;
		}
		if (this.rasterSettleTimer !== null) clearTimeout(this.rasterSettleTimer);
		if (this.rasterPxPerFrame !== current) {
			this.rasterSettleTimer = setTimeout(() => {
				this.rasterSettleTimer = null;
				const latest = this.input.pxPerFrame();
				if (latest > 0 && this.rasterPxPerFrame !== latest) {
					this.rasterPxPerFrame = latest;
				}
			}, ZOOM_RASTER_SETTLE_MS);
		}
	}

	private activeRasterPxPerFrame(): number {
		const current = this.input.pxPerFrame();
		if (this.rasterPxPerFrame <= 0) return current;
		const ratio = current / this.rasterPxPerFrame;
		if (ratio < ZOOM_RASTER_MIN_RATIO || ratio > ZOOM_RASTER_MAX_RATIO) return current;
		return this.rasterPxPerFrame;
	}

	timelineWaveform(item: TimelineItem): TimelineWaveformRenderData | null {
		if (!item.mediaId) return null;
		const key = waveformKey(item.mediaId, item.audioStreamIndex);
		const entry = this.waveforms[key];
		const data = entry?.data ?? cachedWaveform(key);
		if (!data) return null;
		const fps = this.input.fps();
		const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
		const sourceStart = item.sourceStart ?? 0;
		const sourceEnd =
			item.sourceEnd ?? sourceStart + (item.durationInFrames / fps) * (item.speed ?? 1) * sourceFps;
		const variableSpeed = hasVariableSpeed(item);
		const viewport = this.input.viewport();
		const currentPxPerFrame = this.input.pxPerFrame();
		const rasterPxPerFrame = this.activeRasterPxPerFrame();
		const displayScale = rasterPxPerFrame > 0 ? currentPxPerFrame / rasterPxPerFrame : 1;
		// Project viewport into raster-scale coordinates so full-clip and quantized windows stay stable.
		const scaledScrollLeft = viewport.scrollLeft / displayScale;
		const scaledViewportWidth =
			this.input.headerWidth + Math.max(0, viewport.width - this.input.headerWidth) / displayScale;
		const window = planTimelineWaveformRenderWindow({
			clipFromFrame: item.from,
			clipDurationFrames: item.durationInFrames,
			sourceStartFrame: sourceStart,
			sourceEndFrame: sourceEnd,
			pixelsPerFrame: rasterPxPerFrame,
			scrollLeft: scaledScrollLeft,
			viewportWidth: scaledViewportWidth,
			headerWidth: this.input.headerWidth,
			reversed: item.isReversed === true
		});
		if (!window) return null;
		// Use 2px bars for wider clips to halve peak queries and canvas path vertices while staying crisp.
		const sampleColumns =
			window.widthPx > 128
				? Math.max(64, Math.ceil(window.widthPx / 2))
				: Math.max(1, Math.floor(window.widthPx));
		const renderKey = variableSpeed
			? [
					window.leftPx,
					window.widthPx,
					sampleColumns,
					window.startSourceFrame,
					window.endSourceFrame,
					sourceFps,
					window.reverseColumns,
					...(item.speedRamp ?? []).flatMap((point) => [
						point.sourceFrame,
						point.speed,
						point.easing
					])
				].join(':')
			: `${window.leftPx}:${window.widthPx}:${sampleColumns}:${window.startSourceFrame}:${window.endSourceFrame}:${sourceFps}:${window.reverseColumns ? 1 : 0}`;
		const cached = this.waveformRenderCache.get(item.id);
		if (
			cached?.peaks === data.peaks &&
			cached.loadedSamples === data.loadedSamples &&
			cached.isComplete === data.isComplete &&
			cached.key === renderKey
		) {
			if (cached.value.displayScale === displayScale) return cached.value;
			const scaledValue: TimelineWaveformRenderData = {
				...cached.value,
				displayScale
			};
			cached.value = scaledValue;
			return scaledValue;
		}
		const columns = variableSpeed
			? peaksForMappedWindow(
					data,
					mappedTimelineWaveformSourceBoundaries({
						window,
						clipDurationFrames: item.durationInFrames,
						sourceFrameAtTimelineOffset: (timelineOffset) =>
							timelineOffsetToSourceFrame(item, timelineOffset, fps) + (item.isReversed ? 1 : 0)
					}),
					sourceFps
				)
			: peaksForWindow(
					data,
					window.startSourceFrame,
					window.endSourceFrame,
					sourceFps,
					sampleColumns
				);
		const value: TimelineWaveformRenderData = {
			columns,
			reverseColumns: variableSpeed ? false : window.reverseColumns,
			leftPx: window.leftPx,
			widthPx: window.widthPx,
			clipWidthPx: window.clipWidthPx,
			displayScale
		};
		this.waveformRenderCache.set(item.id, {
			peaks: data.peaks,
			loadedSamples: data.loadedSamples,
			isComplete: data.isComplete,
			key: renderKey,
			value
		});
		return value;
	}

	syncFilmstrips(): void {
		if (!editorSettings.showFilmstrips) {
			if (this.filmstripUnsubscribers.size > 0 || Object.keys(this.filmstrips).length > 0) {
				for (const [mediaId, unsubscribe] of this.filmstripUnsubscribers) {
					unsubscribe();
					filmstripCache.abort(mediaId);
				}
				this.filmstripUnsubscribers.clear();
				this.requestedFilmstripTargets.clear();
				this.filmstrips = {};
			}
			return;
		}
		if (this.input.viewport().width <= 0) return;
		const collected = this.collectVisibleFilmstripTargets();
		this.pruneStaleFilmstripSubscriptions(collected.visibleMedia);
		this.ensureFilmstripSubscriptions(collected.visibleMedia, collected.visibleTargets);
	}

	private collectVisibleFilmstripTargets() {
		const visibleTargets = new Map<string, Set<number>>();
		const visibleMedia = new Map<string, NonNullable<ReturnType<typeof mediaPool.get>>>();
		const viewport = this.input.viewport();
		const viewportStart = viewport.scrollLeft + this.input.headerWidth;
		const viewportEnd = viewport.scrollLeft + viewport.width;
		const fps = this.input.fps();
		for (const itemId of this.input.visibleItemIds()) {
			const item = timelineStore.itemById.get(itemId);
			if (!item || item.type !== 'video' || !item.mediaId) continue;
			const mediaId = item.mediaId;
			const media = mediaPool.get(mediaId);
			if (!media?.tags.includes('video')) continue;
			const clipLeft = this.input.headerWidth + this.input.frameToPx(item.from);
			const clipWidth = this.input.frameToPx(item.durationInFrames);
			const visibleStartPx = Math.max(0, viewportStart - clipLeft - FILMSTRIP_OVERSCAN_PX);
			const visibleEndPx = Math.min(clipWidth, viewportEnd - clipLeft + FILMSTRIP_OVERSCAN_PX);
			if (visibleEndPx <= visibleStartPx) continue;
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : Math.max(1, fps);
			const sourceStartSeconds = (item.sourceStart ?? 0) / sourceFps;
			const clipSpanSeconds =
				item.sourceEnd !== undefined
					? Math.max(0, item.sourceEnd - (item.sourceStart ?? 0)) / sourceFps
					: (item.durationInFrames / fps) * (item.speed ?? 1);
			const sourceSecondAtTimelineRatio = hasVariableSpeed(item)
				? (ratio: number) =>
						timelineOffsetToSourceFrame(item, ratio * item.durationInFrames, fps) / sourceFps
				: undefined;
			const targets = visibleFilmstripTargetIndices({
				sourceStartSeconds,
				clipSpanSeconds,
				clipWidthPx: clipWidth,
				visibleStartPx,
				visibleEndPx,
				tileWidthPx: FILMSTRIP_TILE_WIDTH_PX,
				totalSourceFrames: Math.max(1, Math.ceil(media.duration)),
				reversed: item.isReversed,
				sourceSecondAtTimelineRatio
			});
			if (targets.length === 0) continue;
			visibleMedia.set(mediaId, media);
			let merged = visibleTargets.get(mediaId);
			if (!merged) {
				merged = new Set<number>();
				visibleTargets.set(mediaId, merged);
			}
			for (let i = 0; i < targets.length; i++) merged.add(targets[i]!);
		}
		return { visibleTargets, visibleMedia };
	}

	private pruneStaleFilmstripSubscriptions(
		visibleMedia: Map<string, NonNullable<ReturnType<typeof mediaPool.get>>>
	): void {
		let changed = false;
		const next = { ...this.filmstrips };
		for (const [mediaId, unsubscribe] of this.filmstripUnsubscribers) {
			if (visibleMedia.has(mediaId)) continue;
			unsubscribe();
			this.filmstripUnsubscribers.delete(mediaId);
			this.requestedFilmstripTargets.delete(mediaId);
			filmstripCache.abort(mediaId);
			delete next[mediaId];
			changed = true;
		}
		if (changed) this.filmstrips = next;
	}

	private ensureFilmstripSubscriptions(
		visibleMedia: Map<string, NonNullable<ReturnType<typeof mediaPool.get>>>,
		visibleTargets: Map<string, Set<number>>
	): void {
		const allowExtraction = editorSettings.extractFilmstrips;
		for (const [mediaId, media] of visibleMedia) {
			this.ensureFilmstripSubscription(mediaId);
			this.requestFilmstripTargets(mediaId, media, visibleTargets.get(mediaId), allowExtraction);
		}
	}

	private ensureFilmstripSubscription(mediaId: string): void {
		if (!this.filmstripUnsubscribers.has(mediaId)) {
			this.setFilmstripEntry(mediaId, { frames: [], frameByIndex: new Map(), failed: false });
			this.filmstripUnsubscribers.set(
				mediaId,
				filmstripCache.subscribe(mediaId, (filmstrip) => {
					const prev = this.filmstrips[mediaId];
					if (prev && prev.frames === filmstrip.frames && !prev.failed) return;
					this.setFilmstripEntry(mediaId, {
						frames: filmstrip.frames,
						frameByIndex: buildFrameByIndex(filmstrip.frames),
						failed: false
					});
				})
			);
		}
	}

	private requestFilmstripTargets(
		mediaId: string,
		media: NonNullable<ReturnType<typeof mediaPool.get>>,
		targetSet: Set<number> | undefined,
		allowExtraction: boolean
	): void {
		// Skip redundant getFilmstrip calls on scroll/zoom when every visible target
		// index has already been loaded or requested for this media item.
		const current = this.filmstrips[mediaId];
		const previous = this.requestedFilmstripTargets.get(mediaId);
		const requested =
			previous?.media === media &&
			previous.allowExtraction === allowExtraction &&
			performance.now() < previous.retryAt
				? previous.targets
				: undefined;
		if (requested && targetSet && !hasMissingTarget(targetSet, requested, current)) return;

		let nextRequested = requested;
		if (!nextRequested) {
			nextRequested = new Set<number>();
			this.requestedFilmstripTargets.set(mediaId, {
				media,
				allowExtraction,
				targets: nextRequested,
				retryAt: Number.POSITIVE_INFINITY
			});
		}
		if (targetSet) {
			for (const index of targetSet) nextRequested.add(index);
		}

		filmstripCache
			.getFilmstrip(media, {
				targetFrameIndices: targetSet ? [...targetSet] : [],
				allowExtraction
			})
			.catch((error: Error) => {
				if (error instanceof DOMException && error.name === 'AbortError') return;
				const failed = this.requestedFilmstripTargets.get(mediaId);
				if (!failed || failed.targets !== nextRequested) return;
				failed.retryAt = performance.now() + FILMSTRIP_RETRY_MS;
				const existing = this.filmstrips[mediaId];
				this.setFilmstripEntry(mediaId, {
					frames: existing?.frames ?? [],
					frameByIndex: existing?.frameByIndex ?? new Map(),
					failed: true
				});
			});
	}

	/** Shared viewport span math for per-item tile computation. */
	private itemViewportSpan(item: Pick<TimelineItem, 'from' | 'durationInFrames'>) {
		const clipWidth = this.input.frameToPx(item.durationInFrames);
		const clipLeft = this.input.headerWidth + this.input.frameToPx(item.from);
		const viewport = this.input.viewport();
		const viewportStart = viewport.scrollLeft + this.input.headerWidth;
		const viewportEnd = viewport.scrollLeft + viewport.width;
		return { clipLeft, clipWidth, viewportStart, viewportEnd };
	}

	filmstripTilesFor(item: TimelineItem): TimelineFilmstripRenderData | null {
		if (!item.mediaId) return null;
		const entry = this.filmstrips[item.mediaId];
		if (!entry || entry.failed || entry.frames.length === 0) return null;
		const fps = this.input.fps();
		const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : Math.max(1, fps);
		const startSeconds = (item.sourceStart ?? 0) / sourceFps;
		const spanSeconds =
			item.sourceEnd !== undefined
				? Math.max(0, item.sourceEnd - (item.sourceStart ?? 0)) / sourceFps
				: (item.durationInFrames / fps) * (item.speed ?? 1);
		if (!(spanSeconds > 0)) return null;
		const currentPxPerFrame = this.input.pxPerFrame();
		const rasterPxPerFrame = this.activeRasterPxPerFrame();
		const displayScale = rasterPxPerFrame > 0 ? currentPxPerFrame / rasterPxPerFrame : 1;
		const rasterClipWidth = item.durationInFrames * rasterPxPerFrame;
		const currentClipWidth = item.durationInFrames * currentPxPerFrame;
		const viewport = this.input.viewport();
		const currentClipLeft = this.input.headerWidth + item.from * currentPxPerFrame;
		const viewportStart = viewport.scrollLeft + this.input.headerWidth;
		const viewportEnd = viewport.scrollLeft + viewport.width;
		if (
			currentClipLeft + currentClipWidth <= viewportStart - FILMSTRIP_OVERSCAN_PX ||
			currentClipLeft >= viewportEnd + FILMSTRIP_OVERSCAN_PX
		) {
			return null;
		}
		let visibleStartPx: number;
		let visibleEndPx: number;
		if (rasterClipWidth <= FILMSTRIP_FULL_CLIP_MAX_PX) {
			visibleStartPx = 0;
			visibleEndPx = rasterClipWidth;
		} else {
			const rawStart = (viewportStart - currentClipLeft - FILMSTRIP_OVERSCAN_PX) / displayScale;
			const rawEnd = (viewportEnd - currentClipLeft + FILMSTRIP_OVERSCAN_PX) / displayScale;
			visibleStartPx = Math.max(
				0,
				Math.floor(rawStart / FILMSTRIP_WINDOW_QUANTUM_PX) * FILMSTRIP_WINDOW_QUANTUM_PX
			);
			visibleEndPx = Math.min(
				rasterClipWidth,
				Math.ceil(rawEnd / FILMSTRIP_WINDOW_QUANTUM_PX) * FILMSTRIP_WINDOW_QUANTUM_PX
			);
		}
		if (visibleEndPx <= visibleStartPx) return null;
		const firstSlot = Math.floor(visibleStartPx / FILMSTRIP_TILE_WIDTH_PX);
		const lastSlot = Math.ceil(visibleEndPx / FILMSTRIP_TILE_WIDTH_PX);
		const variableSpeed = hasVariableSpeed(item);
		const roundedWidth = Math.round(rasterClipWidth * 100) / 100;
		const cacheKey = variableSpeed
			? `${item.mediaId}:${startSeconds}:${spanSeconds}:${roundedWidth}:${item.isReversed ? 1 : 0}:${firstSlot}:${lastSlot}:${(item.speedRamp ?? []).map((p) => `${p.sourceFrame},${p.speed},${p.easing}`).join(';')}`
			: `${item.mediaId}:${startSeconds}:${spanSeconds}:${roundedWidth}:${item.isReversed ? 1 : 0}:${firstSlot}:${lastSlot}`;
		const cached = this.filmstripTileCache.get(item.id);
		if (cached && cached.frames === entry.frames && cached.key === cacheKey) {
			if (cached.value.displayScale === displayScale) return cached.value;
			const scaledValue: TimelineFilmstripRenderData = {
				...cached.value,
				displayScale
			};
			cached.value = scaledValue;
			return scaledValue;
		}
		const tiles = computeFilmstripTiles(
			entry.frames,
			startSeconds,
			spanSeconds,
			rasterClipWidth,
			item.isReversed,
			{
				tileWidthPx: FILMSTRIP_TILE_WIDTH_PX,
				visibleStartPx,
				visibleEndPx,
				sourceSecondAtTimelineRatio: variableSpeed
					? (ratio: number) =>
							timelineOffsetToSourceFrame(item, ratio * item.durationInFrames, fps) / sourceFps
					: undefined
			}
		);
		const value: TimelineFilmstripRenderData = {
			tiles,
			frames: entry.frames,
			frameByIndex: entry.frameByIndex,
			clipWidthPx: rasterClipWidth,
			displayScale
		};
		this.filmstripTileCache.set(item.id, { frames: entry.frames, key: cacheKey, value });
		return value;
	}

	filmstripBitmapFor(mediaId: string | undefined, index: number): ImageBitmap | undefined {
		if (!mediaId) return undefined;
		return this.filmstrips[mediaId]?.frameByIndex.get(index)?.bitmap;
	}

	syncAnimatedImages(): void {
		if (!editorSettings.showFilmstrips || !editorSettings.extractFilmstrips) {
			if (this.animatedImageUnsubscribers.size > 0 || Object.keys(this.animatedImages).length > 0) {
				for (const [, unsubscribe] of this.animatedImageUnsubscribers) {
					unsubscribe();
				}
				this.animatedImageUnsubscribers.clear();
				this.animatedImages = {};
			}
			return;
		}
		const visibleAnimatedMedia = this.visibleAnimatedMedia();
		this.subscribeAnimatedImages(visibleAnimatedMedia);
	}

	private visibleAnimatedMedia() {
		const visibleAnimatedMedia = new Map<string, NonNullable<ReturnType<typeof mediaPool.get>>>();
		for (const itemId of this.input.visibleItemIds()) {
			const item = timelineStore.itemById.get(itemId);
			if (!item || item.type !== 'image' || !item.mediaId) continue;
			const media = mediaPool.get(item.mediaId);
			if (!isAnimatedImageMedia(media)) continue;
			// SAFETY: isAnimatedImageMedia just proved the entry exists.
			visibleAnimatedMedia.set(item.mediaId, media!);
		}
		return visibleAnimatedMedia;
	}

	private subscribeAnimatedImages(
		visibleAnimatedMedia: Map<string, NonNullable<ReturnType<typeof mediaPool.get>>>
	) {
		let removedAny = false;
		const nextImages = { ...this.animatedImages };
		for (const [mediaId, unsubscribe] of this.animatedImageUnsubscribers) {
			if (visibleAnimatedMedia.has(mediaId)) continue;
			unsubscribe();
			this.animatedImageUnsubscribers.delete(mediaId);
			delete nextImages[mediaId];
			removedAny = true;
		}
		let addedAny = false;
		for (const [mediaId, media] of visibleAnimatedMedia) {
			if (!this.animatedImageUnsubscribers.has(mediaId)) {
				nextImages[mediaId] = { frames: null, failed: false };
				addedAny = true;
				this.animatedImageUnsubscribers.set(
					mediaId,
					animatedImageCache.subscribe(mediaId, (frames) => {
						this.setAnimatedImageEntry(mediaId, { frames, failed: false });
					})
				);
			}
			const subscription = this.animatedImageUnsubscribers.get(mediaId);
			void animatedImageCache.getAnimatedImage(media).catch(() => {
				if (this.animatedImageUnsubscribers.get(mediaId) !== subscription) return;
				this.setAnimatedImageEntry(mediaId, { frames: null, failed: true });
			});
		}
		if (removedAny || addedAny) this.animatedImages = nextImages;
	}

	animatedImageTilesFor(item: {
		from: number;
		sourceStart?: number;
		sourceFps?: number;
		mediaId?: string;
		speed?: number;
		isReversed?: boolean;
		durationInFrames: number;
	}): TimelineAnimatedImageRenderData | null {
		if (!item.mediaId) return null;
		const entry = this.animatedImages[item.mediaId];
		const framesData = entry?.frames;
		if (entry?.failed || !framesData?.isComplete) return null;
		const { clipLeft, clipWidth, viewportStart, viewportEnd } = this.itemViewportSpan(item);
		if (!(clipWidth > 0)) return null;
		const visibleStartPx = Math.max(0, viewportStart - clipLeft - FILMSTRIP_OVERSCAN_PX);
		const visibleEndPx = Math.min(clipWidth, viewportEnd - clipLeft + FILMSTRIP_OVERSCAN_PX);
		const tiles = computeAnimatedImageTiles({
			cumulativeDelaysMs: framesData.cumulativeDelaysMs,
			totalDurationMs: framesData.totalDurationMs,
			clipSpanSeconds: item.durationInFrames / this.input.fps(),
			sourceOffsetMs:
				((item.sourceStart ?? 0) /
					(item.sourceFps && item.sourceFps > 0 ? item.sourceFps : this.input.fps())) *
				1000,
			speed: item.speed ?? 1,
			reversed: item.isReversed === true,
			clipWidthPx: clipWidth,
			tileWidthPx: FILMSTRIP_TILE_WIDTH_PX,
			visibleStartPx,
			visibleEndPx
		});
		return { tiles, frames: framesData };
	}

	animatedImageBitmapFor(mediaId: string | undefined, index: number): ImageBitmap | undefined {
		if (!mediaId) return undefined;
		return this.animatedImages[mediaId]?.frames?.frames[index];
	}

	dispose(): void {
		for (const unsubscribe of this.filmstripUnsubscribers.values()) unsubscribe();
		this.filmstripUnsubscribers.clear();
		this.requestedFilmstripTargets.clear();
		this.filmstripTileCache.clear();
		if (this.rasterSettleTimer !== null) {
			clearTimeout(this.rasterSettleTimer);
			this.rasterSettleTimer = null;
		}
		this.clearWaveformDemandTimer();
		this.clearWaveformSubscriptions();
		for (const unsubscribe of this.animatedImageUnsubscribers.values()) unsubscribe();
		this.animatedImageUnsubscribers.clear();
	}

	private clearWaveformDemandTimer(): void {
		if (this.waveformDemandTimer === null) return;
		clearTimeout(this.waveformDemandTimer);
		this.waveformDemandTimer = null;
	}

	private clearWaveformSubscriptions(): void {
		for (const unsubscribe of this.waveformUnsubscribers.values()) unsubscribe();
		this.waveformUnsubscribers.clear();
		this.waveformRenderCache.clear();
		if (Object.keys(this.waveforms).length > 0) this.waveforms = {};
	}
}
