/**
 * Picks encoded segment boundaries that avoid redundant decoding and balance worker finish times.
 *
 * Starting a segment between source key frames forces its decoder to decode from the preceding key
 * frame and discard those frames. Placing boundaries at clip cuts or aligned to source key frames
 * (accounting for encoder warm-up frames) eliminates that seek waste while keeping segment lengths
 * sensible and the finish balanced.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ExportPiece } from '../export/splice-plan';
import type { DamageMode } from '../export/static-plan';
import type { Project, TimelineItem } from '../project/types';
import { hasVariableSpeed } from '../timeline/source-time-map';
import { frameToSourceSeconds, paintOrder, prepareTransitionBlends } from './render-plan';

/** Pixel count of 1080p, used to weight multi-layer decoding and estimate worker memory. */
export const HD_PIXELS = 1920 * 1080;

/**
 * Encoder warm-up frames before a mid-clip join so rate control settles before the kept key frame.
 */
export const WARM_UP_FRAMES = 15;
/** Warm-up frames when rendering resumes mid-clip after copied source pictures. */
export const WARM_UP_FRAMES_AFTER_COPY = 3;
/**
 * After a hard cut between clips the first frame is a new scene with nothing prior to match.
 * Measured OpenH264 PSNR over the first 20 frames shows no quality dip at 0, and 0 avoids opening
 * and seek-decoding the previous clip's last GOP.
 */
export const WARM_UP_FRAMES_AFTER_CUT = 0;

const MIN_SEGMENT_SECONDS = 3;
/** Target minimum frame count so high-fps exports (60 fps) do not double work per segment. */
const MIN_SEGMENT_FRAMES = 90;
const DEFAULT_MAX_SEGMENT_SECONDS = 10;
const MAX_CONTIGUOUS_RUN_SECONDS = 30;
/** Cap encoded segment payload so waiting segments stay bounded in memory even on long videos. */
const MAX_SEGMENT_ENCODED_BYTES = 40 * 1024 * 1024;
const MIN_REST_SECONDS = 1;
/** Ignore keyframe gaps larger than this so sparse or truncated metadata falls back smoothly. */
const MAX_TRUSTED_KEYFRAME_GAP_SECONDS = 15;
const UNKNOWN_GOP_FALLBACK_SECONDS = 2;
/** Keep dense intra-only keyframe lists from creating thousands of redundant DP candidates. */
const MIN_KEYFRAME_CANDIDATE_SPACING_SECONDS = 0.45;
const ONE_WAVE_THRESHOLD_SECONDS_PER_WORKER = 8;
const TAIL_ZONE_FRACTION = 0.25;
const DEFAULT_TAIL_ZONE_MAX_SECONDS = 30;
const PRIMARY_CLIP_TYPES: ReadonlySet<TimelineItem['type']> = new Set([
	'video',
	'image',
	'composition'
]);

export interface SegmentPlanContext {
	project: Project;
	media?: readonly MediaMetadata[];
	/** Timeline frame of output frame 0. */
	startFrame?: number;
	/** Output width in pixels, used to scale pixel costs. */
	width?: number;
	/** Output height in pixels, used to scale pixel costs. */
	height?: number;
	/** Target video bitrate in bits/s, used to bound long contiguous run bytes. */
	bitrate?: number;
}

export interface PlannedEncodedSegment {
	firstFrame: number;
	frameCount: number;
	warmUpFrames: number;
	/** Relative render cost used by the scheduler to start heavy runs early. */
	workCost: number;
}

interface PreparedClip {
	item: TimelineItem;
	from: number;
	end: number;
	media: MediaMetadata | undefined;
	keyframes: readonly number[] | null;
	sourceFps: number;
	pixelWeight: number;
	plainForward: boolean;
}

interface FrameInterval {
	start: number;
	end: number;
}

interface TimelineAnalysis {
	fps: number;
	startFrame: number;
	keyFrameSeconds: number;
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
	return raw.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
}

/** Largest keyframe timestamp <= target + tol, or -1 when none precedes target. */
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

/** Build reusable timeline lookup tables once per export plan. */
function analyzeTimeline(context: SegmentPlanContext, keyFrameSeconds: number): TimelineAnalysis {
	const { project } = context;
	const fps = project.metadata.fps;
	const startFrame = Math.max(0, Math.floor(context.startFrame ?? 0));
	const width = context.width ?? project.metadata.width;
	const height = context.height ?? project.metadata.height;
	const outputWeight = Math.max(0.25, (width * height) / HD_PIXELS);
	const maxWarmUp = Math.max(0, Math.floor(keyFrameSeconds * fps) - 1);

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
			media,
			keyframes: cleanKeyframes(media?.keyframeTimestamps),
			sourceFps: sourceFpsOf(item, media, fps),
			pixelWeight: Math.max(0.1, (srcW * srcH) / HD_PIXELS),
			plainForward: !item.isReversed && !hasVariableSpeed(item) && speed > 0
		});
	}

	primary.sort((a, b) => a.start - b.start);
	videos.sort((a, b) => a.from - b.from);
	transitions.sort((a, b) => a.start - b.start);

	return {
		fps,
		startFrame,
		keyFrameSeconds,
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

/** True when a primary clip starts or ends here and no primary clip or transition crosses it. */
function isSceneCutAt(analysis: TimelineAnalysis, timelineFrame: number): boolean {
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

function warmUpAt(
	analysis: TimelineAnalysis,
	outputFrame: number,
	firstInPiece: boolean,
	damage?: DamageMode
): number {
	if (outputFrame <= 0) return 0;
	// Static and known-partial encoders manage their own QP and start cleanly without warm-up.
	// Probed pieces may bail out to WebCodecs, so keep WebCodecs split costs and boundaries.
	if (damage === 'static' || damage === 'partial') return 0;
	const timelineFrame = analysis.startFrame + outputFrame;
	if (isSceneCutAt(analysis, timelineFrame)) return WARM_UP_FRAMES_AFTER_CUT;
	const desired = firstInPiece ? WARM_UP_FRAMES_AFTER_COPY : WARM_UP_FRAMES;
	return Math.min(outputFrame, desired, analysis.maxWarmUp);
}

/** Expected seek frames discarded when opening clip `clip` at `timelineFrame`. */
function seekWasteFrames(clip: PreparedClip, timelineFrame: number, fps: number): number {
	const srcTime = frameToSourceSeconds(clip.item, timelineFrame, fps);
	const fallbackGop =
		clip.media?.gopInterval && clip.media.gopInterval > 0
			? Math.min(clip.media.gopInterval, 10)
			: UNKNOWN_GOP_FALLBACK_SECONDS;
	if (!clip.keyframes) return fallbackGop * 0.5 * clip.sourceFps;
	const index = lastKeyframeAtOrBefore(clip.keyframes, srcTime);
	if (index < 0) return fallbackGop * 0.5 * clip.sourceFps;
	const gap = srcTime - clip.keyframes[index]!;
	if (gap > MAX_TRUSTED_KEYFRAME_GAP_SECONDS) return fallbackGop * 0.5 * clip.sourceFps;
	return Math.max(0, gap * clip.sourceFps);
}

/** Pixel-weighted cost (in 1080p frame equivalents) of starting a new segment at `outputFrame`. */
function boundaryCost(
	analysis: TimelineAnalysis,
	outputFrame: number,
	damage?: DamageMode
): number {
	const { fps, startFrame, outputWeight, videos, videosPrefixMaxEnd } = analysis;
	const warmUp = warmUpAt(analysis, outputFrame, false, damage);
	const timelineCut = startFrame + outputFrame;
	const renderStart = timelineCut - warmUp;

	// Encoder open and container packet overhead plus warm-up compose/encode work.
	let cost = 12 * outputWeight + warmUp * 1.2 * outputWeight;

	const stop = upperBound(videos, timelineCut, (clip) => clip.from);
	for (let i = stop - 1; i >= 0; i--) {
		if (videosPrefixMaxEnd[i]! <= renderStart) break;
		const clip = videos[i]!;
		if (clip.end <= renderStart) continue;
		// Previous segment decoder look-ahead discarded when splitting mid-clip.
		if (clip.from < timelineCut && timelineCut < clip.end) {
			cost += 6 * clip.pixelWeight;
		}
		// Warm-up frames decoded for this clip.
		const overlapStart = Math.max(renderStart, clip.from);
		const overlapEnd = Math.min(timelineCut, clip.end);
		if (overlapEnd > overlapStart) {
			cost += (overlapEnd - overlapStart) * clip.pixelWeight;
		}
		// Seek waste when the clip is already in progress at renderStart.
		if (clip.from < renderStart && renderStart < clip.end) {
			cost += seekWasteFrames(clip, renderStart, fps) * clip.pixelWeight;
		}
	}
	return cost;
}

/** Estimate relative work of an encoded segment so heavier segments can be dispatched first. */
function estimateSegmentWork(
	analysis: TimelineAnalysis,
	firstFrame: number,
	frameCount: number,
	warmUpFrames: number,
	damage?: DamageMode
): number {
	const { startFrame, outputWeight, videos, videosPrefixMaxEnd } = analysis;
	const tStart = startFrame + firstFrame - warmUpFrames;
	const tEnd = startFrame + firstFrame + frameCount;
	const factor =
		damage === 'static' ? 0.05 : damage === 'partial' ? 0.3 : damage === 'repeat' ? 0.55 : 1;
	let work = (frameCount + warmUpFrames) * outputWeight * factor;
	const stop = upperBound(videos, tEnd, (clip) => clip.from);
	for (let i = stop - 1; i >= 0; i--) {
		if (videosPrefixMaxEnd[i]! <= tStart) break;
		const clip = videos[i]!;
		if (clip.end <= tStart) continue;
		const overlap = Math.min(tEnd, clip.end) - Math.max(tStart, clip.from);
		if (overlap > 0) work += overlap * clip.pixelWeight * (damage === 'static' ? 0.02 : 0.7);
	}
	return work;
}

/** Upper bound on contiguous run duration so waiting compressed segments stay bounded in RAM. */
function maxRunSecondsFor(bitrate: number | undefined): number {
	if (!bitrate || !Number.isFinite(bitrate) || bitrate <= 0) return DEFAULT_MAX_SEGMENT_SECONDS * 2;
	const byBytes = Math.floor((MAX_SEGMENT_ENCODED_BYTES * 8) / bitrate);
	return Math.max(DEFAULT_MAX_SEGMENT_SECONDS, Math.min(MAX_CONTIGUOUS_RUN_SECONDS, byBytes));
}

/**
 * Earliest integer timeline frame inside [clip.from, clip.end) whose source timestamp is at or
 * after `keyframeTime`, so mediabunny's `<=` keyframe lookup lands on that keyframe instead of the
 * preceding GOP.
 */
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

/** Candidate output-frame boundaries strictly inside (pieceStart, pieceEnd). */
function collectCandidates(
	analysis: TimelineAnalysis,
	pieceStart: number,
	pieceEnd: number,
	baseTargetSeconds: number,
	minSegmentSeconds: number
): number[] {
	const { fps, startFrame, keyFrameSeconds, maxWarmUp, primary, videos } = analysis;
	const tPieceStart = startFrame + pieceStart;
	const tPieceEnd = startFrame + pieceEnd;
	const candidates = new Set<number>([pieceStart, pieceEnd]);
	const add = (outputFrame: number): void => {
		const rounded = Math.round(outputFrame);
		if (rounded > pieceStart && rounded < pieceEnd) candidates.add(rounded);
	};

	// 1. Primary clip cuts inside the piece.
	const primaryStop = upperBound(primary, tPieceEnd, (clip) => clip.start);
	for (let i = primaryStop - 1; i >= 0; i--) {
		if (analysis.primaryPrefixMaxEnd[i]! <= tPieceStart) break;
		const clip = primary[i]!;
		if (clip.end <= tPieceStart) continue;
		add(clip.start - startFrame);
		add(clip.end - startFrame);
	}

	// 2. Source keyframes of visible video clips, offset by warm-up so decoding starts on the key.
	const midWarmUp = Math.min(WARM_UP_FRAMES, maxWarmUp);
	const minSpacingFrames = MIN_KEYFRAME_CANDIDATE_SPACING_SECONDS * fps;
	const videoStop = upperBound(videos, tPieceEnd, (clip) => clip.from);
	for (let i = videoStop - 1; i >= 0; i--) {
		if (analysis.videosPrefixMaxEnd[i]! <= tPieceStart) break;
		const clip = videos[i]!;
		if (clip.end <= tPieceStart || !clip.keyframes || !clip.plainForward) continue;
		const segStart = Math.max(tPieceStart, clip.from);
		const segEnd = Math.min(tPieceEnd, clip.end);
		const minSrcTime = frameToSourceSeconds(
			clip.item,
			Math.max(clip.from, segStart - midWarmUp),
			fps
		);
		const maxSrcTime = frameToSourceSeconds(clip.item, Math.max(clip.from, segEnd - 1), fps);
		let index = Math.max(0, lastKeyframeAtOrBefore(clip.keyframes, minSrcTime));
		let lastAdded = -Infinity;
		for (; index < clip.keyframes.length; index++) {
			const kf = clip.keyframes[index]!;
			if (kf > maxSrcTime + 1e-6) break;
			if (kf < minSrcTime - 1e-6) continue;
			const tK = keyframeTimelineFrame(clip, kf, fps);
			if (tK <= clip.from || tK < 0) continue;
			if (tK - lastAdded < minSpacingFrames) continue;
			lastAdded = tK;
			add(tK - startFrame + midWarmUp);
			add(tK - startFrame);
		}
	}

	// 3. Regular fallback grid so missing/sparse keyframes and photo-only timelines split cleanly.
	for (let k = 1; ; k++) {
		const frame = pieceStart + Math.ceil(k * keyFrameSeconds * fps - 1e-6);
		if (frame >= pieceEnd) break;
		add(frame);
	}
	const pieceSeconds = (pieceEnd - pieceStart) / fps;
	const divisions = Math.max(
		1,
		Math.round(pieceSeconds / Math.max(minSegmentSeconds, baseTargetSeconds))
	);
	for (let k = 1; k < divisions; k++) {
		add(pieceStart + Math.round((k * (pieceEnd - pieceStart)) / divisions));
	}

	return [...candidates].sort((a, b) => a - b);
}

/**
 * Partition all encoded pieces of an export using clip cuts, source keyframes, pixel-weighted
 * decode costs, contiguous worker runs, and smaller tail segments for balanced finish.
 */
export function planEncodedPieces(
	pieces: readonly ExportPiece[],
	encodingWorkers: number,
	keyFrameSeconds: number,
	context: SegmentPlanContext
): Map<ExportPiece, PlannedEncodedSegment[]> {
	const analysis = analyzeTimeline(context, keyFrameSeconds);
	const { fps, outputWeight } = analysis;
	const workers = Math.max(1, Math.floor(encodingWorkers));
	const maxRunSeconds = maxRunSecondsFor(context.bitrate);

	const encodedFrames = pieces.reduce(
		(total, piece) => total + (piece.splice ? 0 : piece.frameCount),
		0
	);
	const totalEncodedSeconds = encodedFrames / fps;

	// Short videos are not cut into smaller pieces to use every worker: decoding already spreads
	// over the cores, and every extra piece decodes and warms up pictures it throws away.
	const minSegmentSeconds = Math.min(MIN_SEGMENT_SECONDS, MIN_SEGMENT_FRAMES / fps);
	const share = totalEncodedSeconds / workers;

	let baseTargetSeconds: number;
	if (workers === 1) {
		baseTargetSeconds = maxRunSeconds;
	} else {
		baseTargetSeconds = Math.min(maxRunSeconds, Math.max(minSegmentSeconds, share));
	}

	// Short/medium exports fit in one wave of runs (1 per worker). Longer runs cut their final tail
	// into smaller segments so fast workers help drain the end instead of waiting on one straggler.
	const oneWave =
		workers > 1 && totalEncodedSeconds <= workers * ONE_WAVE_THRESHOLD_SECONDS_PER_WORKER;
	const useSmallerTail = workers > 1 && !oneWave;
	const tailWindowSeconds = Math.min(
		DEFAULT_TAIL_ZONE_MAX_SECONDS,
		Math.max(baseTargetSeconds * 1.5, totalEncodedSeconds * TAIL_ZONE_FRACTION)
	);
	const tailStartSeconds = useSmallerTail
		? Math.max(0, totalEncodedSeconds - tailWindowSeconds)
		: totalEncodedSeconds + 1;
	const tailTargetSeconds = Math.max(minSegmentSeconds, Math.min(5, baseTargetSeconds * 0.45));

	const result = new Map<ExportPiece, PlannedEncodedSegment[]>();
	let encodedOffsetSeconds = 0;

	for (const piece of pieces) {
		if (piece.splice || piece.damage === 'static' || piece.frameCount <= 0) continue;
		const pieceStart = piece.firstFrame;
		const pieceEnd = piece.firstFrame + piece.frameCount;
		const pieceSeconds = piece.frameCount / fps;

		const localTargetAtMid =
			encodedOffsetSeconds + pieceSeconds * 0.5 > tailStartSeconds
				? tailTargetSeconds
				: baseTargetSeconds;

		// Keep short pieces whole instead of splitting slivers.
		if (
			pieceSeconds <= Math.max(minSegmentSeconds, localTargetAtMid * 1.15) ||
			(workers === 1 && pieceSeconds <= maxRunSeconds * 1.2)
		) {
			const warmUp = warmUpAt(analysis, pieceStart, true, piece.damage);
			result.set(piece, [
				{
					firstFrame: pieceStart,
					frameCount: piece.frameCount,
					warmUpFrames: warmUp,
					workCost: estimateSegmentWork(
						analysis,
						pieceStart,
						piece.frameCount,
						warmUp,
						piece.damage
					)
				}
			]);
			encodedOffsetSeconds += pieceSeconds;
			continue;
		}

		const pts = collectCandidates(
			analysis,
			pieceStart,
			pieceEnd,
			localTargetAtMid,
			minSegmentSeconds
		);
		const count = pts.length;
		const costs = new Float64Array(count);
		for (let i = 1; i < count - 1; i++) costs[i] = boundaryCost(analysis, pts[i]!, piece.damage);

		const dp = new Float64Array(count).fill(Number.POSITIVE_INFINITY);
		const prev = new Int32Array(count).fill(-1);
		dp[0] = 0;

		const minFrames = Math.max(1, Math.round(MIN_REST_SECONDS * fps));
		const maxSpanSeconds = Math.max(maxRunSeconds * 1.35, baseTargetSeconds * 1.8);

		for (let j = 1; j < count; j++) {
			const endFrame = pts[j]!;
			for (let i = j - 1; i >= 0; i--) {
				const start = pts[i]!;
				const spanFrames = endFrame - start;
				const spanSeconds = spanFrames / fps;
				if (spanSeconds > maxSpanSeconds && i < j - 1) break;
				if (spanFrames < minFrames && !(i === 0 && j === count - 1)) continue;
				if (!Number.isFinite(dp[i]!)) continue;

				const midEncodedSeconds =
					encodedOffsetSeconds + ((start + endFrame) * 0.5 - pieceStart) / fps;
				const target = midEncodedSeconds > tailStartSeconds ? tailTargetSeconds : baseTargetSeconds;
				const rel = (spanSeconds - target) / target;

				// In one-wave exports, exceeding target extends wall time directly, so weigh overruns higher.
				const lengthWeight = (oneWave && spanSeconds > target ? 380 : 160) * outputWeight;
				let penalty = lengthWeight * rel * rel;
				if (spanSeconds < minSegmentSeconds) {
					const under = minSegmentSeconds - spanSeconds;
					penalty += 220 * outputWeight * under * under;
				}
				if (spanSeconds > maxRunSeconds) {
					const over = spanSeconds - maxRunSeconds;
					penalty += 220 * outputWeight * over * over;
				}
				const candidate = dp[i]! + costs[i]! + penalty;
				if (candidate < dp[j]!) {
					dp[j] = candidate;
					prev[j] = i;
				}
			}
		}

		// Reconstruct optimal path; fall back to single whole piece if no interior edge was valid.
		const ranges: Array<{ firstFrame: number; frameCount: number }> = [];
		if (prev[count - 1]! < 0) {
			ranges.push({ firstFrame: pieceStart, frameCount: piece.frameCount });
		} else {
			let cur = count - 1;
			while (cur > 0) {
				const parent = prev[cur]!;
				ranges.push({
					firstFrame: pts[parent]!,
					frameCount: pts[cur]! - pts[parent]!
				});
				cur = parent;
			}
			ranges.reverse();
		}

		result.set(
			piece,
			ranges.map((range, index) => {
				const warmUp = warmUpAt(analysis, range.firstFrame, index === 0, piece.damage);
				return {
					firstFrame: range.firstFrame,
					frameCount: range.frameCount,
					warmUpFrames: warmUp,
					workCost: estimateSegmentWork(
						analysis,
						range.firstFrame,
						range.frameCount,
						warmUp,
						piece.damage
					)
				};
			})
		);
		encodedOffsetSeconds += pieceSeconds;
	}

	return result;
}
