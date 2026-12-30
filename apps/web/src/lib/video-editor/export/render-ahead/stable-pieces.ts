/**
 * Content-anchored, worker-count-independent segment boundaries for render-ahead and export.
 *
 * Piece borders come from scene cuts, source key frames (bucketed in source time), and transition
 * boundaries rather than a grid counted from timeline frame 0 or the active worker count. As a
 * result:
 * - Background render-ahead (1-2 workers), Export dialog preflight, and full Export (many workers)
 *   all plan identical segments and hit the piece store cleanly.
 * - Inserting or deleting clips earlier on the timeline shifts later pieces by `delta` without
 *   changing their boundaries or relative fingerprints.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ExportPiece, SpliceGroup, SpliceStretch } from '../splice-plan';
import type { Project, TimelineItem } from '../../project/types';
import { hasVariableSpeed } from '../../timeline/source-time-map';
import { frameToSourceSeconds, paintOrder, prepareTransitionBlends } from '../../media/render-plan';
import { KEY_FRAME_SECONDS, type VideoSegment } from '../../media/render-segments';
import {
	HD_PIXELS,
	WARM_UP_FRAMES,
	WARM_UP_FRAMES_AFTER_COPY,
	WARM_UP_FRAMES_AFTER_CUT,
	type SegmentPlanContext
} from '../../media/segment-plan';

/** Target piece length for encoded video segments (~5 s balances parallelism and edit locality). */
export const STABLE_TARGET_SECONDS = 5;
/** Pieces shorter than this are never split further, and trailing slivers under this merge in. */
const MIN_STABLE_PIECE_SECONDS = 2.5;
/** Any continuous span longer than this is split at content boundaries or span-local intervals. */
const MAX_STABLE_PIECE_SECONDS = 7.5;
/** Source-time bucket size for grouping copied GOPs into stable splice segments. */
const SPLICE_BUCKET_SECONDS = 6;
/** Hard upper duration cap for a single copied segment when timestamps do not advance cleanly. */
const MAX_SPLICE_SEGMENT_SECONDS = 8;
/** Static-hold segments render almost nothing, so fewer longer segments avoid worker startup overhead. */
const STATIC_SEGMENT_SECONDS = 30;
/** Cap encoded segment payload so waiting segments stay bounded in memory on high-bitrate 4K. */
const MAX_SEGMENT_ENCODED_BYTES = 40 * 1024 * 1024;
const PRIMARY_CLIP_TYPES: ReadonlySet<TimelineItem['type']> = new Set([
	'video',
	'image',
	'composition'
]);

export interface PlannedStableSegments {
	segments: VideoSegment[];
	workCosts: number[];
}

interface PreparedClip {
	item: TimelineItem;
	from: number;
	end: number;
	keyframes: readonly number[] | null;
	sourceFps: number;
	pixelWeight: number;
	plainForward: boolean;
}

interface FrameInterval {
	start: number;
	end: number;
}

interface StableAnalysis {
	fps: number;
	startFrame: number;
	maxWarmUp: number;
	outputWeight: number;
	primary: readonly FrameInterval[];
	primaryPrefixMaxEnd: readonly number[];
	primaryEdges: ReadonlySet<number>;
	videos: readonly PreparedClip[];
	videosPrefixMaxEnd: readonly number[];
	transitions: readonly FrameInterval[];
	transitionsPrefixMaxEnd: readonly number[];
}

function upperBound<T>(arr: readonly T[], value: number, keyOf: (item: T) => number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (keyOf(arr[mid]!) < value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function buildPrefixMaxEnd<T>(arr: readonly T[], endOf: (item: T) => number): number[] {
	const out = new Array<number>(arr.length);
	let maxEnd = -Infinity;
	for (let i = 0; i < arr.length; i++) {
		const end = endOf(arr[i]!);
		if (end > maxEnd) maxEnd = end;
		out[i] = maxEnd;
	}
	return out;
}

function sourceFpsOf(item: TimelineItem, media: MediaMetadata | undefined, fps: number): number {
	if (item.sourceFps && item.sourceFps > 0) return item.sourceFps;
	if (media?.fps && media.fps > 0) return media.fps;
	return fps;
}

function cleanKeyframes(raw: readonly number[] | undefined): readonly number[] | null {
	if (!raw || raw.length === 0) return null;
	let sorted = true;
	let valid = 0;
	for (let i = 0; i < raw.length; i++) {
		const value = raw[i]!;
		if (!Number.isFinite(value) || value < 0) continue;
		valid++;
		if (i > 0 && value < raw[i - 1]!) sorted = false;
	}
	if (valid === 0) return null;
	if (sorted && valid === raw.length) return raw;
	return raw.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
}

function lastKeyframeAtOrBefore(keyframes: readonly number[], target: number): number {
	let lo = 0;
	let hi = keyframes.length - 1;
	let found = -1;
	const limit = target + 1e-6;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (keyframes[mid]! <= limit) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}

function keyframeTimelineFrame(clip: PreparedClip, keyframeTime: number, fps: number): number {
	const speed = clip.item.speed ?? 1;
	const sourceStartSec = (clip.item.sourceStart ?? 0) / clip.sourceFps;
	let frame = clip.from + Math.ceil(((keyframeTime - sourceStartSec) / speed) * fps - 1e-7);
	if (frame < clip.from) frame = clip.from;
	if (frame >= clip.end) return -1;
	while (
		frame > clip.from &&
		frameToSourceSeconds(clip.item, frame - 1, fps) >= keyframeTime - 1e-9
	) {
		frame--;
	}
	while (frame < clip.end && frameToSourceSeconds(clip.item, frame, fps) < keyframeTime - 1e-9) {
		frame++;
	}
	return frame < clip.end ? frame : -1;
}

function analyzeForStablePieces(context: SegmentPlanContext): StableAnalysis {
	const { project } = context;
	const fps = project.metadata.fps;
	const startFrame = Math.max(0, Math.floor(context.startFrame ?? 0));
	const width = context.width ?? project.metadata.width;
	const height = context.height ?? project.metadata.height;
	const outputWeight = Math.max(0.25, (width * height) / HD_PIXELS);
	const maxWarmUp = Math.max(0, Math.floor(KEY_FRAME_SECONDS * fps) - 1);

	const mediaById = new Map<string, MediaMetadata>();
	for (const entry of context.media ?? []) mediaById.set(entry.id, entry);

	const ordered = paintOrder(project.timeline?.items ?? [], project.timeline?.tracks ?? []);
	const itemsById = new Map(ordered.map((item) => [item.id, item]));
	const transitions = prepareTransitionBlends(project.timeline?.transitions ?? [], itemsById).map(
		({ window }) => ({
			start: Math.floor(window.startFrame),
			end: Math.ceil(window.endFrame)
		})
	);

	const primary: FrameInterval[] = [];
	const primaryEdges = new Set<number>();
	const videos: PreparedClip[] = [];

	for (const item of ordered) {
		if (item.isMask || !PRIMARY_CLIP_TYPES.has(item.type)) continue;
		const from = Math.ceil(item.from);
		const end = Math.ceil(item.from + item.durationInFrames);
		if (end <= from) continue;
		primary.push({ start: from, end });
		primaryEdges.add(from);
		primaryEdges.add(end);

		if (item.type !== 'video' || !item.mediaId) continue;
		const media = mediaById.get(item.mediaId);
		const srcW = media?.width || item.sourceWidth || width;
		const srcH = media?.height || item.sourceHeight || height;
		const speed = item.speed ?? 1;
		videos.push({
			item,
			from,
			end,
			keyframes: cleanKeyframes(media?.keyframeTimestamps),
			sourceFps: sourceFpsOf(item, media, fps),
			pixelWeight: Math.max(0.1, (srcW * srcH) / HD_PIXELS),
			plainForward: !item.isReversed && !hasVariableSpeed(item) && speed > 0
		});
	}

	primary.sort((a, b) => a.start - b.start);
	// Preserve paint order as the deterministic tie-breaker when two clips start together.
	videos.sort((a, b) => a.from - b.from || b.pixelWeight - a.pixelWeight);
	transitions.sort((a, b) => a.start - b.start);

	return {
		fps,
		startFrame,
		maxWarmUp,
		outputWeight,
		primary,
		primaryPrefixMaxEnd: buildPrefixMaxEnd(primary, (interval) => interval.end),
		primaryEdges,
		videos,
		videosPrefixMaxEnd: buildPrefixMaxEnd(videos, (clip) => clip.end),
		transitions,
		transitionsPrefixMaxEnd: buildPrefixMaxEnd(transitions, (interval) => interval.end)
	};
}

function inAnyInterval(
	intervals: readonly FrameInterval[],
	prefixMaxEnd: readonly number[],
	frame: number
): boolean {
	const stop = upperBound(intervals, frame + 1, (interval) => interval.start);
	for (let i = stop - 1; i >= 0; i--) {
		if (prefixMaxEnd[i]! <= frame) break;
		if (frame < intervals[i]!.end) return true;
	}
	return false;
}

function isSceneCutAt(analysis: StableAnalysis, timelineFrame: number): boolean {
	if (timelineFrame <= 0) return false;
	if (!analysis.primaryEdges.has(timelineFrame)) return false;
	if (
		inAnyInterval(analysis.transitions, analysis.transitionsPrefixMaxEnd, timelineFrame) ||
		inAnyInterval(analysis.transitions, analysis.transitionsPrefixMaxEnd, timelineFrame - 1)
	) {
		return false;
	}
	const stop = upperBound(analysis.primary, timelineFrame, (interval) => interval.start);
	for (let i = stop - 1; i >= 0; i--) {
		if (analysis.primaryPrefixMaxEnd[i]! <= timelineFrame) break;
		if (analysis.primary[i]!.end > timelineFrame) return false;
	}
	return true;
}

function warmUpAt(analysis: StableAnalysis, outputFrame: number, firstInPiece: boolean): number {
	if (outputFrame <= 0) return 0;
	const timelineFrame = analysis.startFrame + outputFrame;
	if (isSceneCutAt(analysis, timelineFrame)) return WARM_UP_FRAMES_AFTER_CUT;
	const desired = firstInPiece ? WARM_UP_FRAMES_AFTER_COPY : WARM_UP_FRAMES;
	return Math.min(outputFrame, desired, analysis.maxWarmUp);
}

function estimateSegmentWork(
	analysis: StableAnalysis,
	firstFrame: number,
	frameCount: number,
	warmUpFrames: number
): number {
	const { startFrame, outputWeight, videos, videosPrefixMaxEnd } = analysis;
	const tStart = startFrame + firstFrame - warmUpFrames;
	const tEnd = startFrame + firstFrame + frameCount;
	let work = (frameCount + warmUpFrames) * outputWeight;
	const stop = upperBound(videos, tEnd, (clip) => clip.from);
	for (let i = stop - 1; i >= 0; i--) {
		if (videosPrefixMaxEnd[i]! <= tStart) break;
		const clip = videos[i]!;
		if (clip.end <= tStart) continue;
		const overlap = Math.min(tEnd, clip.end) - Math.max(tStart, clip.from);
		if (overlap > 0) work += overlap * clip.pixelWeight * 0.7;
	}
	return work;
}

/**
 * Group copied GOPs by source-time buckets so shifting a clip or trimming its start leaves later
 * splice segment boundaries intact.
 */
function cutStableSplice(
	{ firstFrame, splice }: ExportPiece & { splice: SpliceStretch },
	fps: number
): Array<Omit<VideoSegment, 'index'>> {
	const maxFrames = Math.max(1, Math.round(MAX_SPLICE_SEGMENT_SECONDS * fps));
	let totalFrames = 0;
	for (const group of splice.groups) totalFrames += group.advances.length;
	if (totalFrames <= maxFrames) {
		return [{ firstFrame, frameCount: totalFrames, splice }];
	}
	const cuts: Array<{
		firstFrame: number;
		frameCount: number;
		bucket: number;
		groups: SpliceGroup[];
	}> = [];
	let frame = firstFrame;
	for (const group of splice.groups) {
		const bucket = Math.floor((group.start + 1e-4) / SPLICE_BUCKET_SECONDS);
		let current = cuts.at(-1);
		if (!current || current.bucket !== bucket || current.frameCount >= maxFrames) {
			current = { firstFrame: frame, frameCount: 0, bucket, groups: [] };
			cuts.push(current);
		}
		current.groups.push(group);
		current.frameCount += group.advances.length;
		frame += group.advances.length;
	}
	return cuts.map(({ groups, firstFrame: start, frameCount }) => ({
		firstFrame: start,
		frameCount,
		splice: { ...splice, groups }
	}));
}

function maxSpanSecondsFor(bitrate: number | undefined): number {
	if (!bitrate || !Number.isFinite(bitrate) || bitrate <= 0) return MAX_STABLE_PIECE_SECONDS;
	const byBytes = Math.floor((MAX_SEGMENT_ENCODED_BYTES * 8) / bitrate);
	return Math.max(MIN_STABLE_PIECE_SECONDS * 2, Math.min(MAX_STABLE_PIECE_SECONDS, byBytes));
}

/**
 * Pick the single video clip that anchors keyframe cuts inside a scene span: largest pixel weight
 * (e.g. 4K or 1440p screen recording before a 300p camera bubble), breaking ties by lowest
 * covering paint order.
 */
function anchorVideosForScene(
	analysis: StableAnalysis,
	tSceneStart: number,
	tSceneEnd: number
): PreparedClip[] {
	const overlapping: PreparedClip[] = [];
	const stop = upperBound(analysis.videos, tSceneEnd, (clip) => clip.from);
	for (let i = stop - 1; i >= 0; i--) {
		if (analysis.videosPrefixMaxEnd[i]! <= tSceneStart) break;
		const clip = analysis.videos[i]!;
		if (clip.plainForward && clip.keyframes && clip.end > tSceneStart) overlapping.push(clip);
	}
	if (overlapping.length <= 1) return overlapping;
	// Keep clips that are not completely covered in time by an equal-or-heavier earlier anchor.
	const anchors: PreparedClip[] = [];
	const byPriority = [...overlapping].sort(
		(a, b) => b.pixelWeight - a.pixelWeight || a.from - b.from || b.end - b.from - (a.end - a.from)
	);
	for (const candidate of byPriority) {
		const covered = anchors.some(
			(existing) => existing.from <= candidate.from && existing.end >= candidate.end
		);
		if (!covered) anchors.push(candidate);
	}
	anchors.sort((a, b) => a.from - b.from);
	return anchors;
}

/**
 * Collect content-anchored interior cuts inside a scene `[tSceneStart, tSceneEnd)` without
 * referencing timeline frame 0 or worker count.
 */
function subdivideScene(
	analysis: StableAnalysis,
	tSceneStart: number,
	tSceneEnd: number,
	maxPieceSeconds: number
): number[] {
	const { fps, maxWarmUp, transitions } = analysis;
	const sceneSeconds = (tSceneEnd - tSceneStart) / fps;
	if (sceneSeconds <= maxPieceSeconds) return [];

	const midWarmUp = Math.min(WARM_UP_FRAMES, maxWarmUp);
	const minFrames = Math.max(1, Math.round(MIN_STABLE_PIECE_SECONDS * fps));
	const maxFrames = Math.max(minFrames * 2, Math.round(maxPieceSeconds * fps));
	const targetFrames = Math.max(minFrames, Math.round(STABLE_TARGET_SECONDS * fps));

	// 1. Source-time-bucketed keyframes from anchor video clips (invariant to clip shifts & front trims).
	const rawCuts = new Set<number>();
	const anchors = anchorVideosForScene(analysis, tSceneStart, tSceneEnd);
	for (const clip of anchors) {
		if (!clip.keyframes) continue;
		const speed = clip.item.speed ?? 1;
		const bucketSec = STABLE_TARGET_SECONDS * speed;
		const segStart = Math.max(tSceneStart, clip.from);
		const segEnd = Math.min(tSceneEnd, clip.end);
		const minSrc = frameToSourceSeconds(clip.item, Math.max(clip.from, segStart - midWarmUp), fps);
		const maxSrc = frameToSourceSeconds(clip.item, Math.max(clip.from, segEnd - 1), fps);
		let idx = Math.max(0, lastKeyframeAtOrBefore(clip.keyframes, minSrc));
		let lastBucket = Math.floor((minSrc + 1e-6) / bucketSec);
		for (; idx < clip.keyframes.length; idx++) {
			const kf = clip.keyframes[idx]!;
			if (kf > maxSrc + 1e-6) break;
			if (kf < minSrc - 1e-6) continue;
			const bucket = Math.floor((kf + 1e-6) / bucketSec);
			if (bucket <= lastBucket) continue;
			lastBucket = bucket;
			const tK = keyframeTimelineFrame(clip, kf, fps);
			if (tK <= clip.from || tK < 0) continue;
			const cutFrame = tK + midWarmUp;
			if (
				cutFrame <= tSceneStart + minFrames ||
				cutFrame >= tSceneEnd - minFrames ||
				inAnyInterval(transitions, analysis.transitionsPrefixMaxEnd, cutFrame) ||
				inAnyInterval(transitions, analysis.transitionsPrefixMaxEnd, cutFrame - 1)
			) {
				continue;
			}
			rawCuts.add(cutFrame);
		}
	}

	// 2. Transition exit boundaries inside the scene (anchors photo slideshows and short-clip chains).
	const transitionCuts: number[] = [];
	for (const tr of transitions) {
		if (tr.end > tSceneStart + minFrames && tr.end < tSceneEnd - minFrames) {
			transitionCuts.push(tr.end);
		}
	}

	// Merge video keyframe cuts first, preserving minimum spacing without greedy left-to-right drift
	// across unrelated clips.
	const sortedKf = [...rawCuts].sort((a, b) => a - b);
	const chosen: number[] = [];
	let prev = tSceneStart;
	for (const cut of sortedKf) {
		if (cut - prev >= minFrames && tSceneEnd - cut >= minFrames) {
			chosen.push(cut);
			prev = cut;
		}
	}

	// Fill any remaining span wider than maxFrames using transition boundaries first, then
	// span-local intervals anchored to the span start (never timeline frame 0).
	const points = [tSceneStart, ...chosen, tSceneEnd];
	const finalCuts: number[] = [];
	for (let i = 0; i + 1 < points.length; i++) {
		const spanStart = points[i]!;
		const spanEnd = points[i + 1]!;
		if (i > 0) finalCuts.push(spanStart);
		if (spanEnd - spanStart <= maxFrames) continue;

		// Check transition boundaries strictly inside this over-long span.
		const innerTransitions = transitionCuts.filter(
			(frame) => frame > spanStart + minFrames && frame < spanEnd - minFrames
		);
		const subAnchors = [spanStart];
		for (const trEnd of innerTransitions) {
			if (trEnd - subAnchors.at(-1)! >= minFrames && spanEnd - trEnd >= minFrames) {
				subAnchors.push(trEnd);
			}
		}
		subAnchors.push(spanEnd);

		for (let j = 0; j + 1 < subAnchors.length; j++) {
			const subStart = subAnchors[j]!;
			const subEnd = subAnchors[j + 1]!;
			if (j > 0) finalCuts.push(subStart);
			let cursor = subStart;
			while (subEnd - cursor > maxFrames) {
				const next = cursor + targetFrames;
				if (subEnd - next < minFrames) break;
				finalCuts.push(next);
				cursor = next;
			}
		}
	}

	return finalCuts;
}

/**
 * Plan content-anchored, shift-invariant, worker-independent video segments covering every piece
 * once in order.
 */
export function planStableVideoSegments(
	pieces: readonly ExportPiece[],
	fps: number,
	context?: SegmentPlanContext
): PlannedStableSegments {
	const segments: VideoSegment[] = [];
	const workCosts: number[] = [];

	if (!context) {
		const targetFrames = Math.max(1, Math.round(STABLE_TARGET_SECONDS * fps));
		const minFrames = Math.max(1, Math.round(MIN_STABLE_PIECE_SECONDS * fps));
		const maxStaticFrames = Math.max(1, Math.round(STATIC_SEGMENT_SECONDS * fps));
		const maxWarmUp = Math.max(0, Math.floor(KEY_FRAME_SECONDS * fps) - 1);
		for (const piece of pieces) {
			if (piece.frameCount <= 0) continue;
			if (piece.splice) {
				for (const slice of cutStableSplice({ ...piece, splice: piece.splice }, fps)) {
					segments.push({ index: segments.length, ...slice });
					workCosts.push(slice.frameCount * 0.1);
				}
				continue;
			}
			if (piece.damage === 'static') {
				const end = piece.firstFrame + piece.frameCount;
				for (let firstFrame = piece.firstFrame; firstFrame < end;) {
					let next = Math.min(end, firstFrame + maxStaticFrames);
					if (end - next < minFrames) next = end;
					const frameCount = next - firstFrame;
					segments.push({
						index: segments.length,
						firstFrame,
						frameCount,
						damage: 'static',
						warmUpFrames: 0
					});
					workCosts.push(frameCount * 0.05);
					firstFrame = next;
				}
				continue;
			}
			const end = piece.firstFrame + piece.frameCount;
			let firstFrame = piece.firstFrame;
			for (let cut = 1; firstFrame < end; cut++) {
				let next = firstFrame + targetFrames;
				if (end - next < minFrames) next = end;
				const warmUp =
					piece.damage === 'partial'
						? 0
						: Math.min(
								firstFrame,
								maxWarmUp,
								cut === 1 ? WARM_UP_FRAMES_AFTER_COPY : WARM_UP_FRAMES
							);
				const frameCount = next - firstFrame;
				const segment: VideoSegment = {
					index: segments.length,
					firstFrame,
					frameCount,
					warmUpFrames: warmUp
				};
				if (piece.damage) segment.damage = piece.damage;
				segments.push(segment);
				workCosts.push(frameCount + warmUp);
				firstFrame = next;
			}
		}
		return { segments, workCosts };
	}

	const analysis = analyzeForStablePieces(context);
	const maxPieceSeconds = maxSpanSecondsFor(context.bitrate);
	const maxStaticFrames = Math.max(1, Math.round(STATIC_SEGMENT_SECONDS * fps));
	const minStaticFrames = Math.max(1, Math.round(MIN_STABLE_PIECE_SECONDS * fps));
	const sortedPrimaryEdges = [...analysis.primaryEdges].sort((a, b) => a - b);

	for (const piece of pieces) {
		if (piece.frameCount <= 0) continue;
		if (piece.splice) {
			for (const slice of cutStableSplice({ ...piece, splice: piece.splice }, fps)) {
				segments.push({ index: segments.length, ...slice });
				workCosts.push(slice.frameCount * 0.1);
			}
			continue;
		}
		if (piece.damage === 'static') {
			const end = piece.firstFrame + piece.frameCount;
			for (let firstFrame = piece.firstFrame; firstFrame < end;) {
				let next = Math.min(end, firstFrame + maxStaticFrames);
				if (end - next < minStaticFrames) next = end;
				const frameCount = next - firstFrame;
				segments.push({
					index: segments.length,
					firstFrame,
					frameCount,
					damage: 'static',
					warmUpFrames: 0
				});
				workCosts.push(frameCount * 0.05);
				firstFrame = next;
			}
			continue;
		}

		const tPieceStart = analysis.startFrame + piece.firstFrame;
		const tPieceEnd = tPieceStart + piece.frameCount;

		// Split at every hard scene cut strictly inside the piece.
		const sceneBoundaries = [tPieceStart];
		let edgeIdx = upperBound(sortedPrimaryEdges, tPieceStart + 1, (edge) => edge);
		for (; edgeIdx < sortedPrimaryEdges.length; edgeIdx++) {
			const edge = sortedPrimaryEdges[edgeIdx]!;
			if (edge >= tPieceEnd) break;
			if (isSceneCutAt(analysis, edge)) sceneBoundaries.push(edge);
		}
		sceneBoundaries.push(tPieceEnd);

		for (let s = 0; s + 1 < sceneBoundaries.length; s++) {
			const tSceneStart = sceneBoundaries[s]!;
			const tSceneEnd = sceneBoundaries[s + 1]!;
			const interior = subdivideScene(analysis, tSceneStart, tSceneEnd, maxPieceSeconds);
			const cuts = [tSceneStart, ...interior, tSceneEnd];
			for (let c = 0; c + 1 < cuts.length; c++) {
				const tFrom = cuts[c]!;
				const tTo = cuts[c + 1]!;
				const firstFrame = tFrom - analysis.startFrame;
				const frameCount = tTo - tFrom;
				const firstInPiece = s === 0 && c === 0;
				const warmUpFrames =
					piece.damage === 'partial' ? 0 : warmUpAt(analysis, firstFrame, firstInPiece);
				const segment: VideoSegment = {
					index: segments.length,
					firstFrame,
					frameCount,
					warmUpFrames
				};
				if (piece.damage) segment.damage = piece.damage;
				segments.push(segment);
				workCosts.push(estimateSegmentWork(analysis, firstFrame, frameCount, warmUpFrames));
			}
		}
	}

	return { segments, workCosts };
}
