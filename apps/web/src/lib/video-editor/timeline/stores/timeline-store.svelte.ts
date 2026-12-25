import { effectiveMediaTracks } from '../utils/track-groups';
import { sliceClipFades } from '../../media/clip-fades';
/**
 * Timeline domain store — items, tracks, markers, playback settings, zoom.
 *
 * Consolidates FreeCut's separate Zustand stores (items-store,
 * markers-store, timeline-settings-store, zoom-store) into one Svelte 5
 * runes module. State mutates only through the private `_` methods called
 * by the command-wrapped actions in ./actions/; components read through
 * the exported singleton.
 *
 * Items, tracks and markers are `$state.raw`: every mutator publishes new
 * arrays and replaces only the items it changes. Unchanged items keep their
 * identity, so keyed blocks and derived values reading one item stop there.
 * Never mutate an item read from this store in place.
 *
 * Ported from FreeCut (MIT), trimmed to v1 (no compositions, transitions,
 * or keyframes).
 */

import type {
	TimelineItem,
	TimelineMarker,
	TimelineTrack,
	PointerTrack
} from '#lib/video-editor/project/types.ts';
import type { AudioEqSettings } from '#lib/video-editor/audio/types.ts';
import { clampTimelineZoom } from '#lib/video-editor/timeline/zoom.ts';
import { calculateTrimSourceUpdate } from '../utils/trim-utils';
import { calculateSplitSourceBoundaries } from '../utils/source-calculations';
import { hasVariableSpeed, variableSpeedSplitBoundaries } from '../source-time-map';
import { trimFocus } from '../../demo/focus-timeline.ts';
import { trimHideAreas } from '../../motion/hide-render';
import { trimStabilization } from '../../motion/stabilize-math';
import { getItemSourceSpanSeconds } from '../utils/media-item-frames';
import { remapScreen } from '../../demo/demo-layout.ts';
import { synchronizeTranscriptCaptionsAfterSplit } from '../../transcript/split-transcript-captions';
import { playhead } from '../../preview/playhead.svelte';
import { sameItems } from '../../preview/stable-list';
import { untrack } from 'svelte';

export interface TimelineSettings {
	fps: number;
	snapEnabled: boolean;
	linkedSelectionEnabled: boolean;
	rippleTrimEnabled: boolean;
	scrollPosition: number;
	maxUndoHistory: number;
}

interface ItemsIndex {
	items: TimelineItem[];
	itemsByTrackId: Map<string, TimelineItem[]>;
	itemById: Map<string, TimelineItem>;
	maxItemEndFrame: number;
}

/**
 * Build the lookups. Track lists whose items are unchanged keep the previous
 * array, so per-track derived values (range indexes, render plans) only
 * rebuild for the tracks an edit touched.
 */
function buildIndex(items: TimelineItem[], previous?: ItemsIndex): ItemsIndex {
	const itemsByTrackId = new Map<string, TimelineItem[]>();
	const itemById = new Map<string, TimelineItem>();
	let maxItemEndFrame = 0;
	for (const item of items) {
		const list = itemsByTrackId.get(item.trackId);
		if (list) list.push(item);
		else itemsByTrackId.set(item.trackId, [item]);
		itemById.set(item.id, item);
		maxItemEndFrame = Math.max(maxItemEndFrame, item.from + item.durationInFrames);
	}
	if (previous) {
		for (const [trackId, list] of itemsByTrackId) {
			const before = previous.itemsByTrackId.get(trackId);
			if (before) itemsByTrackId.set(trackId, sameItems(before, list));
		}
	}
	return { items, itemsByTrackId, itemById, maxItemEndFrame };
}

/** Stretch sequence grade items over the full sequence; returns the input when nothing changes. */
function synchronizeSequenceColorGradeRanges(items: TimelineItem[]): TimelineItem[] {
	let hasGrade = false;
	let durationInFrames = 1;
	for (const item of items) {
		if (item.sequenceColorGrade === true) hasGrade = true;
		else durationInFrames = Math.max(durationInFrames, item.from + item.durationInFrames);
	}
	if (!hasGrade) return items;
	let changed = false;
	const next = items.map((item) => {
		if (
			item.sequenceColorGrade !== true ||
			(item.from === 0 && item.durationInFrames === durationInFrames)
		)
			return item;
		changed = true;
		return { ...item, from: 0, durationInFrames };
	});
	return changed ? next : items;
}

/** Return the item with `patch` applied, resetting fade offsets that a new fade length invalidates. */
function patchItem(item: TimelineItem, patch: Partial<TimelineItem>): TimelineItem {
	const next: TimelineItem = { ...item };
	for (const kind of ['video', 'audio'] as const) {
		const offsetKey = kind === 'video' ? 'videoFadeOffsets' : 'audioFadeOffsets';
		const inKey = kind === 'video' ? 'fadeIn' : 'audioFadeIn';
		const outKey = kind === 'video' ? 'fadeOut' : 'audioFadeOut';
		const offsets = item[offsetKey];
		if (!(offsetKey in patch) && offsets) {
			next[offsetKey] = {
				in: inKey in patch ? 0 : offsets.in,
				out: outKey in patch ? 0 : offsets.out
			};
		}
	}
	return Object.assign(next, patch);
}

/** Replace items by id in one pass, keeping untouched items and the array order. */
function replaceItems(
	current: TimelineItem[],
	replacements: ReadonlyMap<string, TimelineItem>
): TimelineItem[] {
	if (replacements.size === 0) return current;
	return current.map((item) => replacements.get(item.id) ?? item);
}

interface TimelineState {
	inPoint: number | null;
	outPoint: number | null;
	selectedMarkerId: string | null;
	settings: TimelineSettings;
	zoomLevel: number;
	seekLocked: boolean;
	isDirty: boolean;
	masterVolumeDb: number;
	masterMuted: boolean;
	busAudioEq?: AudioEqSettings;
}

let index = $state.raw(buildIndex([]));
let tracks = $state.raw<TimelineTrack[]>([]);
let pointerTracks = $state.raw<PointerTrack[]>([]);
let markers = $state.raw<TimelineMarker[]>([]);

const state = $state<TimelineState>({
	inPoint: null,
	outPoint: null,
	selectedMarkerId: null,
	settings: {
		fps: 30,
		snapEnabled: true,
		linkedSelectionEnabled: true,
		rippleTrimEnabled: false,
		scrollPosition: 0,
		maxUndoHistory: 100
	},
	zoomLevel: 1,
	seekLocked: false,
	isDirty: false,
	masterVolumeDb: 0,
	masterMuted: false,
	busAudioEq: undefined
});

/** Publish the items and their lookups together, including during gestures. */
function publishIndex(next: ItemsIndex): void {
	index = next;
	state.isDirty = true;
}

function publishItems(next: TimelineItem[]): void {
	const items = synchronizeSequenceColorGradeRanges(
		next.map((item) => {
			const hasFocus = item.demo?.role === 'screen' && Boolean(item.demo.focus?.length);
			const hasMotion = Boolean(item.hideAreas?.length || item.stabilization?.track);
			if (!hasFocus && !hasMotion) return item;
			const old = index.itemById.get(item.id);
			const unchangedSpan =
				old === item ||
				(old &&
					old.sourceStart === item.sourceStart &&
					old.sourceEnd === item.sourceEnd &&
					old.durationInFrames === item.durationInFrames);
			if (unchangedSpan) return item;
			let updated = hasFocus ? trimFocus(item, state.settings.fps) : item;
			if (hasMotion) {
				const span = getItemSourceSpanSeconds(updated, state.settings.fps);
				if (span) {
					updated = {
						...updated,
						...(updated.hideAreas?.length
							? { hideAreas: trimHideAreas(updated.hideAreas, span.start, span.end) }
							: undefined),
						...(updated.stabilization?.track
							? {
									stabilization: trimStabilization(updated.stabilization, span.start, span.end)
								}
							: undefined)
					};
				}
			}
			return updated;
		})
	);
	const previous = untrack(() => index);
	publishIndex(buildIndex(items, previous));
}

/**
 * Publish gesture drafts without rebuilding the whole index: only touched
 * tracks get new lists, and the duration only grows until the commit.
 */
function publishPreviewItems(replacements: ReadonlyMap<string, TimelineItem>): void {
	if (replacements.size === 0) return;
	const items = replaceItems(index.items, replacements);
	const itemById = new Map(index.itemById);
	const itemsByTrackId = new Map(index.itemsByTrackId);
	let maxItemEndFrame = index.maxItemEndFrame;
	for (const [id, next] of replacements) {
		const previous = itemById.get(id);
		itemById.set(id, next);
		maxItemEndFrame = Math.max(maxItemEndFrame, next.from + next.durationInFrames);
		if (previous && previous.trackId !== next.trackId) {
			const source = (itemsByTrackId.get(previous.trackId) ?? []).filter((item) => item.id !== id);
			if (source.length === 0) itemsByTrackId.delete(previous.trackId);
			else itemsByTrackId.set(previous.trackId, source);
			itemsByTrackId.set(next.trackId, [...(itemsByTrackId.get(next.trackId) ?? []), next]);
			continue;
		}
		const list = itemsByTrackId.get(next.trackId);
		if (list) {
			itemsByTrackId.set(
				next.trackId,
				list.map((item) => (item.id === id ? next : item))
			);
		}
	}
	publishIndex({ items, itemById, itemsByTrackId, maxItemEndFrame });
}

function movedItems(
	updates: Array<{ id: string; from: number; trackId?: string }>
): Map<string, TimelineItem> {
	const replacements = new Map<string, TimelineItem>();
	for (const update of updates) {
		const item = replacements.get(update.id) ?? index.itemById.get(update.id);
		if (!item) continue;
		replacements.set(update.id, {
			...item,
			from: update.from,
			trackId: update.trackId || item.trackId
		});
	}
	return replacements;
}

function patchedItems(
	updates: Array<{ id: string; patch: Partial<TimelineItem> }>,
	patch: (item: TimelineItem, patch: Partial<TimelineItem>) => TimelineItem = patchItem
): Map<string, TimelineItem> {
	const replacements = new Map<string, TimelineItem>();
	for (const update of updates) {
		const item = replacements.get(update.id) ?? index.itemById.get(update.id);
		if (item) replacements.set(update.id, patch(item, update.patch));
	}
	return replacements;
}

export const timelineStore = {
	get pointerTracks() {
		return pointerTracks;
	},
	_setPointerTracks(next: PointerTrack[]) {
		pointerTracks = next;
		state.isDirty = true;
	},
	get items(): TimelineItem[] {
		return index.items;
	},
	get tracks(): TimelineTrack[] {
		return tracks;
	},
	get inPoint(): number | null {
		return state.inPoint;
	},
	get outPoint(): number | null {
		return state.outPoint;
	},
	get markers(): TimelineMarker[] {
		return markers;
	},
	get selectedMarkerId(): string | null {
		return state.selectedMarkerId;
	},
	get fps(): number {
		return state.settings.fps;
	},
	get snapEnabled(): boolean {
		return state.settings.snapEnabled;
	},
	get linkedSelectionEnabled(): boolean {
		return state.settings.linkedSelectionEnabled;
	},
	get rippleTrimEnabled(): boolean {
		return state.settings.rippleTrimEnabled;
	},
	/**
	 * The parked playhead for everything except the playhead line, timecode
	 * and preview, which read `playhead.frame`. The value is always exact;
	 * reactive readers update at most every 250 ms while playing.
	 */
	get currentFrame(): number {
		return playhead.parkedFrame;
	},
	get scrollPosition(): number {
		return state.settings.scrollPosition;
	},
	get maxUndoHistory(): number {
		return state.settings.maxUndoHistory;
	},
	get zoomLevel(): number {
		return state.zoomLevel;
	},
	get seekLocked(): boolean {
		return state.seekLocked;
	},
	get isDirty(): boolean {
		return state.isDirty;
	},
	get masterVolumeDb(): number {
		return state.masterVolumeDb;
	},
	get masterMuted(): boolean {
		return state.masterMuted;
	},
	get busAudioEq(): AudioEqSettings | undefined {
		return state.busAudioEq;
	},
	get itemsByTrackId(): Map<string, TimelineItem[]> {
		return index.itemsByTrackId;
	},
	get itemById(): Map<string, TimelineItem> {
		return index.itemById;
	},
	get maxItemEndFrame(): number {
		return index.maxItemEndFrame;
	},

	/* ─────────────── Bulk setters (snapshot restore / project load) ─────────────── */

	setAll(next: {
		items?: TimelineItem[];
		tracks?: TimelineTrack[];
		inPoint?: number | null;
		outPoint?: number | null;
		currentFrame?: number;
		fps?: number;
		markers?: TimelineMarker[];
		zoomLevel?: number;
		scrollPosition?: number;
		pointerTracks?: PointerTrack[];
		masterVolumeDb?: number;
		masterMuted?: boolean;
		busAudioEq?: AudioEqSettings;
	}): void {
		if ('pointerTracks' in next) pointerTracks = next.pointerTracks ?? [];
		if (next.tracks) tracks = next.tracks;
		if (next.inPoint !== undefined) state.inPoint = next.inPoint;
		if (next.outPoint !== undefined) state.outPoint = next.outPoint;
		if (next.currentFrame !== undefined && Number.isFinite(next.currentFrame)) {
			playhead.set(next.currentFrame);
		}
		if (next.fps !== undefined && Number.isFinite(next.fps) && next.fps > 0) {
			state.settings.fps = next.fps;
		}
		if (next.markers) {
			markers = next.markers;
			if (!markers.some((marker) => marker.id === state.selectedMarkerId)) {
				state.selectedMarkerId = null;
			}
		}
		if (next.zoomLevel !== undefined && Number.isFinite(next.zoomLevel)) {
			state.zoomLevel = clampTimelineZoom(next.zoomLevel);
		}
		if (next.scrollPosition !== undefined && Number.isFinite(next.scrollPosition)) {
			state.settings.scrollPosition = next.scrollPosition;
		}
		if (next.masterVolumeDb !== undefined) {
			state.masterVolumeDb = Math.min(
				12,
				Math.max(-60, Number.isFinite(next.masterVolumeDb) ? next.masterVolumeDb : 0)
			);
		}
		if (next.masterMuted !== undefined) state.masterMuted = Boolean(next.masterMuted);
		if ('busAudioEq' in next)
			state.busAudioEq = next.busAudioEq ? { ...next.busAudioEq } : undefined;
		publishItems(next.items ?? index.items);
	},

	clear(): void {
		tracks = [];
		state.inPoint = null;
		state.outPoint = null;
		markers = [];
		state.selectedMarkerId = null;
		playhead.set(0);
		state.seekLocked = false;
		pointerTracks = [];
		state.masterVolumeDb = 0;
		state.masterMuted = false;
		state.busAudioEq = undefined;
		publishItems([]);
	},

	/* ────────────────────────── Private mutators (actions only) ────────────────── */

	_setItems(next: TimelineItem[]): void {
		publishItems(next);
	},

	_setTracks(next: TimelineTrack[]): void {
		tracks = next;
		state.isDirty = true;
	},

	_setMasterVolumeDb(value: number): void {
		state.masterVolumeDb = Math.min(12, Math.max(-60, Number.isFinite(value) ? value : 0));
		state.isDirty = true;
	},

	_setMasterMuted(value: boolean): void {
		state.masterMuted = value;
		state.isDirty = true;
	},

	_setBusAudioEq(value?: AudioEqSettings): void {
		state.busAudioEq = value ? { ...value } : undefined;
		state.isDirty = true;
	},

	_addItem(item: TimelineItem): void {
		publishItems([...index.items, item]);
	},

	_updateItems(updates: Array<{ id: string; patch: Partial<TimelineItem> }>): void {
		publishItems(replaceItems(index.items, patchedItems(updates)));
	},

	_removeItems(ids: string[]): void {
		const remove = new Set(ids);
		publishItems(index.items.filter((item) => !remove.has(item.id)));
	},

	_splitItem(
		id: string,
		frame: number,
		options: { synchronizeTranscriptCaptions?: boolean } = {}
	): { leftItem: TimelineItem; rightItem: TimelineItem } | null {
		const item = index.itemById.get(id);
		if (!item) return null;
		const relative = frame - item.from;
		if (relative <= 0 || relative >= item.durationInFrames) return null;

		const fps = state.settings.fps;
		const rightDuration = item.durationInFrames - relative;
		const leftDuration = relative;
		const rightItem: TimelineItem = {
			...item,
			id: crypto.randomUUID(),
			originId: item.originId ?? item.id,
			from: frame,
			durationInFrames: rightDuration,
			label: item.label
		};
		Object.assign(rightItem, sliceClipFades(item, relative, item.durationInFrames, fps));
		// Both halves carry the original's lineage so downstream range-removal
		// can identify every piece of the clip that was edited.
		const leftItem: TimelineItem = {
			...item,
			...sliceClipFades(item, 0, relative, fps),
			durationInFrames: leftDuration,
			originId: item.originId ?? rightItem.originId
		};
		let nextItems = index.items;
		if (
			rightItem.type === 'video' ||
			rightItem.type === 'audio' ||
			rightItem.type === 'composition'
		) {
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
			const boundaries = hasVariableSpeed(rightItem)
				? variableSpeedSplitBoundaries(rightItem, leftDuration, fps)
				: calculateSplitSourceBoundaries(
						item.sourceStart ?? 0,
						leftDuration,
						rightDuration,
						item.speed ?? 1,
						fps,
						sourceFps,
						item.isReversed,
						item.sourceEnd
					);
			leftItem.sourceStart = boundaries.left.sourceStart;
			leftItem.sourceEnd = boundaries.left.sourceEnd;
			rightItem.sourceStart = boundaries.right.sourceStart;
			rightItem.sourceEnd = boundaries.right.sourceEnd;
			nextItems = replaceItems(index.items, new Map([[item.id, leftItem]]));
			if (options.synchronizeTranscriptCaptions !== false) {
				nextItems = synchronizeTranscriptCaptionsAfterSplit(
					nextItems,
					leftItem,
					rightItem,
					frame,
					fps,
					new Set(
						effectiveMediaTracks(tracks)
							.filter((track) => track.locked)
							.map((track) => track.id)
					)
				);
			}
		} else {
			if (rightItem.type === 'image') {
				Object.assign(
					rightItem,
					calculateTrimSourceUpdate(item, 'start', relative, rightDuration, fps)
				);
			} else if (rightItem.type === 'lottie') {
				rightItem.lottiePhaseOffset = (item.lottiePhaseOffset ?? 0) + relative;
			}
			nextItems = replaceItems(index.items, new Map([[item.id, leftItem]]));
		}
		if (item.demo?.role === 'screen') {
			const ids = new Map([[item.id, rightItem.id]]);
			nextItems = nextItems.map((other) =>
				other.from >= frame && (other.callout || other.demo?.role === 'camera')
					? { ...other, ...remapScreen(other, ids) }
					: other
			);
		}
		publishItems([...nextItems, rightItem]);
		return {
			leftItem: index.itemById.get(leftItem.id) ?? leftItem,
			rightItem: index.itemById.get(rightItem.id) ?? rightItem
		};
	},

	_moveItems(updates: Array<{ id: string; from: number; trackId?: string }>): void {
		publishItems(replaceItems(index.items, movedItems(updates)));
	},

	/** Update gesture drafts without rebuilding whole-project indexes on every pointer frame. */
	_previewMoveItems(updates: Array<{ id: string; from: number; trackId?: string }>): void {
		publishPreviewItems(movedItems(updates));
	},

	/** Apply gesture property drafts while keeping id and track indexes usable. */
	_previewUpdateItems(updates: Array<{ id: string; patch: Partial<TimelineItem> }>): void {
		publishPreviewItems(patchedItems(updates, (item, patch) => ({ ...item, ...patch })));
	},

	/** Rebuild exact duration and track indexes once after a gesture draft settles. */
	_commitPreviewItems(): void {
		publishItems(index.items);
	},

	_setCurrentFrame(frame: number): void {
		playhead.set(frame);
	},

	_setSeekLocked(locked: boolean): void {
		state.seekLocked = locked;
	},

	_setScrollPosition(position: number): void {
		state.settings.scrollPosition = position;
	},

	_setSnapEnabled(enabled: boolean): void {
		state.settings.snapEnabled = enabled;
	},

	_setMaxUndoHistory(depth: number): void {
		if (!Number.isFinite(depth)) return;
		state.settings.maxUndoHistory = Math.round(Math.min(200, Math.max(10, depth)) / 10) * 10;
	},

	_setLinkedSelectionEnabled(enabled: boolean): void {
		state.settings.linkedSelectionEnabled = enabled;
	},

	_setRippleTrimEnabled(enabled: boolean): void {
		state.settings.rippleTrimEnabled = enabled;
	},

	_setZoomLevel(level: number): void {
		state.zoomLevel = clampTimelineZoom(level);
	},

	_setInPoint(frame: number | null): void {
		state.inPoint = frame;
		state.isDirty = true;
	},

	_setOutPoint(frame: number | null): void {
		state.outPoint = frame;
		state.isDirty = true;
	},

	_addMarker(marker: TimelineMarker): void {
		markers = [...markers, marker];
		state.isDirty = true;
	},

	_updateMarker(id: string, patch: Partial<Omit<TimelineMarker, 'id'>>): void {
		markers = markers.map((marker) => (marker.id === id ? { ...marker, ...patch } : marker));
		state.isDirty = true;
	},

	_setMarkers(next: TimelineMarker[]): void {
		markers = next;
		state.isDirty = true;
	},

	_removeMarker(id: string): void {
		markers = markers.filter((marker) => marker.id !== id);
		if (state.selectedMarkerId === id) state.selectedMarkerId = null;
		state.isDirty = true;
	},

	_setSelectedMarkerId(id: string | null): void {
		state.selectedMarkerId = id;
	},

	_clearDirty(): void {
		state.isDirty = false;
	},

	__setSeekLockedForTesting(locked: boolean): void {
		state.seekLocked = locked;
	},

	__updateItemsForTesting(updates: Array<{ id: string; patch: Partial<TimelineItem> }>): void {
		publishItems(
			replaceItems(
				index.items,
				patchedItems(updates, (item, patch) => ({ ...item, ...patch }))
			)
		);
	},

	__resetForTesting(): void {
		timelineStore.clear();
		timelineStore._setZoomLevel(1);
		state.settings.snapEnabled = true;
		state.settings.linkedSelectionEnabled = true;
		state.settings.rippleTrimEnabled = false;
		state.settings.maxUndoHistory = 100;
		markers = [];
		state.selectedMarkerId = null;
		state.seekLocked = false;
		pointerTracks = [];
		state.masterVolumeDb = 0;
		state.masterMuted = false;
		state.busAudioEq = undefined;
	}
};
