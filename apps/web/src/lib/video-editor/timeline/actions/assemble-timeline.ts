/*
 * Builds a whole edit from an ordered list of segments: clips cut from source
 * media or plain slates, each with an optional look, preview, countdown, text
 * and transition, plus music beds under them. Everything lands in one history
 * entry and stays ordinary, individually editable timeline items.
 *
 * When `replace` runs on an existing sequence, unchanged main-track clips keep
 * their ids, effects and audio settings, and graphics on tracks above stay
 * anchored to the source moments they illustrated.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ItemEffect } from '../../effects/types';
import type {
	CropSettings,
	ItemTransform,
	TimelineItem,
	TimelineItemKind,
	TimelineMarker,
	TimelineTrack,
	TimelineTransition
} from '../../project/types';
import { mediaTimelineKind } from '../../media/media-drop-placement';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { anchoredTimerBox, TIMER_ANCHORS, type TimerAnchor } from '../../timers/actions';
import { timerTextStyle, type TimerSettings } from '../../timers/timer';
import { execute } from '../commands/command-store.svelte';
import { DEFAULT_MARKER_COLOR } from '../markers';
import { timelineStore } from '../stores/timeline-store.svelte';
import { DEFAULT_AUDIO_TRACK_HEIGHT, DEFAULT_VIDEO_TRACK_HEIGHT } from '../track-resize';
import { exclusivelyOccupiesTrack } from '../track-occupancy';
import {
	effectiveMediaTracks,
	isAudioTrack,
	isTrackEffectivelyLocked,
	stackedMediaTracks
} from '../utils/track-groups';
import { getMediaSourceFps, sourceSecondsToTimelineFrame } from '../utils/media-item-frames';
import { hasVariableSpeed, timelineOffsetToSourceFrame } from '../source-time-map';
import { transitionsStore } from './transitions-store.svelte';
import { createEffectFromTemplate } from './effects';
import { mediaClipItem } from './insert-media';
import { nextTrackName } from './track-placement';
import { addTransition } from './transitions.svelte';

export const ASSEMBLY_POSITIONS = TIMER_ANCHORS;
export type AssemblyPosition = TimerAnchor;

export interface AssemblyTimer {
	settings: TimerSettings;
	/** Canvas pixels; the timer's own default when absent. */
	size?: number;
	position: AssemblyPosition;
	/** Restarts the countdown at this interval instead of counting the segment once. */
	everySeconds?: number;
}

export interface AssemblyText {
	text: string;
	position: AssemblyPosition;
	/** Canvas pixels. */
	size: number;
	color: string;
	/** Seconds the text stays from the start of its segment; absent keeps it for the whole segment. */
	seconds?: number;
}

export interface AssemblyTransition {
	presentation: string;
	seconds: number;
}

export interface AssemblyLook {
	grayscale: boolean;
	crop?: CropSettings;
	/** Shown behind a cropped clip: a hex colour or an image. */
	background?: { color: string } | { media: MediaMetadata };
}

/** One stretch of the finished video. */
export interface AssemblySegment {
	name: string;
	source: { media: MediaMetadata; inSeconds: number } | { color: string };
	seconds: number;
	look: AssemblyLook;
	/** Volume of the clip's own sound, 0 to 1. */
	sound: number;
	timer?: AssemblyTimer;
	text?: AssemblyText;
	/** Transition from the previous segment into this one. */
	transition?: AssemblyTransition;
	fadeInSeconds?: number;
	fadeOutSeconds?: number;
	/** Adds a named marker (a chapter in exports) at the segment start. */
	chapter: boolean;
}

export interface AssemblyMusic {
	media: MediaMetadata[];
	/** Where playback starts inside each file. */
	inSeconds: number;
	fromSeconds: number;
	toSeconds: number;
	volume: number;
	/** Seconds two consecutive songs overlap. */
	crossfadeSeconds: number;
	fadeInSeconds: number;
	fadeOutSeconds: number;
}

export interface AssemblyPlan {
	segments: AssemblySegment[];
	music: AssemblyMusic[];
	/** First frame of the edit. */
	startFrame: number;
	/** Updates the sequence in place, keeping unchanged clips and re-anchoring upper-track graphics. */
	replace: boolean;
}

export interface AssemblyOverlaySummary {
	kept: number;
	moved: number;
	dropped: number;
	unanchored: number;
	droppedSample?: string[];
}

export interface AssemblyReplaceSummary {
	kept: number;
	moved: number;
	added: number;
	removed: number;
	overlays?: AssemblyOverlaySummary;
}

export interface AssemblyReceipt {
	durationSeconds: number;
	segments: { name: string; start: number; seconds: number; clip: string }[];
	/** Whether the sound of the clips themselves is heard next to the music and beeps. */
	clipSound: 'off' | 'on' | 'in some clips';
	warnings: string[];
	replaceSummary?: AssemblyReplaceSummary;
}

/** Lifts the midtones so a black and white clip reads as a lighter, separate moment. */
const GRAYSCALE_LIFT = {
	masterShadowX: 0.2,
	masterShadowY: 0.29,
	masterHighlightX: 0.7,
	masterHighlightY: 0.86
};

interface OccupiedSpan {
	from: number;
	end: number;
}

/** Fast in-memory per-track interval index so assembling thousands of clips stays O(N log N). */
class AssemblyTrackPlanner {
	readonly tracks: TimelineTrack[];
	private tracksChanged = false;
	private readonly exclusive = new Map<string, { spans: OccupiedSpan[]; maxDur: number }>();
	private readonly audio = new Map<string, { spans: OccupiedSpan[]; maxDur: number }>();

	constructor(initialTracks: readonly TimelineTrack[], initialItems: readonly TimelineItem[]) {
		this.tracks = [...initialTracks];
		for (let i = 0; i < initialItems.length; i++) {
			const item = initialItems[i]!;
			this.occupy(item.trackId, item.type, item.from, item.durationInFrames, false);
		}
		for (const bucket of this.exclusive.values()) bucket.spans.sort((a, b) => a.from - b.from);
		for (const bucket of this.audio.values()) bucket.spans.sort((a, b) => a.from - b.from);
	}

	get hasTrackChanges(): boolean {
		return this.tracksChanged;
	}

	occupy(
		trackId: string,
		itemType: TimelineItemKind,
		from: number,
		durationInFrames: number,
		keepSorted = true
	): void {
		if (durationInFrames <= 0) return;
		const map =
			itemType === 'audio'
				? this.audio
				: exclusivelyOccupiesTrack({ type: itemType })
					? this.exclusive
					: null;
		if (!map) return;
		const span: OccupiedSpan = { from, end: from + durationInFrames };
		const bucket = map.get(trackId);
		if (!bucket) {
			map.set(trackId, { spans: [span], maxDur: durationInFrames });
			return;
		}
		if (durationInFrames > bucket.maxDur) bucket.maxDur = durationInFrames;
		const list = bucket.spans;
		if (!keepSorted || list.length === 0 || list[list.length - 1]!.from <= from) {
			list.push(span);
			return;
		}
		let lo = 0;
		let hi = list.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (list[mid]!.from <= from) lo = mid + 1;
			else hi = mid;
		}
		list.splice(lo, 0, span);
	}

	isFree(
		trackId: string,
		itemType: TimelineItemKind,
		from: number,
		durationInFrames: number
	): boolean {
		if (durationInFrames <= 0) return true;
		const map =
			itemType === 'audio'
				? this.audio
				: exclusivelyOccupiesTrack({ type: itemType })
					? this.exclusive
					: null;
		if (!map) return true;
		const bucket = map.get(trackId);
		if (!bucket || bucket.spans.length === 0) return true;
		const list = bucket.spans;
		const end = from + durationInFrames;
		let lo = 0;
		let hi = list.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (list[mid]!.from < end) lo = mid + 1;
			else hi = mid;
		}
		const floor = from - bucket.maxDur;
		for (let i = lo - 1; i >= 0; i--) {
			const span = list[i]!;
			if (span.end > from) return false;
			if (span.from <= floor) break;
		}
		return true;
	}

	ensureOpenTrack(options: {
		kind: 'video' | 'audio';
		itemType: TimelineItemKind;
		from: number;
		durationInFrames: number;
		preferredTrackId?: string;
		stacking?: 'top';
	}): TimelineTrack {
		const effective = effectiveMediaTracks(this.tracks);
		const sameKind = stackedMediaTracks(effective).filter(
			(track) => (track.kind === 'audio') === (options.kind === 'audio')
		);
		const outward = options.kind === 'audio' ? sameKind : sameKind.toReversed();
		const preferredIndex = options.preferredTrackId
			? outward.findIndex((track) => track.id === options.preferredTrackId)
			: -1;
		const startIndex =
			options.stacking === 'top' && options.kind === 'video' && preferredIndex < 0
				? 0
				: Math.max(0, preferredIndex);
		const candidates = outward
			.slice(startIndex)
			.filter(
				(track) =>
					!track.locked && (track.visible !== false || track.id === options.preferredTrackId)
			);
		const preferred = preferredIndex >= 0 ? outward[preferredIndex] : undefined;

		let minOccupiedOrder = Number.POSITIVE_INFINITY;
		if (options.stacking === 'top' && options.kind === 'video') {
			for (let i = 0; i < effective.length; i++) {
				const track = effective[i]!;
				if (
					track.kind === 'video' &&
					track.visible &&
					!this.isFree(track.id, 'video', options.from, options.durationInFrames)
				) {
					if (track.order < minOccupiedOrder) minOccupiedOrder = track.order;
				}
			}
		}

		const open = candidates.find(
			(track) =>
				(track.id === preferred?.id ||
					minOccupiedOrder === Number.POSITIVE_INFINITY ||
					track.order < minOccupiedOrder) &&
				this.isFree(track.id, options.itemType, options.from, options.durationInFrames)
		);
		if (open) return open;

		let minOrder = 0;
		let maxOrder = -1;
		if (this.tracks.length > 0) {
			minOrder = Number.POSITIVE_INFINITY;
			maxOrder = Number.NEGATIVE_INFINITY;
			for (let i = 0; i < this.tracks.length; i++) {
				const order = this.tracks[i]!.order;
				if (order < minOrder) minOrder = order;
				if (order > maxOrder) maxOrder = order;
			}
		}
		const created: TimelineTrack = {
			id: crypto.randomUUID(),
			name: nextTrackName(this.tracks, options.kind),
			kind: options.kind,
			height: options.kind === 'video' ? DEFAULT_VIDEO_TRACK_HEIGHT : DEFAULT_AUDIO_TRACK_HEIGHT,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order: options.kind === 'video' ? minOrder - 1 : maxOrder + 1
		};
		this.tracks.push(created);
		this.tracksChanged = true;
		return created;
	}
}

function textBox(text: AssemblyText): ItemTransform {
	const { activeWidth, activeHeight } = sequenceStore;
	const width = Math.round(activeWidth * 0.8);
	const height = Math.round(text.size * 1.4 * text.text.split('\n').length);
	const margin = Math.round(activeHeight * 0.03);
	const { position } = text;
	const x = activeWidth / 2 - width / 2 - margin;
	const y = activeHeight / 2 - height / 2 - margin;
	// Item transforms are offsets from the canvas centre.
	return {
		x: position.endsWith('left') ? -x : position.endsWith('right') ? x : 0,
		y: position.startsWith('top') ? -y : position.startsWith('bottom') ? y : 0,
		width,
		height,
		rotation: 0
	};
}

/** Scales the cropped region of a clip so it fills most of the canvas, centred. */
function croppedTransform(
	media: MediaMetadata,
	crop: CropSettings,
	margin: number
): Required<Pick<TimelineItem, 'transform' | 'crop'>> {
	const canvasWidth = sequenceStore.activeWidth;
	const canvasHeight = sequenceStore.activeHeight;
	const sourceWidth = (media.width || canvasWidth) * (1 - crop.left - crop.right);
	const sourceHeight = (media.height || canvasHeight) * (1 - crop.top - crop.bottom);
	const scale = Math.min(
		(canvasWidth - margin * 2) / sourceWidth,
		(canvasHeight - margin * 2) / sourceHeight
	);
	return {
		crop: { ...crop, refit: true },
		transform: {
			x: 0,
			y: 0,
			width: Math.round(sourceWidth * scale),
			height: Math.round(sourceHeight * scale),
			rotation: 0
		}
	};
}

function grayscaleEffects(existing: readonly ItemEffect[] | undefined): ItemEffect[] {
	const list = existing ? [...existing] : [];
	if (!list.some((effect) => effect.effectId === 'gpu-grayscale')) {
		const gray = createEffectFromTemplate({
			kind: 'gpu',
			effectId: 'gpu-grayscale',
			params: { amount: 1 }
		});
		if (gray) list.push(gray);
	}
	if (!list.some((effect) => effect.effectId === 'gpu-curves')) {
		const lift = createEffectFromTemplate({
			kind: 'gpu',
			effectId: 'gpu-curves',
			params: { ...GRAYSCALE_LIFT }
		});
		if (lift) list.push(lift);
	}
	return list;
}

function sourceSecAtTimelineFrame(item: TimelineItem, frame: number, fps: number): number {
	const sourceFps = getMediaSourceFps(item, fps);
	const localOffset = Math.max(0, Math.min(item.durationInFrames, frame - item.from));
	return timelineOffsetToSourceFrame(item, localOffset, fps) / sourceFps;
}

interface MainClipSpan {
	item: TimelineItem;
	mediaId: string;
	sourceStartSec: number;
	sourceEndSec: number;
}

interface IndexedMainMedia {
	clips: MainClipSpan[];
	maxSourceEnds: number[];
}

function indexMainClipsByMedia(
	clips: readonly TimelineItem[],
	fps: number
): Map<string, IndexedMainMedia> {
	const raw = new Map<string, MainClipSpan[]>();
	for (let i = 0; i < clips.length; i++) {
		const item = clips[i]!;
		if (!item.mediaId || (item.type !== 'video' && item.type !== 'audio')) continue;
		const sourceFps = getMediaSourceFps(item, fps);
		const sourceStartSec = (item.sourceStart ?? 0) / sourceFps;
		const sourceEndSec =
			item.sourceEnd !== undefined
				? item.sourceEnd / sourceFps
				: sourceStartSec + (item.durationInFrames / fps) * (item.speed ?? 1);
		const span: MainClipSpan = {
			item,
			mediaId: item.mediaId,
			sourceStartSec: Math.min(sourceStartSec, sourceEndSec),
			sourceEndSec: Math.max(sourceStartSec, sourceEndSec)
		};
		const list = raw.get(item.mediaId);
		if (list) list.push(span);
		else raw.set(item.mediaId, [span]);
	}
	const indexed = new Map<string, IndexedMainMedia>();
	for (const [mediaId, list] of raw) {
		list.sort((a, b) => a.sourceStartSec - b.sourceStartSec || a.item.from - b.item.from);
		const maxSourceEnds = new Array<number>(list.length);
		let maxEnd = Number.NEGATIVE_INFINITY;
		for (let i = 0; i < list.length; i++) {
			if (list[i]!.sourceEndSec > maxEnd) maxEnd = list[i]!.sourceEndSec;
			maxSourceEnds[i] = maxEnd;
		}
		indexed.set(mediaId, { clips: list, maxSourceEnds });
	}
	return indexed;
}

function firstMaxAfter(values: readonly number[], target: number): number {
	let lo = 0;
	let hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (values[mid]! <= target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

interface OverlayAnchor {
	overlay: TimelineItem;
	startClipId: string;
	startMediaId: string;
	startSec: number;
	leadGapFrames: number;
	endClipId: string;
	endMediaId: string;
	endSec: number;
	tailGapFrames: number;
	slices: Array<{ oldClipId: string; mediaId: string; startSec: number; endSec: number }>;
}

function buildOverlayAnchor(
	overlay: TimelineItem,
	oldMainSorted: readonly TimelineItem[],
	oldMainMaxEnds: readonly number[],
	fps: number
): OverlayAnchor | null {
	const ovStart = overlay.from;
	const ovEnd = overlay.from + overlay.durationInFrames;
	const overlapping: TimelineItem[] = [];
	for (let i = firstMaxAfter(oldMainMaxEnds, ovStart); i < oldMainSorted.length; i++) {
		const clip = oldMainSorted[i]!;
		if (clip.from >= ovEnd) break;
		if (clip.from + clip.durationInFrames > ovStart && clip.mediaId) {
			overlapping.push(clip);
		}
	}
	if (overlapping.length === 0) return null;
	const firstClip = overlapping[0]!;
	const lastClip = overlapping[overlapping.length - 1]!;
	const firstClamped = Math.max(ovStart, firstClip.from);
	const lastClipEnd = lastClip.from + lastClip.durationInFrames;
	const lastClamped = Math.min(ovEnd, lastClipEnd);
	const slices = overlapping.map((clip) => {
		const s = Math.max(ovStart, clip.from);
		const e = Math.min(ovEnd, clip.from + clip.durationInFrames);
		const a = sourceSecAtTimelineFrame(clip, s, fps);
		const b = sourceSecAtTimelineFrame(clip, e, fps);
		return {
			oldClipId: clip.id,
			mediaId: clip.mediaId!,
			startSec: Math.min(a, b),
			endSec: Math.max(a, b)
		};
	});
	return {
		overlay,
		startClipId: firstClip.id,
		startMediaId: firstClip.mediaId!,
		startSec: sourceSecAtTimelineFrame(firstClip, firstClamped, fps),
		leadGapFrames: Math.max(0, firstClamped - ovStart),
		endClipId: lastClip.id,
		endMediaId: lastClip.mediaId!,
		endSec: sourceSecAtTimelineFrame(lastClip, lastClamped, fps),
		tailGapFrames: Math.max(0, ovEnd - lastClamped),
		slices
	};
}

function mapSourceSecOnClip(clip: TimelineItem, sec: number, fps: number): number | null {
	const sourceFps = getMediaSourceFps(clip, fps);
	const s0 = (clip.sourceStart ?? 0) / sourceFps;
	const s1 =
		clip.sourceEnd !== undefined
			? clip.sourceEnd / sourceFps
			: s0 + (clip.durationInFrames / fps) * (clip.speed ?? 1);
	const tol = 1.5 / Math.max(1, fps);
	if (sec < Math.min(s0, s1) - tol || sec > Math.max(s0, s1) + tol) return null;
	const mapped = sourceSecondsToTimelineFrame(clip, sec, fps);
	return Math.max(clip.from, Math.min(clip.from + clip.durationInFrames, Math.round(mapped)));
}

function mapSourceMomentToFrame(
	oldClipId: string,
	mediaId: string,
	sec: number,
	preferNearFrame: number,
	keptByOldId: ReadonlyMap<string, TimelineItem>,
	newByMedia: ReadonlyMap<string, IndexedMainMedia>,
	fps: number
): number | null {
	const kept = keptByOldId.get(oldClipId);
	if (kept && kept.mediaId === mediaId) {
		const onKept = mapSourceSecOnClip(kept, sec, fps);
		if (onKept !== null) return onKept;
	}
	const indexed = newByMedia.get(mediaId);
	if (!indexed) return null;
	const tol = 1.5 / Math.max(1, fps);
	let bestFrame: number | null = null;
	let bestDist = Number.POSITIVE_INFINITY;
	for (let i = firstMaxAfter(indexed.maxSourceEnds, sec - tol); i < indexed.clips.length; i++) {
		const entry = indexed.clips[i]!;
		if (entry.sourceStartSec > sec + tol) break;
		if (entry.sourceEndSec < sec - tol) continue;
		const mapped = mapSourceSecOnClip(entry.item, sec, fps);
		if (mapped === null) continue;
		const dist = Math.abs(mapped - preferNearFrame);
		if (dist < bestDist) {
			bestDist = dist;
			bestFrame = mapped;
		}
	}
	return bestFrame;
}

function shortenOverlayDuration(
	item: TimelineItem,
	newDuration: number,
	fps: number
): Partial<TimelineItem> {
	const clamped = Math.max(1, Math.min(item.durationInFrames, newDuration));
	if (clamped === item.durationInFrames) return {};
	const patch: Partial<TimelineItem> = { durationInFrames: clamped };
	if ((item.type === 'video' || item.type === 'audio') && item.sourceStart !== undefined) {
		const sourceFps = getMediaSourceFps(item, fps);
		const perFrame = ((item.speed ?? 1) * sourceFps) / fps;
		patch.sourceEnd = Math.round(item.sourceStart + clamped * perFrame);
	}
	return patch;
}

/** A segment is a stretch at normal speed with its own sound; any other clip is made again. */
function canKeepClip(item: TimelineItem): boolean {
	return (
		(item.speed ?? 1) === 1 &&
		!hasVariableSpeed(item) &&
		!item.isReversed &&
		!item.audioDetached &&
		!item.multicam
	);
}

function cropsMatch(a: CropSettings | undefined, b: CropSettings | undefined): boolean {
	if (!a && !b) return true;
	if (!a || !b) return false;
	return a.left === b.left && a.right === b.right && a.top === b.top && a.bottom === b.bottom;
}

export function assembleTimeline(plan: AssemblyPlan): AssemblyReceipt {
	return execute('ASSEMBLE_TIMELINE', (): AssemblyReceipt => {
		const { fps } = timelineStore;
		const existingItems = timelineStore.items;
		const existingTracks = timelineStore.tracks;
		const existingMarkers = timelineStore.markers;
		const existingTransitions = transitionsStore.list;
		const isIncrementalReplace = plan.replace && existingItems.length > 0;

		if (plan.replace) {
			const locked = existingItems.some((item) =>
				isTrackEffectivelyLocked(item.trackId, existingTracks)
			);
			if (locked) throw new Error('A locked track has items. Unlock it before replacing the edit.');
		}

		const effective = effectiveMediaTracks(existingTracks);
		const stacked = stackedMediaTracks(effective);
		const trackOrderById = new Map(stacked.map((track, idx) => [track.id, idx]));
		const trackById = new Map(effective.map((track) => [track.id, track]));
		const visibleVideoTracks = stacked.filter((track) => !isAudioTrack(track));
		const mainTrack = visibleVideoTracks.at(-1);
		const mainTrackOrder = mainTrack ? (trackOrderById.get(mainTrack.id) ?? 0) : 0;

		// Partition existing items on replace: replace main track (+ its linked companions,
		// replaced timers/music), while preserving upper-track graphics to re-anchor later.
		const oldMainItems: TimelineItem[] = [];
		const preservedOverlays: TimelineItem[] = [];
		const preservedSequenceGrades: TimelineItem[] = [];
		const preservedCaptions: TimelineItem[] = [];
		const preservedOther: TimelineItem[] = [];
		const oldMainMediaSorted: TimelineItem[] = [];
		let oldMainMaxEnds: number[] = [];

		if (isIncrementalReplace && mainTrack) {
			const mainLinkedGroups = new Set<string>();
			for (let i = 0; i < existingItems.length; i++) {
				const item = existingItems[i]!;
				if (item.trackId === mainTrack.id && item.linkedGroupId) {
					mainLinkedGroups.add(item.linkedGroupId);
				}
			}
			const hasNewTimers = plan.segments.some((segment) => Boolean(segment.timer));
			const hasNewMusic = plan.music.length > 0;

			for (let i = 0; i < existingItems.length; i++) {
				const item = existingItems[i]!;
				if (item.sequenceColorGrade === true) {
					preservedSequenceGrades.push(item);
					continue;
				}
				if (item.trackId === mainTrack.id) {
					oldMainItems.push(item);
					if (item.mediaId && (item.type === 'video' || item.type === 'audio')) {
						oldMainMediaSorted.push(item);
					}
					continue;
				}
				if (item.linkedGroupId && mainLinkedGroups.has(item.linkedGroupId)) {
					continue;
				}
				if (hasNewTimers && item.timer) {
					continue;
				}
				const track = trackById.get(item.trackId);
				if (hasNewMusic && track && isAudioTrack(track)) {
					continue;
				}
				if (item.type === 'subtitle' && item.captionSource?.type === 'transcript') {
					preservedCaptions.push(item);
					continue;
				}
				const order = trackOrderById.get(item.trackId);
				if (track && !isAudioTrack(track) && order !== undefined && order < mainTrackOrder) {
					preservedOverlays.push(item);
				} else {
					preservedOther.push(item);
				}
			}
			oldMainMediaSorted.sort((a, b) => a.from - b.from);
			oldMainMaxEnds = new Array<number>(oldMainMediaSorted.length);
			let maxEnd = Number.NEGATIVE_INFINITY;
			for (let i = 0; i < oldMainMediaSorted.length; i++) {
				const end = oldMainMediaSorted[i]!.from + oldMainMediaSorted[i]!.durationInFrames;
				if (end > maxEnd) maxEnd = end;
				oldMainMaxEnds[i] = maxEnd;
			}
		}

		// Items already sitting in the sequence before we lay out the new segments.
		const baseItems: TimelineItem[] = plan.replace
			? [...preservedSequenceGrades, ...preservedOther]
			: [...existingItems];

		const planner = new AssemblyTrackPlanner(existingTracks, baseItems);
		const warnings: string[] = [];
		const lastTrack = new Map<string, string>();
		if (isIncrementalReplace && mainTrack) {
			lastTrack.set('clip', mainTrack.id);
		}

		const placeTrack = (
			role: string,
			itemType: TimelineItemKind,
			from: number,
			durationInFrames: number
		): string => {
			const audio = itemType === 'audio';
			const track = planner.ensureOpenTrack({
				kind: audio ? 'audio' : 'video',
				itemType,
				from,
				durationInFrames,
				preferredTrackId: lastTrack.get(role),
				stacking: role === 'overlay' && !lastTrack.has(role) ? 'top' : undefined
			});
			lastTrack.set(role, track.id);
			return track.id;
		};

		const canvas = { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight };
		const canvasBox: ItemTransform = { x: 0, y: 0, ...canvas, rotation: 0 };

		// Boundaries are rounded from running totals so long edits never drift.
		let elapsed = 0;
		const ranges = plan.segments.map((segment) => {
			const from = plan.startFrame + Math.round(elapsed * fps);
			elapsed += segment.seconds;
			return { from, durationInFrames: plan.startFrame + Math.round(elapsed * fps) - from };
		});

		// Match incoming segments against existing main-track media clips when replacing.
		const matchedOldBySegment = new Map<number, TimelineItem>();
		const usedOldIds = new Set<string>();
		const keptByOldId = new Map<string, TimelineItem>();
		let keptCount = 0;
		let movedCount = 0;
		let addedCount = 0;

		const keepable = oldMainMediaSorted.filter(canKeepClip);
		if (keepable.length > 0) {
			const exactQueues = new Map<string, TimelineItem[]>();
			for (const old of keepable) {
				const key = `${old.mediaId}|${old.sourceStart ?? 0}|${old.durationInFrames}`;
				const q = exactQueues.get(key);
				if (q) q.push(old);
				else exactQueues.set(key, [old]);
			}

			// Pass 1: exact (mediaId, sourceStart, durationInFrames) matches first.
			for (let i = 0; i < plan.segments.length; i++) {
				const segment = plan.segments[i]!;
				if (!('media' in segment.source) || segment.look.background) continue;
				const { media, inSeconds } = segment.source;
				const { durationInFrames } = ranges[i]!;
				const sourceFps = media.fps > 0 ? media.fps : fps;
				const sourceStart = Math.round(inSeconds * sourceFps);
				const key = `${media.id}|${sourceStart}|${durationInFrames}`;
				const queue = exactQueues.get(key);
				if (queue && queue.length > 0) {
					const old = queue.shift()!;
					matchedOldBySegment.set(i, old);
					usedOldIds.add(old.id);
				}
			}

			// Pass 2: trimmed-clip overlap match (>50% source overlap on same media).
			const indexedOldByMedia = indexMainClipsByMedia(
				keepable.filter((item) => !usedOldIds.has(item.id)),
				fps
			);
			for (let i = 0; i < plan.segments.length; i++) {
				if (matchedOldBySegment.has(i)) continue;
				const segment = plan.segments[i]!;
				if (!('media' in segment.source) || segment.look.background) continue;
				const { media, inSeconds } = segment.source;
				const { from, durationInFrames } = ranges[i]!;
				const indexed = indexedOldByMedia.get(media.id);
				if (!indexed) continue;
				const newStart = inSeconds;
				const newEnd = inSeconds + durationInFrames / fps;
				const newLen = Math.max(0.001, newEnd - newStart);
				let bestOld: TimelineItem | null = null;
				let bestScore = 0;
				let bestDist = Number.POSITIVE_INFINITY;
				for (
					let c = firstMaxAfter(indexed.maxSourceEnds, newStart);
					c < indexed.clips.length;
					c++
				) {
					const cand = indexed.clips[c]!;
					if (cand.sourceStartSec >= newEnd) break;
					if (usedOldIds.has(cand.item.id)) continue;
					const overlap =
						Math.min(newEnd, cand.sourceEndSec) - Math.max(newStart, cand.sourceStartSec);
					if (overlap <= 0) continue;
					const minLen = Math.min(newLen, Math.max(0.001, cand.sourceEndSec - cand.sourceStartSec));
					const ratio = overlap / minLen;
					if (ratio < 0.5) continue;
					const dist = Math.abs(cand.item.from - from);
					if (
						ratio > bestScore + 1e-6 ||
						(Math.abs(ratio - bestScore) <= 1e-6 && dist < bestDist)
					) {
						bestScore = ratio;
						bestDist = dist;
						bestOld = cand.item;
					}
				}
				if (bestOld) {
					matchedOldBySegment.set(i, bestOld);
					usedOldIds.add(bestOld.id);
				}
			}
		}

		const slateItem = (from: number, durationInFrames: number, color: string, label: string) =>
			({
				id: crypto.randomUUID(),
				from,
				durationInFrames,
				label,
				type: 'shape',
				shapeType: 'rectangle',
				fillType: 'solid',
				fillColor: color,
				fillEnabled: true,
				strokeEnabled: false,
				transform: canvasBox
			}) satisfies Omit<TimelineItem, 'trackId'>;

		const createdItems: TimelineItem[] = [];
		const createdById = new Map<string, TimelineItem>();
		const pushItem = (item: TimelineItem) => {
			createdItems.push(item);
			createdById.set(item.id, item);
			planner.occupy(item.trackId, item.type, item.from, item.durationInFrames);
		};

		const newMainClips: TimelineItem[] = [];

		// Pass 1: Backgrounds and main clips.
		const clips = plan.segments.map((segment, index) => {
			const { from, durationInFrames } = ranges[index]!;
			const extras: TimelineItem[] = [];
			const pictures: TimelineItem[] = [];
			const { background } = segment.look;
			if (background && 'media' in segment.source) {
				const baseBg =
					'color' in background
						? slateItem(from, durationInFrames, background.color, segment.name)
						: {
								...mediaClipItem(background.media, {
									trackId: '',
									from,
									durationInFrames,
									fps,
									canvas
								}),
								transform: canvasBox
							};
				const bgItem: TimelineItem = {
					...baseBg,
					trackId: placeTrack('clip', baseBg.type, from, durationInFrames)
				};
				pushItem(bgItem);
				extras.push(bgItem);
				pictures.push(bgItem);
			}

			let clip: TimelineItem;
			const matchedOld = matchedOldBySegment.get(index);
			if (matchedOld && 'media' in segment.source) {
				const { media, inSeconds } = segment.source;
				const trackId = placeTrack('clip', matchedOld.type, from, durationInFrames);
				const sourceFps = matchedOld.sourceFps ?? (media.fps > 0 ? media.fps : fps);
				const sourceDuration = matchedOld.sourceDuration;
				const sourceStart =
					sourceDuration !== undefined ? Math.round(inSeconds * sourceFps) : matchedOld.sourceStart;
				const sourceEnd =
					sourceDuration !== undefined && sourceStart !== undefined
						? Math.min(
								sourceDuration,
								sourceStart + Math.round((durationInFrames / fps) * sourceFps)
							)
						: matchedOld.sourceEnd;
				const nextLabel = segment.chapter ? segment.name : matchedOld.label;
				const nextFadeIn = segment.fadeInSeconds ?? matchedOld.fadeIn;
				const nextAudioFadeIn = segment.fadeInSeconds ?? matchedOld.audioFadeIn;
				const nextFadeOut = segment.fadeOutSeconds ?? matchedOld.fadeOut;
				const nextAudioFadeOut = segment.fadeOutSeconds ?? matchedOld.audioFadeOut;
				const cropPatch = segment.look.crop
					? croppedTransform(
							media,
							segment.look.crop,
							background ? Math.round(canvas.height * 0.07) : 0
						)
					: null;
				const needsGrayscale =
					segment.look.grayscale &&
					(!matchedOld.effects?.some((e) => e.effectId === 'gpu-grayscale') ||
						!matchedOld.effects?.some((e) => e.effectId === 'gpu-curves'));

				const unchanged =
					matchedOld.trackId === trackId &&
					matchedOld.from === from &&
					matchedOld.durationInFrames === durationInFrames &&
					matchedOld.sourceStart === sourceStart &&
					matchedOld.sourceEnd === sourceEnd &&
					matchedOld.volume === segment.sound &&
					matchedOld.label === nextLabel &&
					matchedOld.fadeIn === nextFadeIn &&
					matchedOld.audioFadeIn === nextAudioFadeIn &&
					matchedOld.fadeOut === nextFadeOut &&
					matchedOld.audioFadeOut === nextAudioFadeOut &&
					(!cropPatch || cropsMatch(matchedOld.crop, cropPatch.crop)) &&
					!needsGrayscale;

				if (unchanged) {
					clip = matchedOld;
				} else {
					clip = {
						...matchedOld,
						trackId,
						from,
						durationInFrames,
						sourceStart,
						sourceEnd,
						volume: segment.sound,
						label: nextLabel,
						...(nextFadeIn !== undefined && { fadeIn: nextFadeIn }),
						...(nextAudioFadeIn !== undefined && { audioFadeIn: nextAudioFadeIn }),
						...(nextFadeOut !== undefined && { fadeOut: nextFadeOut }),
						...(nextAudioFadeOut !== undefined && { audioFadeOut: nextAudioFadeOut }),
						...(cropPatch ?? {}),
						...(needsGrayscale && { effects: grayscaleEffects(matchedOld.effects) })
					};
				}
				keptByOldId.set(matchedOld.id, clip);
				keptCount++;
				if (clip.from !== matchedOld.from) movedCount++;
				pushItem(clip);
			} else if ('color' in segment.source) {
				clip = {
					...slateItem(from, durationInFrames, segment.source.color, segment.name),
					trackId: placeTrack('clip', 'shape', from, durationInFrames)
				};
				if (segment.fadeInSeconds) {
					clip.fadeIn = segment.fadeInSeconds;
					clip.audioFadeIn = segment.fadeInSeconds;
				}
				if (segment.fadeOutSeconds) {
					clip.fadeOut = segment.fadeOutSeconds;
					clip.audioFadeOut = segment.fadeOutSeconds;
				}
				addedCount++;
				pushItem(clip);
			} else {
				const { media, inSeconds } = segment.source;
				const base = mediaClipItem(media, {
					trackId: placeTrack(
						background ? 'framed' : 'clip',
						mediaTimelineKind(media),
						from,
						durationInFrames
					),
					from,
					durationInFrames,
					fps,
					canvas,
					label: segment.name
				});
				clip = { ...base, volume: segment.sound };
				if (base.sourceFps !== undefined && base.sourceDuration !== undefined) {
					clip.sourceStart = Math.round(inSeconds * base.sourceFps);
					clip.sourceEnd = Math.min(
						base.sourceDuration,
						clip.sourceStart + Math.round((durationInFrames / fps) * base.sourceFps)
					);
				}
				if (segment.look.crop) {
					Object.assign(
						clip,
						croppedTransform(
							media,
							segment.look.crop,
							background ? Math.round(canvas.height * 0.07) : 0
						)
					);
				}
				if (segment.fadeInSeconds) {
					clip.fadeIn = segment.fadeInSeconds;
					clip.audioFadeIn = segment.fadeInSeconds;
				}
				if (segment.fadeOutSeconds) {
					clip.fadeOut = segment.fadeOutSeconds;
					clip.audioFadeOut = segment.fadeOutSeconds;
				}
				if (segment.look.grayscale) {
					clip.effects = grayscaleEffects(clip.effects);
				}
				addedCount++;
				pushItem(clip);
			}

			if (!background) newMainClips.push(clip);
			pictures.push(clip);
			return { clip, extras, pictures };
		});

		// Pass 2: Timers, segment text overlays, linked groups, chapter markers.
		const newChapters: TimelineMarker[] = [];
		const hasNewChapters = plan.segments.some((segment) => segment.chapter);
		for (let index = 0; index < plan.segments.length; index++) {
			const segment = plan.segments[index]!;
			const { from, durationInFrames } = ranges[index]!;
			const entry = clips[index]!;
			if (segment.timer) {
				const { timer } = segment;
				const step = timer.everySeconds ?? segment.seconds;
				const box = anchoredTimerBox(timer);
				const style = timerTextStyle(timer.settings.style, Math.min(box.width, box.height));
				// Repeated countdowns stay unlinked: trimming the long clip must not trim them all.
				for (let start = 0; start < segment.seconds; start += step) {
					const seconds = Math.min(step, segment.seconds - start);
					const timerFrom = from + Math.round(start * fps);
					const timerFrames = from + Math.round((start + seconds) * fps) - timerFrom;
					if (timerFrames < 1) break;
					const timerItem: TimelineItem = {
						id: crypto.randomUUID(),
						trackId: placeTrack('overlay', 'text', timerFrom, timerFrames),
						type: 'text',
						label: segment.name,
						from: timerFrom,
						durationInFrames: timerFrames,
						timer: { ...timer.settings },
						text: '00:10',
						...style,
						textAlign: 'center',
						verticalAlign: 'middle',
						transform: { ...box }
					};
					pushItem(timerItem);
					if (timer.everySeconds === undefined) entry.extras.push(timerItem);
				}
			}
			if (segment.text) {
				const { text } = segment;
				const frames =
					text.seconds === undefined
						? durationInFrames
						: Math.min(durationInFrames, Math.max(1, Math.round(text.seconds * fps)));
				const textItem: TimelineItem = {
					id: crypto.randomUUID(),
					trackId: placeTrack('text', 'text', from, frames),
					type: 'text',
					label: text.text,
					text: text.text,
					from,
					durationInFrames: frames,
					fontFamily: 'Manrope',
					fontSize: text.size,
					fontWeight: 700,
					color: text.color,
					textAlign: text.position.endsWith('left')
						? 'left'
						: text.position.endsWith('right')
							? 'right'
							: 'center',
					verticalAlign: 'middle',
					transform: textBox(text)
				};
				pushItem(textItem);
				entry.extras.push(textItem);
			}
			// Linked items move, trim and delete together when the edit is changed by hand.
			if (entry.extras.length > 0) {
				const linkedGroupId = crypto.randomUUID();
				entry.clip = { ...entry.clip, linkedGroupId };
				createdById.set(entry.clip.id, entry.clip);
				for (let e = 0; e < entry.extras.length; e++) {
					const updated = { ...entry.extras[e]!, linkedGroupId };
					entry.extras[e] = updated;
					createdById.set(updated.id, updated);
				}
			}
			if (segment.chapter) {
				newChapters.push({
					id: crypto.randomUUID(),
					frame: from,
					label: segment.name,
					color: DEFAULT_MARKER_COLOR
				});
			}
		}

		// Pass 3: Re-anchor preserved upper-track graphics, transcript captions and markers on replace.
		let overlaySummary: AssemblyOverlaySummary | undefined;
		const reanchoredItems: TimelineItem[] = [];
		const newMainByMedia =
			isIncrementalReplace &&
			(preservedOverlays.length > 0 || (!hasNewChapters && existingMarkers.length > 0))
				? indexMainClipsByMedia(newMainClips, fps)
				: new Map<string, IndexedMainMedia>();

		if (isIncrementalReplace && preservedOverlays.length > 0) {
			let ovKept = 0;
			let ovMoved = 0;
			let ovDropped = 0;
			let ovUnanchored = 0;
			const droppedSample: string[] = [];

			interface PlannedOverlay {
				original: TimelineItem;
				from: number;
				durationInFrames: number;
				unanchored: boolean;
			}
			const plannedOverlays: PlannedOverlay[] = [];

			for (let i = 0; i < preservedOverlays.length; i++) {
				const ov = preservedOverlays[i]!;
				const anchor = buildOverlayAnchor(ov, oldMainMediaSorted, oldMainMaxEnds, fps);
				if (!anchor) {
					plannedOverlays.push({
						original: ov,
						from: ov.from,
						durationInFrames: ov.durationInFrames,
						unanchored: true
					});
					continue;
				}
				const mappedStart = mapSourceMomentToFrame(
					anchor.startClipId,
					anchor.startMediaId,
					anchor.startSec,
					ov.from,
					keptByOldId,
					newMainByMedia,
					fps
				);
				if (mappedStart !== null) {
					const newFrom = Math.max(0, mappedStart - anchor.leadGapFrames);
					let newDuration = ov.durationInFrames;
					if (anchor.endMediaId === anchor.startMediaId) {
						const mappedEnd = mapSourceMomentToFrame(
							anchor.endClipId,
							anchor.endMediaId,
							anchor.endSec,
							newFrom + ov.durationInFrames,
							keptByOldId,
							newMainByMedia,
							fps
						);
						if (mappedEnd !== null) {
							const spanned = Math.max(1, mappedEnd + anchor.tailGapFrames - newFrom);
							if (spanned < newDuration) newDuration = spanned;
						}
					}
					plannedOverlays.push({
						original: ov,
						from: newFrom,
						durationInFrames: newDuration,
						unanchored: false
					});
					continue;
				}

				// Start source moment was cut out: check whether any later part of its span survives.
				let firstSurvFrame = Number.POSITIVE_INFINITY;
				let lastSurvFrame = Number.NEGATIVE_INFINITY;
				for (let s = 0; s < anchor.slices.length; s++) {
					const slice = anchor.slices[s]!;
					const indexed = newMainByMedia.get(slice.mediaId);
					if (!indexed) continue;
					for (
						let c = firstMaxAfter(indexed.maxSourceEnds, slice.startSec);
						c < indexed.clips.length;
						c++
					) {
						const cand = indexed.clips[c]!;
						if (cand.sourceStartSec >= slice.endSec) break;
						const overlapStart = Math.max(slice.startSec, cand.sourceStartSec);
						const overlapEnd = Math.min(slice.endSec, cand.sourceEndSec);
						if (overlapEnd <= overlapStart) continue;
						const f0 = mapSourceSecOnClip(cand.item, overlapStart, fps);
						const f1 = mapSourceSecOnClip(cand.item, overlapEnd, fps);
						if (f0 !== null && f1 !== null && f1 > f0) {
							if (f0 < firstSurvFrame) firstSurvFrame = f0;
							if (f1 > lastSurvFrame) lastSurvFrame = f1;
						}
					}
				}
				if (Number.isFinite(firstSurvFrame) && lastSurvFrame > firstSurvFrame) {
					plannedOverlays.push({
						original: ov,
						from: Math.max(0, firstSurvFrame),
						durationInFrames: Math.min(
							ov.durationInFrames,
							Math.max(1, lastSurvFrame - firstSurvFrame)
						),
						unanchored: false
					});
				} else if (newMainByMedia.has(anchor.startMediaId)) {
					ovDropped++;
					if (droppedSample.length < 5) droppedSample.push(ov.label || ov.id);
				} else {
					plannedOverlays.push({
						original: ov,
						from: ov.from,
						durationInFrames: ov.durationInFrames,
						unanchored: true
					});
				}
			}

			// Place re-anchored overlays in chronological order; stack upward if two collide on their track.
			plannedOverlays.sort(
				(a, b) =>
					a.from - b.from ||
					(trackOrderById.get(a.original.trackId) ?? 0) -
						(trackOrderById.get(b.original.trackId) ?? 0)
			);
			for (let i = 0; i < plannedOverlays.length; i++) {
				const planned = plannedOverlays[i]!;
				const orig = planned.original;
				const track = planner.isFree(
					orig.trackId,
					orig.type,
					planned.from,
					planned.durationInFrames
				)
					? orig.trackId
					: planner.ensureOpenTrack({
							kind: 'video',
							itemType: orig.type,
							from: planned.from,
							durationInFrames: planned.durationInFrames,
							preferredTrackId: orig.trackId
						}).id;
				planner.occupy(track, orig.type, planned.from, planned.durationInFrames);
				const unchanged =
					track === orig.trackId &&
					planned.from === orig.from &&
					planned.durationInFrames === orig.durationInFrames;
				const nextOv: TimelineItem = unchanged
					? orig
					: {
							...orig,
							trackId: track,
							from: planned.from,
							...shortenOverlayDuration(orig, planned.durationInFrames, fps)
						};
				reanchoredItems.push(nextOv);
				if (planned.unanchored) ovUnanchored++;
				else if (unchanged) ovKept++;
				else ovMoved++;
			}

			overlaySummary = {
				kept: ovKept,
				moved: ovMoved,
				dropped: ovDropped,
				unanchored: ovUnanchored,
				...(droppedSample.length > 0 && { droppedSample })
			};
		}

		// Shift preserved transcript captions whose owner clips survived.
		if (isIncrementalReplace && preservedCaptions.length > 0) {
			const oldById = new Map(oldMainItems.map((item) => [item.id, item]));
			for (let i = 0; i < preservedCaptions.length; i++) {
				const cap = preservedCaptions[i]!;
				const ownerId = cap.captionSource?.clipId;
				if (!ownerId) continue;
				const keptOwner = keptByOldId.get(ownerId);
				const oldOwner = oldById.get(ownerId);
				if (!keptOwner || !oldOwner) continue;
				const delta = keptOwner.from - oldOwner.from;
				reanchoredItems.push(delta === 0 ? cap : { ...cap, from: Math.max(0, cap.from + delta) });
			}
		}

		// Pass 4: Slate/background fade dips (before committing).
		const pendingTransitions: Array<{
			prevId: string;
			currId: string;
			name: string;
			transition: AssemblyTransition;
		}> = [];
		for (let index = 0; index < plan.segments.length; index++) {
			const segment = plan.segments[index]!;
			const { transition } = segment;
			const previous = clips[index - 1];
			if (!transition || !previous) continue;
			const before = plan.segments[index - 1]!;
			const current = clips[index]!;
			const fullFrame = [before, segment].every(
				(entry) => 'media' in entry.source && !entry.look.background
			);
			if (!fullFrame) {
				// Transitions join two full-frame clips; anything else dips through black.
				const fade = transition.seconds / 2;
				if (before.fadeOutSeconds === undefined) {
					for (const pic of previous.pictures) {
						const cur = createdById.get(pic.id) ?? pic;
						createdById.set(cur.id, { ...cur, fadeOut: fade });
					}
				}
				if (segment.fadeInSeconds === undefined) {
					for (const pic of current.pictures) {
						const cur = createdById.get(pic.id) ?? pic;
						createdById.set(cur.id, { ...cur, fadeIn: fade });
					}
				}
				continue;
			}
			pendingTransitions.push({
				prevId: previous.clip.id,
				currId: current.clip.id,
				name: segment.name,
				transition
			});
		}

		// Pass 5: Music beds (in memory).
		for (const bed of plan.music) {
			collectMusicBed(bed, plan.startFrame, fps, placeTrack, pushItem, warnings);
		}

		// Finalize created items with any linkedGroupId/fade updates applied.
		const finalCreated = createdItems.map((item) => createdById.get(item.id) ?? item);
		const finalItems = [...baseItems, ...finalCreated, ...reanchoredItems];

		// Markers: new chapters replace old markers on replace, append on append;
		// without new chapters on replace, re-anchor existing markers onto the new V1 timeline.
		let finalMarkers: TimelineMarker[];
		if (!plan.replace) {
			finalMarkers =
				newChapters.length > 0 ? [...existingMarkers, ...newChapters] : existingMarkers;
		} else if (hasNewChapters) {
			finalMarkers = newChapters;
		} else if (
			isIncrementalReplace &&
			existingMarkers.length > 0 &&
			oldMainMediaSorted.length > 0
		) {
			finalMarkers = [];
			for (let i = 0; i < existingMarkers.length; i++) {
				const marker = existingMarkers[i]!;
				let host: TimelineItem | undefined;
				for (
					let c = firstMaxAfter(oldMainMaxEnds, marker.frame);
					c < oldMainMediaSorted.length;
					c++
				) {
					const clip = oldMainMediaSorted[c]!;
					if (clip.from > marker.frame) break;
					if (clip.from + clip.durationInFrames > marker.frame) {
						host = clip;
						break;
					}
				}
				if (!host || !host.mediaId) {
					finalMarkers.push(marker);
					continue;
				}
				const sec = sourceSecAtTimelineFrame(host, marker.frame, fps);
				const mapped = mapSourceMomentToFrame(
					host.id,
					host.mediaId,
					sec,
					marker.frame,
					keptByOldId,
					newMainByMedia,
					fps
				);
				if (mapped !== null) {
					finalMarkers.push(mapped === marker.frame ? marker : { ...marker, frame: mapped });
				}
			}
		} else {
			finalMarkers = [];
		}

		// Preserved transitions between kept clips that remain touching on the same track.
		let nextTransitions: TimelineTransition[] = plan.replace ? [] : existingTransitions;
		if (isIncrementalReplace && existingTransitions.length > 0) {
			const finalById = new Map(finalItems.map((item) => [item.id, item]));
			nextTransitions = existingTransitions.filter((t) => {
				const left = finalById.get(t.fromItemId);
				const right = finalById.get(t.toItemId);
				return Boolean(
					left &&
					right &&
					left.trackId === right.trackId &&
					left.from + left.durationInFrames === right.from
				);
			});
		}

		// Single batched publish to stores!
		if (planner.hasTrackChanges) timelineStore._setTracks(planner.tracks);
		timelineStore._setItems(finalItems);
		if (finalMarkers !== existingMarkers) timelineStore._setMarkers(finalMarkers);
		if (nextTransitions !== existingTransitions) transitionsStore.setAll(nextTransitions);

		// Add any explicit segment transitions now that items are indexed in timelineStore.
		for (let i = 0; i < pendingTransitions.length; i++) {
			const { prevId, currId, name, transition } = pendingTransitions[i]!;
			const frames = Math.round(transition.seconds * fps);
			const placed = [0.5, 1, 0].some((alignment) => {
				try {
					addTransition(prevId, currId, 'crossfade', frames, {
						presentation: transition.presentation,
						alignment
					});
					return true;
				} catch {
					return false;
				}
			});
			if (!placed) {
				warnings.push(
					`Hard cut into "${name}": a transition needs ${transition.seconds} s of unused footage before or after that cut, or longer clips.`
				);
			}
		}

		const removedCount = isIncrementalReplace ? Math.max(0, oldMainItems.length - keptCount) : 0;

		return {
			durationSeconds: elapsed,
			segments: plan.segments.map((segment, index) => ({
				name: segment.name,
				start: Math.round(((ranges[index]!.from - plan.startFrame) / fps) * 100) / 100,
				seconds: segment.seconds,
				clip: clips[index]!.clip.id
			})),
			clipSound: clipSoundOf(plan.segments),
			warnings,
			...(isIncrementalReplace && {
				replaceSummary: {
					kept: keptCount,
					moved: movedCount,
					added: addedCount,
					removed: removedCount,
					...(overlaySummary && { overlays: overlaySummary })
				}
			})
		};
	});
}

function clipSoundOf(segments: readonly AssemblySegment[]): AssemblyReceipt['clipSound'] {
	const heard = segments.flatMap(({ source, sound }) => ('media' in source ? [sound > 0] : []));
	if (!heard.includes(true)) return 'off';
	return heard.includes(false) ? 'in some clips' : 'on';
}

/** Plays the songs in order, repeating the list until the range is full. */
function collectMusicBed(
	bed: AssemblyMusic,
	startFrame: number,
	fps: number,
	placeTrack: (
		role: string,
		itemType: TimelineItemKind,
		from: number,
		durationInFrames: number
	) => string,
	pushItem: (item: TimelineItem) => void,
	warnings: string[]
): void {
	const end = startFrame + Math.round(bed.toSeconds * fps);
	const first = startFrame + Math.round(bed.fromSeconds * fps);
	const overlap = Math.round(bed.crossfadeSeconds * fps);
	let from = first;
	let song = 0;
	let mediaList = bed.media;
	while (from < end) {
		const media = mediaList[song % mediaList.length]!;
		const available = Math.floor((media.duration - bed.inSeconds) * fps);
		if (available <= overlap * 2) {
			warnings.push(`Skipped "${media.fileName}": it is shorter than the crossfade.`);
			mediaList = mediaList.filter((candidate) => candidate !== media);
			if (!mediaList.length) return;
			continue;
		}
		const durationInFrames = Math.min(available, end - from);
		const last = from + durationInFrames >= end;
		const base = mediaClipItem(media, {
			trackId: placeTrack(`music-${song % 2}`, 'audio', from, durationInFrames),
			from,
			durationInFrames,
			fps,
			canvas: { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight }
		});
		const sourceFps = base.sourceFps ?? fps;
		const sourceStart = Math.round(bed.inSeconds * sourceFps);
		pushItem({
			...base,
			type: 'audio',
			transform: undefined,
			sourceStart,
			sourceEnd: sourceStart + Math.round((durationInFrames / fps) * sourceFps),
			volume: bed.volume,
			audioFadeIn: from === first ? bed.fadeInSeconds : bed.crossfadeSeconds,
			audioFadeOut: last ? bed.fadeOutSeconds : bed.crossfadeSeconds
		});
		if (last) return;
		from += durationInFrames - overlap;
		song++;
	}
}
