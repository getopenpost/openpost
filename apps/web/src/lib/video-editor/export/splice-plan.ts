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
import { transitionPresentation } from '../media/canvas-stack-compositor';
import { isPlainItem, isSmallCover } from '../media/picture-layers';
import {
	frameToSourceSeconds,
	SAME_TIME,
	isVisibleAtFrame,
	paintOrder,
	prepareTransitionBlends,
	transitionBlendsAtFrame
} from '../media/render-plan';
import { colorGradeOf, type ColorGradeSpec } from './avc/affine-grade';
import type { ToneMap } from './avc/tone-map';
import { unmodifiedVideo } from './instant-plan';

export interface SpliceSource {
	/** The stream's place among the joiner's inputs. */
	input: number;
	/** Whether its pictures can be changed. Otherwise they can only be copied as they are. */
	editable: boolean;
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
	 * Present for 1..4 boundary B-frames (leading before a P-anchor or trailing after the last
	 * closed cut) decoded from `keyStart` and emitted as standalone CABAC IDRs.
	 */
	smartBoundary?: { keyStart: number; targetTimes: number[] };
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

/** One participant in a WASM-spliced linear fade or crossfade window. */
export interface SpliceFadeParticipant {
	mediaId: string;
	input: number;
	/** Preceding keyframe time to start WASM decoding from. */
	keyStart: number;
	/** Requested source seconds for each frame in the fade window. */
	sourceTimes: number[];
	tone?: ToneMap;
	color?: ColorGradeSpec;
}

/** A fade-in/out or linear crossfade spliced directly in WASM without WebCodecs rendering. */
export interface SpliceFade {
	kind: 'crossfade' | 'clip-fade';
	outgoing: SpliceFadeParticipant;
	incoming?: SpliceFadeParticipant;
	/** Transition progress (0..1) for `crossfade`, or clip opacity (0..1) for `clip-fade`. */
	values: number[];
}

export interface SpliceStretch {
	itemId: string;
	mediaId: string;
	input: number;
	/** The clip's effects as black and white with a tone curve, when that is all they are. */
	tone?: ToneMap;
	/** Static per-pixel color grade transcoded closed-loop reusing source motion. */
	color?: ColorGradeSpec;
	groups: SpliceGroup[];
	/** Present when this piece is a WASM-spliced fade or crossfade (`groups` is empty). */
	fade?: SpliceFade;
}

/** Consecutive output frames. Frame 0 is the start of the exported range. */
export interface ExportPiece {
	firstFrame: number;
	frameCount: number;
	/** Copied from this clip's source. Rendered when absent. */
	splice?: SpliceStretch;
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
/** Max boundary B-frames (leading before a P-anchor or trailing after last closed cut) to decode in WASM. */
const MAX_SMART_B_BOUNDARY = 4;
/** Max frames of a linear fade or crossfade window handled directly in WASM. */
const MAX_SPLICE_FADE_FRAMES = 90;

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
	color: ColorGradeSpec | null;
}

/** Finds the clip that a frame shows untouched, or with a supported color grade, under nothing but covers. */
function baseClipFinder({
	project,
	media,
	sources,
	burnSubtitles
}: SplicePlanInput): (frame: number) => BaseClip | null {
	const { width, height, fps } = project.metadata;
	const items = project.timeline?.items ?? [];
	const tracks = project.timeline?.tracks ?? [];
	const topFirst = paintOrder(items, tracks)
		.filter((item) => item.type !== 'audio' && (burnSubtitles || item.type !== 'subtitle'))
		.reverse();
	const orderByTrack = new Map(tracks.map((track) => [track.id, track.order]));
	const adjustments = collectAdjustmentLayers(items, tracks);
	const transitions = prepareTransitionBlends(
		project.timeline?.transitions ?? [],
		new Map(topFirst.map((item) => [item.id, item]))
	);
	const fullFrame = new Set(
		topFirst.filter((item) => isFullFrameClip(item, media.get(item.mediaId ?? ''), width, height))
	);
	// Equal effects give the same object, so stretches can be compared.
	const grades = new Map<string, ColorGradeSpec | null>();
	const gradeFor = (effects: ItemEffect[]): ColorGradeSpec | null => {
		const key = JSON.stringify(effects.map(({ id: _id, ...effect }) => effect));
		let grade = grades.get(key);
		if (grade === undefined) {
			grade = colorGradeOf(effects);
			grades.set(key, grade);
		}
		return grade;
	};
	return (frame) => {
		if (transitionBlendsAtFrame(transitions, frame).size > 0) return null;
		if (sequenceColorGradeEffectsAtFrame(adjustments, frame).length > 0) return null;
		let covered = false;
		for (const item of topFirst) {
			if (item.type === 'adjustment' || !isVisibleAtFrame(item, frame)) continue;
			if (item.isMask) return null;
			const order = orderByTrack.get(item.trackId) ?? 0;
			const effects = effectsForItemAtFrame(item, order, adjustments, frame);
			if (fullFrame.has(item)) {
				const source = sources.get(item.mediaId!);
				if (!source) return null;
				if (visualClipFadeOpacityAtFrame(item, frame, fps) < 1) return null;
				if (effects.length === 0) {
					return source.editable || !covered ? { item, tone: null, color: null } : null;
				}
				const grade = gradeFor(effects);
				if (!grade) return null;
				if (grade.mode === 'monochrome') {
					return source.editable && source.closedCuts == null
						? { item, tone: grade.tone!, color: null }
						: null;
				}
				return source.editable && source.closedCuts == null
					? { item, tone: null, color: grade }
					: null;
			}
			if (!isPlainItem({ ...item, effects })) return null;
			if (!isSmallCover(item, width, height)) return null;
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
 * CABAC-editable source, opens a smart-head group from the cut picture (or earliest P-anchor for
 * B-frame sources, with 1..4 boundary B-frames handled via `smartBoundary`).
 */
function placeGroups(
	item: TimelineItem,
	source: SpliceSource,
	from: number,
	to: number,
	fps: number
): PlacedGroup[] {
	const { displayTimes, closedCut, closedKeys, anchorStarts, displayNonRef } = sourceOrder(source);
	const canSmartHead = source.editable;
	const canSmartBoundary = source.editable;
	const groups: PlacedGroup[] = [];
	let group: PlacedGroup | null = null;
	let groupKeyIndex = -1;
	let fits = true;
	let lastClosedLength = 0;
	let lastClosedNext = 0;
	let picture = -1; // the display-order picture this frame should show
	let key = -1;
	let next = 0; // the next display-order picture of the group to show
	const finish = (): void => {
		if (!group || !fits) return;
		if (closedCut) {
			if (lastClosedLength === 0) return;
			const trailing = group.advances.slice(lastClosedLength);
			group.advances.length = lastClosedLength;
			groups.push(group);
			if (
				trailing.length > 0 &&
				trailing.length <= MAX_SMART_B_BOUNDARY &&
				trailing.every(Boolean) &&
				canSmartBoundary &&
				groupKeyIndex >= 0
			) {
				const keyStart = group.smartHead?.keyStart ?? group.start;
				const endPic = lastClosedNext + trailing.length;
				if (endPic <= displayTimes.length && endPic - groupKeyIndex <= MAX_SMART_HEAD_DISTANCE) {
					const targetTimes: number[] = [];
					for (let i = lastClosedNext; i < endPic; i++) targetTimes.push(displayTimes[i]!);
					groups.push({
						firstFrame: group.firstFrame + lastClosedLength,
						start: targetTimes[0]!,
						smartBoundary: { keyStart, targetTimes },
						advances: trailing
					});
				}
			}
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
			groupKeyIndex = chosen.index;
			fits = true;
			lastClosedLength = 0;
			lastClosedNext = next;
		} else if (
			!group &&
			canSmartHead &&
			key >= 0 &&
			picture > closedKeys[key]!.index &&
			picture - closedKeys[key]!.index <= MAX_SMART_HEAD_DISTANCE &&
			(!anchorStarts || anchorStarts[picture] === 1)
		) {
			const prevKey = closedKeys[key]!;
			next = picture;
			group = {
				firstFrame: frame,
				start: displayTimes[picture]!,
				smartHead: { keyStart: prevKey.time },
				advances: []
			};
			groupKeyIndex = prevKey.index;
			fits = true;
			lastClosedLength = 0;
			lastClosedNext = next;
		} else if (
			!group &&
			canSmartBoundary &&
			anchorStarts &&
			key >= 0 &&
			picture > closedKeys[key]!.index &&
			picture - closedKeys[key]!.index <= MAX_SMART_HEAD_DISTANCE &&
			anchorStarts[picture] === 0
		) {
			// Check if 1..4 leading B-frames sit right before an anchor that can open a smart head.
			let anchor = picture + 1;
			while (
				anchor < displayTimes.length &&
				anchor - picture <= MAX_SMART_B_BOUNDARY &&
				anchorStarts[anchor] === 0
			) {
				anchor++;
			}
			const lead = anchor - picture;
			if (
				anchor < displayTimes.length &&
				lead <= MAX_SMART_B_BOUNDARY &&
				anchorStarts[anchor] === 1 &&
				frame + lead < to &&
				anchor - closedKeys[key]!.index <= MAX_SMART_HEAD_DISTANCE
			) {
				const targetTimes: number[] = [];
				let ok = true;
				for (let step = 0; step < lead; step++) {
					const t = frameToSourceSeconds(item, frame + step, fps) + SAME_TIME;
					let p = picture;
					while (p + 1 < displayTimes.length && displayTimes[p + 1]! <= t) p++;
					if (p !== picture + step) {
						ok = false;
						break;
					}
					targetTimes.push(displayTimes[p]!);
				}
				if (ok) {
					groups.push({
						firstFrame: frame,
						start: targetTimes[0]!,
						smartBoundary: { keyStart: closedKeys[key]!.time, targetTimes },
						advances: Array.from({ length: lead }, () => true)
					});
					picture = anchor - 1;
					frame += lead - 1;
					continue;
				}
			}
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

/**
 * Build a `SpliceFade` for an interval `[from, to)` when it is purely a linear `'fade'`
 * crossfade between two editable IPPP clips or a clip fade to/from black, with nothing on top.
 */
function fadeWindowBuilder({
	project,
	media,
	sources,
	burnSubtitles
}: SplicePlanInput): (from: number, to: number) => { itemId: string; fade: SpliceFade } | null {
	const { width, height, fps, backgroundColor } = project.metadata;
	const blackBg = !backgroundColor || backgroundColor.toLowerCase() === '#000000';
	const items = project.timeline?.items ?? [];
	const tracks = project.timeline?.tracks ?? [];
	const topFirst = paintOrder(items, tracks)
		.filter((item) => item.type !== 'audio' && (burnSubtitles || item.type !== 'subtitle'))
		.reverse();
	const orderByTrack = new Map(tracks.map((track) => [track.id, track.order]));
	const adjustments = collectAdjustmentLayers(items, tracks);
	const transitions = prepareTransitionBlends(
		project.timeline?.transitions ?? [],
		new Map(topFirst.map((item) => [item.id, item]))
	);
	const fullFrame = new Set(
		topFirst.filter((item) => isFullFrameClip(item, media.get(item.mediaId ?? ''), width, height))
	);
	const grades = new Map<string, ColorGradeSpec | null>();
	const gradeFor = (effects: ItemEffect[]): ColorGradeSpec | null => {
		const key = JSON.stringify(effects.map(({ id: _id, ...effect }) => effect));
		let grade = grades.get(key);
		if (grade === undefined) {
			grade = colorGradeOf(effects);
			grades.set(key, grade);
		}
		return grade;
	};

	const findKeyStart = (source: SpliceSource, firstTime: number): number | null => {
		const order = sourceOrder(source);
		if (order.closedCut !== null) return null; // Non-reordered IPPP only for WASM transition decode.
		let pic = 0;
		const limit = firstTime + SAME_TIME;
		while (pic + 1 < order.displayTimes.length && order.displayTimes[pic + 1]! <= limit) pic++;
		let keyIdx = -1;
		for (let k = 0; k < order.closedKeys.length; k++) {
			if (order.closedKeys[k]!.time <= limit) keyIdx = k;
			else break;
		}
		if (keyIdx < 0) return null;
		const key = order.closedKeys[keyIdx]!;
		if (pic - key.index > MAX_SMART_HEAD_DISTANCE) return null;
		return key.time;
	};

	const participantFor = (
		item: TimelineItem,
		from: number,
		to: number
	): SpliceFadeParticipant | null => {
		if (!fullFrame.has(item) || !item.mediaId) return null;
		const source = sources.get(item.mediaId);
		if (!source || !source.editable || source.closedCuts != null) return null;
		const order = orderByTrack.get(item.trackId) ?? 0;
		const firstEffects = effectsForItemAtFrame(item, order, adjustments, from);
		const lastEffects = effectsForItemAtFrame(item, order, adjustments, to - 1);
		if (firstEffects.length !== lastEffects.length) return null;
		let tone: ToneMap | undefined;
		let color: ColorGradeSpec | undefined;
		if (firstEffects.length > 0) {
			const grade = gradeFor(firstEffects);
			if (!grade) return null;
			if (grade.mode === 'monochrome') tone = grade.tone;
			else color = grade;
		}
		const sourceTimes: number[] = [];
		for (let f = from; f < to; f++) {
			sourceTimes.push(frameToSourceSeconds(item, f, fps));
		}
		const keyStart = findKeyStart(source, sourceTimes[0]!);
		if (keyStart === null) return null;
		return {
			mediaId: item.mediaId,
			input: source.input,
			keyStart,
			sourceTimes,
			...(tone ? { tone } : {}),
			...(color ? { color } : {})
		};
	};

	return (from, to) => {
		const count = to - from;
		if (count <= 0 || count > MAX_SPLICE_FADE_FRAMES) return null;
		if (sequenceColorGradeEffectsAtFrame(adjustments, from).length > 0) return null;
		if (sequenceColorGradeEffectsAtFrame(adjustments, to - 1).length > 0) return null;

		const blendsAtStart = transitionBlendsAtFrame(transitions, from);
		if (blendsAtStart.size > 0) {
			const unique = new Set(blendsAtStart.values());
			if (unique.size !== 1) return null;
			const blend = [...unique][0]!;
			if (transitionPresentation(blend.transition) !== 'fade') return null;
			// Confirm the window holds only the two participants and nothing else.
			const participants = new Set([blend.outgoingId, blend.incomingId]);
			for (const item of topFirst) {
				if (item.type === 'adjustment') continue;
				if (!isVisibleAtFrame(item, from) && !isVisibleAtFrame(item, to - 1)) continue;
				if (item.isMask || !participants.has(item.id)) return null;
			}
			const outItem = topFirst.find((item) => item.id === blend.outgoingId);
			const inItem = topFirst.find((item) => item.id === blend.incomingId);
			if (!outItem || !inItem) return null;
			if (
				visualClipFadeOpacityAtFrame(outItem, from, fps) < 1 ||
				visualClipFadeOpacityAtFrame(outItem, to - 1, fps) < 1 ||
				visualClipFadeOpacityAtFrame(inItem, from, fps) < 1 ||
				visualClipFadeOpacityAtFrame(inItem, to - 1, fps) < 1
			) {
				return null;
			}
			const outgoing = participantFor(outItem, from, to);
			const incoming = participantFor(inItem, from, to);
			if (!outgoing || !incoming) return null;
			const values: number[] = [];
			for (let f = from; f < to; f++) {
				const b = transitionBlendsAtFrame(transitions, f).get(blend.outgoingId);
				if (!b || b.transition.id !== blend.transition.id) return null;
				values.push(b.progress);
			}
			return {
				itemId: outItem.id,
				fade: { kind: 'crossfade', outgoing, incoming, values }
			};
		}

		// Clip fade-in/out against black background with nothing else visible.
		if (!blackBg) return null;
		let clip: TimelineItem | null = null;
		for (const item of topFirst) {
			if (item.type === 'adjustment') continue;
			if (!isVisibleAtFrame(item, from) && !isVisibleAtFrame(item, to - 1)) continue;
			if (item.isMask || clip !== null) return null;
			clip = item;
		}
		if (!clip) return null;
		const opStart = visualClipFadeOpacityAtFrame(clip, from, fps);
		const opEnd = visualClipFadeOpacityAtFrame(clip, to - 1, fps);
		if (opStart >= 1 && opEnd >= 1) return null;
		const outgoing = participantFor(clip, from, to);
		if (!outgoing) return null;
		const values: number[] = [];
		for (let f = from; f < to; f++) {
			values.push(visualClipFadeOpacityAtFrame(clip, f, fps));
		}
		return {
			itemId: clip.id,
			fade: { kind: 'clip-fade', outgoing, values }
		};
	};
}

/** Pieces that together cover the exported range once, in order. */
export function planSplices(input: SplicePlanInput): ExportPiece[] {
	const { sources, startFrame, totalFrames } = input;
	const { fps } = input.project.metadata;
	const baseAt = baseClipFinder(input);
	const fadeFor = fadeWindowBuilder(input);
	const changes = changeFrames(input);
	const stretches: Array<BaseClip & { from: number; to: number }> = [];
	const fades: Array<{ from: number; to: number; itemId: string; fade: SpliceFade }> = [];
	for (let index = 0; index + 1 < changes.length; index++) {
		const from = changes[index]!;
		const to = changes[index + 1]!;
		const base = baseAt(from);
		const end = baseAt(to - 1);
		if (!base || end?.item !== base.item || end.tone !== base.tone || end.color !== base.color) {
			const builtFade = fadeFor(from, to);
			if (builtFade) {
				const lastFade = fades.at(-1);
				if (
					lastFade &&
					lastFade.to === from &&
					lastFade.itemId === builtFade.itemId &&
					lastFade.fade.kind === builtFade.fade.kind &&
					lastFade.fade.outgoing.mediaId === builtFade.fade.outgoing.mediaId &&
					lastFade.fade.outgoing.tone === builtFade.fade.outgoing.tone &&
					lastFade.fade.outgoing.color === builtFade.fade.outgoing.color &&
					lastFade.fade.incoming?.mediaId === builtFade.fade.incoming?.mediaId &&
					lastFade.fade.incoming?.tone === builtFade.fade.incoming?.tone &&
					lastFade.fade.incoming?.color === builtFade.fade.incoming?.color &&
					lastFade.fade.values.length + builtFade.fade.values.length <= MAX_SPLICE_FADE_FRAMES
				) {
					lastFade.to = to;
					lastFade.fade.outgoing.sourceTimes.push(...builtFade.fade.outgoing.sourceTimes);
					if (lastFade.fade.incoming && builtFade.fade.incoming) {
						lastFade.fade.incoming.sourceTimes.push(...builtFade.fade.incoming.sourceTimes);
					}
					lastFade.fade.values.push(...builtFade.fade.values);
				} else {
					fades.push({ from, to, ...builtFade });
				}
			}
			continue;
		}
		const last = stretches.at(-1);
		if (
			last?.item === base.item &&
			last.tone === base.tone &&
			last.color === base.color &&
			last.to === from
		)
			last.to = to;
		else stretches.push({ ...base, from, to });
	}
	const planned: Array<ExportPiece & { splice: SpliceStretch }> = [];
	for (const { item, tone, color, from, to } of stretches) {
		const mediaId = item.mediaId!;
		const source = sources.get(mediaId)!;
		for (const run of consecutiveRuns(placeGroups(item, source, from, to, fps))) {
			const firstFrame = run[0]!.firstFrame - startFrame;
			const groups = run.map(({ start, smartHead, smartBoundary, dropTimes, advances }) => ({
				start,
				...(smartHead ? { smartHead } : {}),
				...(smartBoundary ? { smartBoundary } : {}),
				...(dropTimes ? { dropTimes } : {}),
				advances
			}));
			planned.push({
				firstFrame,
				frameCount: frameCount(groups),
				splice: {
					itemId: item.id,
					mediaId,
					input: source.input,
					tone: tone ?? undefined,
					color: color ?? undefined,
					groups
				}
			});
		}
	}
	for (const { from, to, itemId, fade } of fades) {
		planned.push({
			firstFrame: from - startFrame,
			frameCount: to - from,
			splice: {
				itemId,
				mediaId: fade.outgoing.mediaId,
				input: fade.outgoing.input,
				groups: [],
				fade
			}
		});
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
