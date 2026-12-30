/**
 * Decides which stretches of a rendered export can keep the source's coded pictures.
 *
 * A stretch qualifies while it shows one untouched full-frame clip with nothing but small covers
 * (text, captions, shapes, images) on top. It is copied from the first key frame it reaches, and
 * the splicer replaces only the macroblocks under the covers. Everything else is rendered.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem } from '../project/types';
import type { ItemEffect } from '../effects/types';
import {
	collectAdjustmentLayers,
	effectsForItemAtFrame,
	sequenceColorGradeEffectsAtFrame
} from '../effects/adjustment-layers';
import { visualClipFadeOpacityAtFrame } from '../media/clip-fades';
import { ActiveItemsIndex } from '../media/active-items-index';
import { isPlainItem, isSmallCover } from '../media/picture-layers';
import {
	frameToSourceSeconds,
	SAME_TIME,
	paintOrder,
	prepareTransitionBlends,
	transitionBlendsAtFrame
} from '../media/render-plan';
import { toneMapOf, type ToneMap } from './avc/tone-map';
import { unmodifiedVideo } from './instant-plan';
import type { DamageMode } from './static-plan';

export interface SpliceSource {
	/** The stream's place among the joiner's inputs. */
	input: number;
	/** Whether its pictures can be changed. Otherwise they can only be copied as they are. */
	editable: boolean;
	/**
	 * Whether mid-GOP cuts can open a smart head (decode I/P ancestors into a fresh IDR and copy
	 * the rest of the GOP). Defaults to `editable`; also true for plain CABAC B-frame sources
	 * when copying uncovered stretches.
	 */
	canSmartHead?: boolean;
	/** Presentation time of every picture, in decoding order. */
	times: readonly number[];
	/** Presentation times of the key frames, ascending. */
	keyframes: readonly number[];
	/**
	 * Closed decode-order cut times, ascending, or null when decoding and display order match.
	 * Every picture shown before a cut is decoded before every picture shown at or after it.
	 */
	closedCuts?: readonly number[] | null;
	/**
	 * Optional decode-order flags (1 = `nal_ref_idc == 0`, disposable non-reference picture) for
	 * dropping excess frames on 60->30fps or VFR sources when `pocType == 0`.
	 */
	nonRef?: Uint8Array | null;
	/** Max source pictures from the preceding IDR to open a smart head (defaults to 180). */
	maxSmartHeadDistance?: number;
	/**
	 * When true, smart head can start on any mid-GOP picture (including B-frames) and close
	 * trailing B-frames past the last closed cut as intra slices (requires WebCodecs decode).
	 */
	smartHeadAnyFrame?: boolean;
}

/** One closed group of pictures, from a key frame (or smart-head cut) to the next one or clean cut. */
export interface SpliceGroup {
	/** Source time of its first shown picture (key frame, or cut picture when `smartHead` is set). */
	start: number;
	/**
	 * Present when the group starts between two key frames: `keyStart` is the preceding closed IDR
	 * key frame decoded to reconstruct the cut picture at `start` into a fresh IDR.
	 */
	smartHead?: { keyStart: number };
	/**
	 * Present when a B-frame group ends with trailing B-frame(s) past the last closed cut:
	 * `endTime` is the presentation timestamp of the last shown picture in this group.
	 */
	smartTail?: { endTime: number; trailingCount: number };
	/**
	 * Source timestamps of disposable non-reference (`nal_ref_idc == 0`) packets to skip before
	 * splicing (e.g. 60fps or VFR bursts on a 30fps timeline).
	 */
	dropTimes?: number[];
	/**
	 * For each output frame in display order, whether the next picture appears. Otherwise the last
	 * shown one stays.
	 */
	advances: boolean[];
}

export interface SpliceStretch {
	itemId: string;
	mediaId: string;
	input: number;
	/** The clip's effects as black and white with a tone curve, when that is all they are. */
	tone?: ToneMap;
	groups: SpliceGroup[];
}

/** Consecutive output frames. Frame 0 is the start of the exported range. */
export interface ExportPiece {
	firstFrame: number;
	frameCount: number;
	/** Copied from this clip's source. Rendered when absent. */
	splice?: SpliceStretch;
	/** Damage-tracking strategy for non-spliced pieces. Regular WebCodecs encode when absent. */
	damage?: DamageMode;
}

export interface SplicePlanInput {
	project: Project;
	media: ReadonlyMap<string, MediaMetadata>;
	/** By media id. Clips of other sources are rendered. */
	sources: ReadonlyMap<string, SpliceSource>;
	startFrame: number;
	totalFrames: number;
	burnSubtitles: boolean;
}

/**
 * Every picture of a group has to be coded, because later ones refer to it. When the source has
 * two for one output frame, the second waits for the next frame. More than this many waiting would
 * be visible against the sound.
 */
const MAX_WAITING_PICTURES = 2;
/** Shorter stretches save less than a separate encoder run around them costs. */
const MIN_SPLICE_FRAMES = 30;
/** Max source pictures from the preceding IDR to decode for a smart head. */
const MAX_SMART_HEAD_DISTANCE = 180;
/** Max trailing B-frames past the last closed cut to close via smart tail intra slices. */
const MAX_SMART_TAIL_FRAMES = 4;

/** A clip that shows its whole source at output size, as recorded, apart from its fades. */
export function isFullFrameClip(
	item: TimelineItem,
	media: MediaMetadata | undefined,
	width: number,
	height: number
): boolean {
	return (
		item.type === 'video' &&
		media !== undefined &&
		media.width === width &&
		media.height === height &&
		unmodifiedVideo({ ...item, fadeIn: 0, fadeOut: 0, effects: undefined }, media)
	);
}

interface BaseClip {
	item: TimelineItem;
	tone: ToneMap | null;
}

/** Finds the clip that a frame shows untouched, or monochrome with a tone curve, under nothing but covers. */
function baseClipFinder({
	project,
	media,
	sources,
	burnSubtitles
}: SplicePlanInput): (frame: number) => BaseClip | null {
	const { width, height, fps } = project.metadata;
	const items = project.timeline?.items ?? [];
	const tracks = project.timeline?.tracks ?? [];
	const ordered = paintOrder(items, tracks).filter(
		(item) => item.type !== 'audio' && (burnSubtitles || item.type !== 'subtitle')
	);
	const activeIndex = new ActiveItemsIndex(ordered);
	const orderByTrack = new Map(tracks.map((track) => [track.id, track.order]));
	const adjustments = collectAdjustmentLayers(items, tracks);
	const transitions = prepareTransitionBlends(
		project.timeline?.transitions ?? [],
		new Map(ordered.map((item) => [item.id, item]))
	);
	const fullFrame = new Set(
		ordered.filter((item) => isFullFrameClip(item, media.get(item.mediaId ?? ''), width, height))
	);
	// Equal effects give the same object, so stretches can be compared.
	const tones = new Map<string, ToneMap | null>();
	const toneFor = (effects: ItemEffect[]): ToneMap | null => {
		const key = JSON.stringify(effects.map(({ id: _id, ...effect }) => effect));
		let tone = tones.get(key);
		if (tone === undefined) {
			tone = toneMapOf(effects);
			tones.set(key, tone);
		}
		return tone;
	};
	return (frame) => {
		if (transitionBlendsAtFrame(transitions, frame).size > 0) return null;
		if (sequenceColorGradeEffectsAtFrame(adjustments, frame).length > 0) return null;
		const masks = activeIndex.masksAt(frame);
		const topMaskIndex =
			masks.length > 0 ? activeIndex.paintIndexOf(masks[masks.length - 1]!.id) : -1;
		const visible = activeIndex.visibleAt(frame);
		let covered = false;
		for (let i = visible.length - 1; i >= 0; i--) {
			const item = visible[i]!;
			if (topMaskIndex >= 0 && topMaskIndex > activeIndex.paintIndexOf(item.id)) return null;
			if (item.type === 'adjustment') continue;
			if (item.isMask) return null;
			const order = orderByTrack.get(item.trackId) ?? 0;
			const effects = effectsForItemAtFrame(item, order, adjustments, frame);
			if (fullFrame.has(item)) {
				const source = sources.get(item.mediaId!);
				if (!source) return null;
				if (visualClipFadeOpacityAtFrame(item, frame, fps) < 1) return null;
				if (effects.length === 0) {
					return source.editable || !covered ? { item, tone: null } : null;
				}
				const tone = toneFor(effects);
				return tone && source.editable && source.closedCuts == null ? { item, tone } : null;
			}
			if (!isPlainItem({ ...item, effects })) return null;
			if (!isSmallCover(item)) return null;
			covered = true;
		}
		return null;
	};
}

/** Every frame where what a frame is made of can change, within the range and sorted. */
function changeFrames({ project, startFrame, totalFrames }: SplicePlanInput): number[] {
	const { fps } = project.metadata;
	const items = project.timeline?.items ?? [];
	const endFrame = startFrame + totalFrames;
	const frames = new Set([startFrame, endFrame]);
	const add = (frame: number): void => {
		if (frame > startFrame && frame < endFrame) frames.add(frame);
	};
	for (const item of items) {
		const end = item.from + item.durationInFrames;
		add(Math.ceil(item.from));
		add(Math.ceil(end));
		if (item.fadeIn) add(Math.ceil(item.from + item.fadeIn * fps));
		if (item.fadeOut) add(Math.floor(end - item.fadeOut * fps) + 1);
	}
	const byId = new Map(items.map((item) => [item.id, item]));
	for (const { window } of prepareTransitionBlends(project.timeline?.transitions ?? [], byId)) {
		add(Math.ceil(window.startFrame));
		add(Math.ceil(window.endFrame));
	}
	return [...frames].sort((left, right) => left - right);
}

interface PlacedGroup extends SpliceGroup {
	firstFrame: number;
}

const CUT_TOLERANCE = 1e-6;

interface ClosedKey {
	time: number;
	/** Index in both decoding and display order (equal at every closed cut). */
	index: number;
}

interface SourceOrder {
	displayTimes: readonly number[];
	/** 1 where splitting before display index `i` (0..length) is a closed cut, or null when all are. */
	closedCut: Uint8Array | null;
	closedKeys: ClosedKey[];
	/**
	 * For reordered streams, 1 at display index `i` when that picture is a strict decode-order
	 * prefix maximum (an I/P anchor that can open a smart-head group). Null when not reordered.
	 */
	anchorStarts: Uint8Array | null;
	/** Display-order disposable non-ref flags (`1` = `nal_ref_idc === 0`), or null. */
	displayNonRef: Uint8Array | null;
}

function hasNear(sorted: readonly number[], value: number): boolean {
	let low = 0;
	let high = sorted.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		const diff = sorted[mid]! - value;
		if (Math.abs(diff) <= CUT_TOLERANCE) return true;
		if (diff < 0) low = mid + 1;
		else high = mid - 1;
	}
	return false;
}

/** Derive display order, closed decode-order cuts, and closed IDR starts from packet timestamps. */
function sourceOrder(source: SpliceSource): SourceOrder {
	const { times, keyframes, closedCuts } = source;
	const count = times.length;
	let reordered = false;
	for (let i = 1; i < count; i++) {
		if (times[i]! < times[i - 1]!) {
			reordered = true;
			break;
		}
	}
	if (!reordered && !closedCuts) {
		const closedKeys: ClosedKey[] = [];
		let index = 0;
		for (const time of keyframes) {
			while (index < count && times[index]! < time - CUT_TOLERANCE) index++;
			if (index < count) closedKeys.push({ time, index });
		}
		return {
			displayTimes: times,
			closedCut: null,
			closedKeys,
			anchorStarts: null,
			displayNonRef: source.nonRef ?? null
		};
	}

	const suffixMin = new Float64Array(count + 1);
	suffixMin[count] = Number.POSITIVE_INFINITY;
	for (let i = count - 1; i >= 0; i--) {
		suffixMin[i] = Math.min(times[i]!, suffixMin[i + 1]!);
	}
	const closedCut = new Uint8Array(count + 1);
	closedCut[0] = 1;
	closedCut[count] = 1;
	const prefixMaxTimes: number[] = [];
	let prefixMax = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < count; i++) {
		const t = times[i]!;
		if (t > prefixMax) {
			prefixMaxTimes.push(t);
			prefixMax = t;
		}
		if (i < count - 1 && prefixMax < suffixMin[i + 1]!) {
			if (!closedCuts || hasNear(closedCuts, suffixMin[i + 1]!)) closedCut[i + 1] = 1;
		}
	}
	const orderIdx = reordered
		? Array.from({ length: count }, (_, idx) => idx).sort((a, b) => times[a]! - times[b]! || a - b)
		: null;
	const displayTimes = orderIdx ? orderIdx.map((idx) => times[idx]!) : times;
	let displayNonRef: Uint8Array | null = null;
	if (source.nonRef) {
		if (orderIdx) {
			displayNonRef = new Uint8Array(count);
			for (let i = 0; i < count; i++) displayNonRef[i] = source.nonRef[orderIdx[i]!]!;
		} else {
			displayNonRef = source.nonRef;
		}
	}
	const anchorStarts = new Uint8Array(count);
	let anchorIdx = 0;
	for (let i = 0; i < count; i++) {
		while (
			anchorIdx < prefixMaxTimes.length &&
			prefixMaxTimes[anchorIdx]! < displayTimes[i]! - CUT_TOLERANCE
		) {
			anchorIdx++;
		}
		if (
			anchorIdx < prefixMaxTimes.length &&
			Math.abs(prefixMaxTimes[anchorIdx]! - displayTimes[i]!) <= CUT_TOLERANCE
		) {
			anchorStarts[i] = 1;
		}
	}
	const closedKeys: ClosedKey[] = [];
	for (let i = 0; i < count; i++) {
		// Open-GOP keyframes have leading frames with smaller timestamps decoded after them.
		if (closedCut[i] === 1 && times[i] === suffixMin[i] && hasNear(keyframes, times[i]!)) {
			closedKeys.push({ time: times[i]!, index: i });
		}
	}
	return { displayTimes, closedCut, closedKeys, anchorStarts, displayNonRef };
}

/**
 * The groups a clip shows between two timeline frames. When a stretch begins mid-GOP on a
 * CABAC source that supports smart heads, opens a smart-head group from the cut picture (or
 * P-anchor on B-frame sources).
 */
function placeGroups(
	item: TimelineItem,
	source: SpliceSource,
	order: SourceOrder,
	from: number,
	to: number,
	fps: number
): PlacedGroup[] {
	const { displayTimes, closedCut, closedKeys, anchorStarts, displayNonRef } = order;
	const canSmartHead = source.canSmartHead ?? source.editable;
	const maxSmartHeadDist = source.maxSmartHeadDistance ?? MAX_SMART_HEAD_DISTANCE;
	const anyFrameSmartHead = Boolean(canSmartHead && source.smartHeadAnyFrame);
	const groups: PlacedGroup[] = [];
	let group: PlacedGroup | null = null;
	let fits = true;
	let lastClosedLength = 0;
	let lastClosedNext = 0;
	let picture = -1; // the display-order picture this frame should show
	let key = -1;
	let next = 0; // the next display-order picture of the group to show
	const finish = (): void => {
		if (!group || !fits) return;
		if (closedCut) {
			if (group.advances.length > lastClosedLength) {
				const trailingPics = next - lastClosedNext;
				if (
					anyFrameSmartHead &&
					next > 0 &&
					next <= displayTimes.length &&
					trailingPics > 0 &&
					trailingPics <= MAX_SMART_TAIL_FRAMES
				) {
					group.smartTail = {
						endTime: displayTimes[next - 1]!,
						trailingCount: trailingPics
					};
					groups.push(group);
					return;
				}
			}
			if (lastClosedLength === 0) return;
			group.advances.length = lastClosedLength;
			groups.push(group);
			return;
		}
		groups.push(group);
	};
	for (let frame = from; frame < to; frame++) {
		// The same rounding as the decoder of a rendered clip.
		const time = frameToSourceSeconds(item, frame, fps) + SAME_TIME;
		while (picture + 1 < displayTimes.length && displayTimes[picture + 1]! <= time) picture++;
		const lastKey = key;
		while (key + 1 < closedKeys.length && closedKeys[key + 1]!.time <= time) key++;
		// At a cut the key frame itself must be due: an older picture is one that was cut away.
		if (key !== lastKey && (frame > from || displayTimes[picture] === closedKeys[key]!.time)) {
			finish();
			const chosen = closedKeys[key]!;
			next = chosen.index;
			if (!closedCut) {
				while (next > 0 && displayTimes[next]! > chosen.time) next--;
			}
			group = { firstFrame: frame, start: chosen.time, advances: [] };
			fits = true;
			lastClosedLength = 0;
			lastClosedNext = next;
		} else if (
			!group &&
			canSmartHead &&
			key >= 0 &&
			picture > closedKeys[key]!.index &&
			picture - closedKeys[key]!.index <= maxSmartHeadDist &&
			(anyFrameSmartHead || !anchorStarts || anchorStarts[picture] === 1)
		) {
			const prevKey = closedKeys[key]!;
			next = picture;
			group = {
				firstFrame: frame,
				start: displayTimes[picture]!,
				smartHead: { keyStart: prevKey.time },
				advances: []
			};
			fits = true;
			lastClosedLength = 0;
			lastClosedNext = next;
		}
		if (!group) continue;
		// When excess source frames fall before `picture` (e.g. 60fps on 30fps or VFR bursts),
		// drop disposable non-reference (`nal_ref_idc == 0`) pictures between `next` and `picture`.
		if (displayNonRef) {
			while (next < picture && displayNonRef[next] === 1) {
				(group.dropTimes ??= []).push(displayTimes[next]!);
				next++;
			}
		}
		const advance = next <= picture;
		if (advance) next++;
		group.advances.push(advance);
		if (picture - next + 1 > MAX_WAITING_PICTURES) fits = false;
		if (fits && (!closedCut || closedCut[next] === 1)) {
			lastClosedLength = group.advances.length;
			lastClosedNext = next;
		}
	}
	finish();
	return groups;
}

/** Groups that follow each other without a frame between them, when there are enough frames. */
function consecutiveRuns(groups: readonly PlacedGroup[]): PlacedGroup[][] {
	const runs: PlacedGroup[][] = [];
	let end = -1;
	for (const group of groups) {
		if (group.firstFrame === end) runs.at(-1)!.push(group);
		else runs.push([group]);
		end = group.firstFrame + group.advances.length;
	}
	return runs.filter((run) => frameCount(run) >= MIN_SPLICE_FRAMES);
}

export function frameCount(groups: readonly SpliceGroup[]): number {
	return groups.reduce((total, group) => total + group.advances.length, 0);
}

/** Pieces that together cover the exported range once, in order. */
export function planSplices(input: SplicePlanInput): ExportPiece[] {
	const { sources, startFrame, totalFrames } = input;
	const { fps } = input.project.metadata;
	const baseAt = baseClipFinder(input);
	const changes = changeFrames(input);
	const stretches: Array<BaseClip & { from: number; to: number }> = [];
	for (let index = 0; index + 1 < changes.length; index++) {
		const from = changes[index]!;
		const to = changes[index + 1]!;
		const base = baseAt(from);
		const end = baseAt(to - 1);
		if (!base || end?.item !== base.item || end.tone !== base.tone) continue;
		const last = stretches.at(-1);
		if (last?.item === base.item && last.tone === base.tone && last.to === from) last.to = to;
		else stretches.push({ ...base, from, to });
	}
	const planned: Array<ExportPiece & { splice: SpliceStretch }> = [];
	const orders = new Map<SpliceSource, SourceOrder>();
	const orderFor = (source: SpliceSource): SourceOrder => {
		let cached = orders.get(source);
		if (!cached) {
			cached = sourceOrder(source);
			orders.set(source, cached);
		}
		return cached;
	};
	for (const { item, tone, from, to } of stretches) {
		const mediaId = item.mediaId!;
		const source = sources.get(mediaId)!;
		for (const run of consecutiveRuns(placeGroups(item, source, orderFor(source), from, to, fps))) {
			const firstFrame = run[0]!.firstFrame - startFrame;
			const groups = run.map(({ start, smartHead, smartTail, dropTimes, advances }) => {
				const group: SpliceGroup = { start, advances };
				if (smartHead) group.smartHead = smartHead;
				if (smartTail) group.smartTail = smartTail;
				if (dropTimes) group.dropTimes = dropTimes;
				return group;
			});
			planned.push({
				firstFrame,
				frameCount: frameCount(groups),
				splice: {
					itemId: item.id,
					mediaId,
					input: source.input,
					tone: tone ?? undefined,
					groups
				}
			});
		}
	}
	planned.sort((left, right) => left.firstFrame - right.firstFrame);

	const pieces: ExportPiece[] = [];
	let covered = 0;
	const renderUntil = (frame: number): void => {
		if (frame > covered) pieces.push({ firstFrame: covered, frameCount: frame - covered });
		covered = Math.max(covered, frame);
	};
	for (const entry of planned) {
		if (entry.firstFrame < covered) continue;
		renderUntil(entry.firstFrame);
		pieces.push(entry);
		covered = entry.firstFrame + entry.frameCount;
	}
	renderUntil(totalFrames);
	return pieces;
}
