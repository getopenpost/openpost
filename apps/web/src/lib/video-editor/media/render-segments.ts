/**
 * Splits a rendered video into segments that several workers compose and encode at once. Each
 * segment starts on a key frame of its own encoder, so the packets join into one stream.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { VideoCodec } from 'mediabunny';
import { abortError } from '@openpost/editor-shared/abort';
import { decoderConfigKey } from '../export/instant-sources';
import type { ExportContainer } from '../export/container-formats';
import type { RenderQuality } from '../export/render-bitrate';
import type { ExportPiece, SpliceGroup, SpliceStretch } from '../export/splice-plan';
import type { DamageMode } from '../export/static-plan';
import type { Project } from '../project/types';
import {
	HD_PIXELS,
	planEncodedPieces,
	WARM_UP_FRAMES,
	WARM_UP_FRAMES_AFTER_COPY,
	type SegmentPlanContext
} from './segment-plan';
import { coalesceHardwareSegments } from './hardware-segment-plan';
import type { ExportCompositionMode, SegmentTimingStats } from './export-timing-report';

/** Seconds between key frames. Segments start on one, so joining them keeps the cadence. */
export const KEY_FRAME_SECONDS = 2;
const MIN_SEGMENT_SECONDS = 4;
const MAX_SEGMENT_SECONDS = 10;
/**
 * With in-memory drawing each 1080p software worker keeps roughly 2 cores busy (decode + draw +
 * encode). Chrome's OpenH264 pool tops out around 8 busy threads on a 16-thread CPU.
 */
const CORES_PER_SOFTWARE_WORKER = 2;
const CORES_PER_HARDWARE_WORKER = 2;
const MAX_SOFTWARE_WORKERS = 10;
/** Hardware encoders expose few concurrent sessions and share one media engine. */
const MAX_HARDWARE_WORKERS = 4;
const VERY_LOW_MEMORY_GB = 2;
const LOW_MEMORY_GB = 4;
/** Browsers without deviceMemory count as this much, and Chromium caps reported values here. */
const USUAL_MEMORY_GB = 8;
/** Measured RSS per 1080p render worker (V8 isolate, decoder/encoder buffers, planar frames). */
const HD_WORKER_MEMORY_MB = 250;
/** Measured for each 1080p of a larger recording with the bounded packet decoder. */
const DECODED_HD_MEMORY_MB = 120;
/** Reached at 24 GB and more. */
const MAX_WORKER_MEMORY_MB = 8000;
/** Copying pictures keeps one core busy, so more of these workers fit. Every fourth core stays free. */
const SPLICING_CORE_SHARE = 0.75;
const MAX_SPLICING_WORKERS = 12;
/** Each keeps the decoded and parsed pictures of a group: 250 MB with its code, 2 GB together. */
const MAX_SPLICING_WORKERS_LESS_MEMORY = 8;
const SPLICE_SEGMENT_SECONDS = 4;
/** Cap splice segment frame count so 60 fps exports stay balanced across workers. */
const MAX_SPLICE_SEGMENT_FRAMES = 120;
/** Static-hold segments render almost nothing, so fewer longer segments avoid worker startup overhead. */
const STATIC_SEGMENT_SECONDS = 30;
/** Extra lookahead ceiling for wide worker pools; MAX_FINISHED_BYTES still bounds memory. */
const MAX_EXTRA_LOOKAHEAD = 8;
/** Hard byte ceiling on compressed packets waiting in memory for earlier segments. */
const MAX_FINISHED_BYTES = 48 * 1024 * 1024;
/** Max workers opened for splice-dominated exports so tab memory stays bounded while copying stays fast. */
const MAX_SPLICE_DOMINATED_WORKERS = 4;
/** A shorter rest joins the segment before it. */
const MIN_REST_SECONDS = 1;
/** The streams could not be joined after all. The export starts again without copied pictures. */
export const SPLICE_FAILED = 'SPLICE_FAILED:';
/** Copy-only worker signal asking the scheduler to re-dispatch a segment to an encoding worker. */
export const SPLICE_FALLBACK_TO_ENCODER = 'SPLICE_FALLBACK_TO_ENCODER:';

export type { SegmentPlanContext };

export interface VideoSegment {
	index: number;
	/** First output frame; frame 0 is the start of the exported range. */
	firstFrame: number;
	frameCount: number;
	/** Copied from this clip's source instead of encoded. */
	splice?: SpliceStretch;
	/** Damage-tracking strategy for rendered segments. */
	damage?: DamageMode;
	/** Original stream segment index used for StreamJoiner idr_pic_id parity when re-indexed. */
	joinIndex?: number;
	/** Frames to encode before the first one and drop. */
	warmUpFrames?: number;
}

export interface VideoSegmentSettings {
	format: ExportContainer;
	codec: VideoCodec;
	bitrate: number;
	width: number;
	height: number;
	/** Timeline frame of output frame 0. */
	startFrame: number;
	burnSubtitles: boolean;
	/** Render quality preset, used by the partial-frame encoder for QP bounds. */
	quality?: RenderQuality;
	/**
	 * Decoder descriptions of this export's encoder and of the copied sources. With it every
	 * segment comes back as part of the one stream they join into.
	 */
	join?: readonly Uint8Array[];
	/** Input index in `join` for the partial-frame CABAC encoder when enabled. */
	partialInput?: number;
	/**
	 * When true, encoded segments return pre-join packets so the caller can cache raw encoder
	 * output before rewriting slice headers with `StreamJoiner`.
	 */
	deferJoin?: boolean;
	/** Pre-validated WebCodecs encoder config so workers skip redundant `isConfigSupported` probes. */
	encoderConfig?: VideoEncoderConfig;
	/** Pre-probed hardware-encoder availability from the main thread. */
	hardwareEncode?: boolean;
	/** Explicit WebCodecs acceleration mode selected for this worker. */
	acceleration?: HardwareAcceleration;
	/** Frame composition path chosen for this worker (`gpu` canvas ring or `memory` planar). */
	composition?: ExportCompositionMode;
	/** Preferred decoder acceleration mode for this worker. */
	decoderHardwareAcceleration?: HardwareAcceleration;
	/** In-flight frame queue depth for pipelined direct WebCodecs encoding. */
	maxInFlight?: number;
	/** True for copy-only workers that must hand failed splices back to encoding workers. */
	copyOnly?: boolean;
}

export interface EncodedVideoSegment {
	index: number;
	/** Frames that went through the encoder; the others kept the source's pictures. */
	encodedFrames: number;
	/** True when packets are already rewritten for the joined stream (spliced or damage-encoded). */
	joined?: boolean;
	/** A font file did not load, so text may look different next time. Never keep such a segment. */
	fallbackFonts?: boolean;
	decoderConfig: VideoDecoderConfig;
	/** Decode order, timestamps in output seconds. */
	packets: Array<{
		data: Uint8Array<ArrayBuffer>;
		type: 'key' | 'delta';
		timestamp: number;
		duration: number;
	}>;
	/** Optional numeric per-segment timing counters for diagnostics. */
	timing?: SegmentTimingStats;
}

export interface VideoSegmentJob {
	project: Project;
	settings: VideoSegmentSettings;
	totalFrames: number;
	/** What is copied and what is encoded. Everything is encoded without it. */
	pieces?: readonly ExportPiece[];
	/** Pre-planned segments and scheduling weights (used by render-ahead stable pieces). */
	planned?: { segments: VideoSegment[]; workCosts: number[] };
	/** Probed media metadata (keyframe timestamps, dimensions) for decode-aware segment cuts. */
	media?: readonly MediaMetadata[];
	/** Equivalent frames of hardware flush/open overhead for hardware-aware segment coalescing. */
	hardwareFlushCostFrames?: number;
	/** Optional per-worker settings override (e.g. hardware encoding vs copy-only workers). */
	workerSettings?: (workerIndex: number) => VideoSegmentSettings;
	/** Optional timing aggregation hook called with each completed segment's numeric counters. */
	onTiming?: (stats: SegmentTimingStats, totalSegments: number) => void;
	signal?: AbortSignal;
	/** When aborted, stops dispatching new segments and lets only in-flight segments finish. */
	stopDispatchSignal?: AbortSignal;
	/** Called synchronously when a segment is dispatched to a worker. */
	onSegmentDispatched?: (segment: VideoSegment) => void;
	/** Called immediately when any worker completes a segment (before sequential yield). */
	onSegmentFinished?: (segment: EncodedVideoSegment) => void;
	onProgress: (framesDone: number) => void;
}

export interface SegmentWorkerOptions {
	width?: number;
	height?: number;
	/** True when the browser offers hardware-accelerated encoding for this export. */
	hardware?: boolean;
	/** Pixels in the largest recording, which a worker may have to decode. */
	sourcePixels?: number;
}

export interface SegmentWorkerLimits {
	/** Workers open at once. */
	total: number;
	/** How many of them may encode at the same time. */
	encoding: number;
	/** How many of the encoding workers run on hardware (indices `0 .. hwEncoding - 1`). */
	hwEncoding?: number;
}

/** Encodes a video away from the page and yields its segments in order. */
export type VideoSegmentEncoder = (job: VideoSegmentJob) => AsyncGenerator<EncodedVideoSegment>;

export type SegmentWorkerEvent =
	| { type: 'segment-ready' }
	| { type: 'segment-frame' }
	| { type: 'segment-encoded'; segment: EncodedVideoSegment }
	| { type: 'segment-splice-fallback'; segmentIndex: number }
	| { type: 'error'; error: string };

export interface SegmentWorker {
	/** Asked for one segment at a time, first after `segment-ready`. */
	encode(segment: VideoSegment): void;
	terminate(): void;
}

export type OpenSegmentWorker = (
	job: VideoSegmentJob,
	onEvent: (event: SegmentWorkerEvent) => void,
	workerIndex?: number
) => SegmentWorker;

const pixelScale = (width?: number, height?: number): number => {
	const pixels = width && height && width > 0 && height > 0 ? width * height : HD_PIXELS;
	return Math.max(1, pixels / HD_PIXELS);
};

/**
 * Encoder reference pools grow slightly faster than pixels (~250 MB at 1080p, ~1.4 GB at 4K).
 * Recordings above 1080p add their decoded pictures (~0.5 GB at 4K).
 */
function encodingWorkerMemoryMb({ width, height, sourcePixels = 0 }: SegmentWorkerOptions): number {
	return (
		HD_WORKER_MEMORY_MB * Math.pow(pixelScale(width, height), 1.25) +
		DECODED_HD_MEMORY_MB * Math.max(0, sourcePixels / HD_PIXELS - 1)
	);
}

/** Tab memory budget reserved for segment workers across reported deviceMemory tiers. */
function workerMemoryBudgetMb(memoryGb: number | undefined): number {
	if (memoryGb !== undefined && memoryGb <= VERY_LOW_MEMORY_GB) return 300;
	if (memoryGb !== undefined && memoryGb <= LOW_MEMORY_GB) return 600;
	if (memoryGb === undefined || memoryGb <= USUAL_MEMORY_GB) return 2900;
	return Math.min(MAX_WORKER_MEMORY_MB, memoryGb * 360);
}

/** How many workers may encode at once, bounded by CPU threads, encoder scaling, and RAM. */
export function segmentWorkerCount(
	cores: number,
	memoryGb: number | undefined,
	options: SegmentWorkerOptions = {}
): number {
	const safeCores = Math.max(1, Math.floor(Number.isFinite(cores) ? cores : 1));
	const hardware = options.hardware === true;
	const perWorkerCores = hardware ? CORES_PER_HARDWARE_WORKER : CORES_PER_SOFTWARE_WORKER;
	const maxByCodec = hardware ? MAX_HARDWARE_WORKERS : MAX_SOFTWARE_WORKERS;
	const byCores = Math.min(maxByCodec, Math.floor(safeCores / perWorkerCores));
	const byMemory = Math.floor(workerMemoryBudgetMb(memoryGb) / encodingWorkerMemoryMb(options));
	return Math.max(1, Math.min(byCores, byMemory));
}

/** More workers than encoders when some of them copy pictures. */
export function segmentWorkerLimits(
	cores: number,
	memoryGb: number | undefined,
	copies: boolean,
	options: SegmentWorkerOptions = {}
): SegmentWorkerLimits {
	const encoding = segmentWorkerCount(cores, memoryGb, options);
	if (!copies) return { total: encoding, encoding };
	const safeCores = Math.max(1, Math.floor(Number.isFinite(cores) ? cores : 1));
	const scale = pixelScale(options.width, options.height);
	const copyMemoryMb = HD_WORKER_MEMORY_MB * scale;
	const capByMemory = Math.floor(workerMemoryBudgetMb(memoryGb) / copyMemoryMb);
	const usualCap =
		(memoryGb ?? USUAL_MEMORY_GB) > USUAL_MEMORY_GB
			? MAX_SPLICING_WORKERS
			: MAX_SPLICING_WORKERS_LESS_MEMORY;
	const limit = Math.max(1, Math.min(usualCap, capByMemory));
	const copying = Math.min(limit, Math.floor(safeCores * SPLICING_CORE_SHARE));
	return { total: Math.max(encoding, copying), encoding };
}

/** Whole key-frame intervals used when no timeline context is available. */
function encodedSegmentSeconds(seconds: number, workers: number): number {
	if (workers === 1) return MAX_SEGMENT_SECONDS;
	const share = Math.ceil(seconds / (workers * 2) / KEY_FRAME_SECONDS) * KEY_FRAME_SECONDS;
	return Math.min(MAX_SEGMENT_SECONDS, Math.max(MIN_SEGMENT_SECONDS, share));
}

/** Copied segments can only start where a group of pictures does. */
function cutSplice(
	{ firstFrame, splice }: ExportPiece & { splice: SpliceStretch },
	fps: number
): Array<Omit<VideoSegment, 'index'>> {
	const cuts: Array<{
		firstFrame: number;
		frameCount: number;
		groups: SpliceGroup[];
	}> = [];
	let frame = firstFrame;
	const maxFrames = Math.min(SPLICE_SEGMENT_SECONDS * fps, MAX_SPLICE_SEGMENT_FRAMES);
	for (const group of splice.groups) {
		let current = cuts.at(-1);
		if (!current || current.frameCount >= maxFrames) {
			current = { firstFrame: frame, frameCount: 0, groups: [] };
			cuts.push(current);
		}
		current.groups.push(group);
		current.frameCount += group.advances.length;
		frame += group.advances.length;
	}
	return cuts.map(({ groups, ...frames }) => ({
		...frames,
		splice: { ...splice, groups }
	}));
}

interface PlannedVideoSegments {
	segments: VideoSegment[];
	workCosts: number[];
}

function buildPlanWithCosts(
	pieces: readonly ExportPiece[],
	fps: number,
	encodingWorkers: number,
	context?: SegmentPlanContext
): PlannedVideoSegments {
	const encodedByPiece = context
		? planEncodedPieces(pieces, encodingWorkers, KEY_FRAME_SECONDS, context)
		: null;
	const encodedFrames = pieces.reduce(
		(total, piece) => total + (piece.splice ? 0 : piece.frameCount),
		0
	);
	const fallbackSeconds = encodedSegmentSeconds(encodedFrames / fps, encodingWorkers);
	const maxWarmUp = Math.max(0, Math.floor(KEY_FRAME_SECONDS * fps) - 1);

	const segments: VideoSegment[] = [];
	const workCosts: number[] = [];

	for (const piece of pieces) {
		if (piece.frameCount <= 0) continue;
		if (piece.splice) {
			for (const slice of cutSplice({ ...piece, splice: piece.splice }, fps)) {
				segments.push({ index: segments.length, ...slice });
				// Copying is much faster than encoding, so give it lower scheduling weight.
				workCosts.push(slice.frameCount * 0.1);
			}
			continue;
		}
		if (piece.damage === 'static') {
			const maxStaticFrames = Math.max(1, Math.round(STATIC_SEGMENT_SECONDS * fps));
			const end = piece.firstFrame + piece.frameCount;
			for (let firstFrame = piece.firstFrame; firstFrame < end; firstFrame += maxStaticFrames) {
				let next = Math.min(end, firstFrame + maxStaticFrames);
				if (next + MIN_REST_SECONDS * fps > end) next = end;
				const frameCount = next - firstFrame;
				segments.push({
					index: segments.length,
					firstFrame,
					frameCount,
					damage: 'static',
					warmUpFrames: 0
				});
				workCosts.push(frameCount * 0.05);
				firstFrame = next - maxStaticFrames;
			}
			continue;
		}
		const planned = encodedByPiece?.get(piece);
		if (planned) {
			for (const entry of planned) {
				const segment: VideoSegment = {
					index: segments.length,
					firstFrame: entry.firstFrame,
					frameCount: entry.frameCount,
					warmUpFrames: entry.warmUpFrames
				};
				if (piece.damage) segment.damage = piece.damage;
				segments.push(segment);
				workCosts.push(entry.workCost);
			}
			continue;
		}
		const end = piece.firstFrame + piece.frameCount;
		let firstFrame = piece.firstFrame;
		for (let cut = 1; firstFrame < end; cut++) {
			// The first frame at or after a key-frame time, also when the rate is fractional.
			let next = piece.firstFrame + Math.ceil(cut * fallbackSeconds * fps - 1e-6);
			if (next + MIN_REST_SECONDS * fps > end) next = end;
			const warmUp =
				piece.damage === 'partial'
					? 0
					: Math.min(firstFrame, maxWarmUp, cut === 1 ? WARM_UP_FRAMES_AFTER_COPY : WARM_UP_FRAMES);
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

/**
 * Cut encoded pieces at low-waste boundaries (clip cuts and source key frames when timeline
 * context is given, otherwise key-frame intervals) and copied pieces at source key frames.
 */
export function planVideoSegments(
	pieces: readonly ExportPiece[],
	fps: number,
	encodingWorkers: number,
	context?: SegmentPlanContext
): VideoSegment[] {
	return buildPlanWithCosts(pieces, fps, encodingWorkers, context).segments;
}

function segmentPacketBytes(segment: EncodedVideoSegment): number {
	let bytes = 0;
	for (const packet of segment.packets) bytes += packet.data.byteLength;
	return bytes;
}

/**
 * Hands segments to workers and yields them in order. A worker that fails gives its segment back
 * to the others, because a computer can refuse a further encoder while the open ones keep going.
 */
export async function* encodeSegmentsInWorkers(
	job: VideoSegmentJob,
	limits: SegmentWorkerLimits,
	openWorker: OpenSegmentWorker
): AsyncGenerator<EncodedVideoSegment> {
	const hasTimeline = Boolean(job.project.timeline?.items?.length);
	const context: SegmentPlanContext | undefined =
		hasTimeline || job.media?.length
			? {
					project: job.project,
					media: job.media,
					startFrame: job.settings.startFrame,
					width: job.settings.width,
					height: job.settings.height,
					bitrate: job.settings.bitrate
				}
			: undefined;
	const hwEncoding = Math.min(limits.encoding, Math.max(0, limits.hwEncoding ?? 0));
	// Keep pre-planned (render-ahead) piece boundaries exact; coalesce only freshly planned runs.
	const rawPlan =
		job.planned ??
		buildPlanWithCosts(
			job.pieces ?? [{ firstFrame: 0, frameCount: job.totalFrames }],
			job.project.metadata.fps,
			limits.encoding,
			context
		);
	const { segments, workCosts } =
		!job.planned && hwEncoding > 0 && (job.hardwareFlushCostFrames ?? 0) > 0
			? coalesceHardwareSegments(rawPlan.segments, rawPlan.workCosts, {
					fps: job.project.metadata.fps,
					bitrate: job.settings.bitrate,
					hwWorkers: hwEncoding,
					flushCostFrames: job.hardwareFlushCostFrames ?? 0
				})
			: rawPlan;
	// Static holds use PartialAvcEncoder via partialInput (no WebCodecs session), so copy-only
	// workers can process both splices and static holds without touching hardware encoder sessions.
	const isNonEncoding = (segment: VideoSegment): boolean =>
		segment.splice !== undefined ||
		(segment.damage === 'static' && job.settings.partialInput !== undefined);

	let workerCount = Math.min(limits.total, segments.length);
	if (
		segments.some((segment) => segment.damage === 'static') &&
		!segments.some(
			(segment) =>
				segment.splice !== undefined || segment.damage === 'probe' || segment.damage === 'repeat'
		)
	) {
		const fps = Math.max(1, job.project.metadata.fps);
		const totalWork = workCosts.reduce((sum, cost) => sum + cost, 0);
		// Avoid spawning many workers (each decoding large photos or opening decoders) for static-hold exports.
		const neededByWork = Math.max(1, Math.ceil(totalWork / (4 * fps)));
		workerCount = Math.min(workerCount, neededByWork);
	} else if (workerCount > MAX_SPLICE_DOMINATED_WORKERS) {
		let spliceFrames = 0;
		let totalSegFrames = 0;
		for (const segment of segments) {
			totalSegFrames += segment.frameCount;
			if (segment.splice !== undefined) spliceFrames += segment.frameCount;
		}
		if (totalSegFrames > 0 && spliceFrames >= totalSegFrames * 0.75) {
			// Splice-dominated exports run at 10-30x realtime per worker; capping the pool keeps
			// worker V8 isolates and decoder buffers far under the tab memory budget.
			workerCount = Math.min(workerCount, MAX_SPLICE_DOMINATED_WORKERS);
		}
	}
	const waiting = [...segments];
	const dispatched = new Set<number>();
	const finished = new Map<number, EncodedVideoSegment>();
	const workers = new Map<
		SegmentWorker,
		{
			segment: VideoSegment | null;
			frames: number;
			isCopyOnly: boolean;
		}
	>();
	const ready = new Set<SegmentWorker>();
	// Finished segments wait in memory for the ones before them. Larger pools get proportionally
	// more lookahead cushion so one slow head-of-line segment does not stall all other workers,
	// while MAX_FINISHED_BYTES keeps compressed packet memory strictly bounded.
	const extraLookahead =
		workerCount <= 2 ? workerCount : Math.min(workerCount, MAX_EXTRA_LOOKAHEAD);
	const lookahead = workerCount + extraLookahead;
	let written = 0;
	let finishedBytes = 0;
	let framesDone = 0;
	let reported = 0;
	let failure: Error | null = null;
	let wake = (): void => {};

	const fail = (error: Error): void => {
		failure ??= error;
		wake();
	};
	/**
	 * Next segment this worker has room for. Keeps the head-of-line segment moving so memory
	 * drains steadily and keeps copy-only workers strictly on spliced or static-hold segments.
	 */
	const takeNext = (forCopyOnly: boolean): VideoSegment | null => {
		let encoding = 0;
		for (const { segment } of workers.values()) if (segment && !isNonEncoding(segment)) encoding++;
		// Copy-only workers never steal encoded segments (preventing extra hardware sessions).
		const fits = (segment: VideoSegment): boolean => {
			if (forCopyOnly) return isNonEncoding(segment);
			return isNonEncoding(segment) || encoding < limits.encoding;
		};
		const bytePressure = finishedBytes >= MAX_FINISHED_BYTES;
		const queuePressure = finished.size >= Math.max(1, lookahead - workerCount);
		let head = written;
		while (finished.has(head)) head++;

		let bestPos = -1;
		let bestCost = -1;
		for (let i = 0; i < waiting.length; i++) {
			const segment = waiting[i]!;
			if (segment.index >= written + lookahead) continue;
			if (bytePressure && segment.index !== head) continue;
			if (!fits(segment)) continue;
			// Head-of-line always goes first so finished segments can yield promptly.
			if (segment.index === head) {
				bestPos = i;
				break;
			}
			// When the lookahead buffer is filling up, clear the earliest gap first.
			if (queuePressure) {
				if (bestPos < 0 || segment.index < waiting[bestPos]!.index) bestPos = i;
				continue;
			}
			const cost = workCosts[segment.index] ?? segment.frameCount;
			if (
				bestPos < 0 ||
				cost > bestCost ||
				(cost === bestCost && segment.index < waiting[bestPos]!.index)
			) {
				bestPos = i;
				bestCost = cost;
			}
		}
		return bestPos < 0 ? null : waiting.splice(bestPos, 1)[0]!;
	};
	const terminateIdleWorkers = (): void => {
		for (const [worker, state] of [...workers.entries()]) {
			if (state.segment !== null) continue;
			workers.delete(worker);
			ready.delete(worker);
			worker.terminate();
		}
	};
	/** Release workers that have no remaining eligible segments so tab memory drops as work drains. */
	const pruneFinishedWorkers = (): void => {
		if (waiting.length === 0) {
			terminateIdleWorkers();
			return;
		}
		const hasNonEncodingWork =
			waiting.some(isNonEncoding) ||
			[...workers.values()].some((entry) => entry.segment !== null && isNonEncoding(entry.segment));
		if (!hasNonEncodingWork) {
			for (const [worker, state] of [...workers.entries()]) {
				if (!state.isCopyOnly || state.segment !== null) continue;
				workers.delete(worker);
				ready.delete(worker);
				worker.terminate();
			}
		}
	};
	const assign = (): void => {
		if (job.stopDispatchSignal?.aborted) {
			waiting.length = 0;
			terminateIdleWorkers();
			return;
		}
		for (const worker of [...ready]) {
			const state = workers.get(worker);
			if (!state) continue;
			const segment = takeNext(state.isCopyOnly);
			if (!segment) {
				if (state.isCopyOnly) continue;
				break;
			}
			ready.delete(worker);
			dispatched.add(segment.index);
			workers.set(worker, { ...state, segment, frames: 0 });
			job.onSegmentDispatched?.(segment);
			worker.encode(segment);
		}
		pruneFinishedWorkers();
	};
	const retire = (worker: SegmentWorker, message: string): void => {
		const state = workers.get(worker);
		if (!state) return;
		workers.delete(worker);
		ready.delete(worker);
		worker.terminate();
		framesDone -= state.frames;
		if (state.segment) {
			if (job.stopDispatchSignal?.aborted) {
				dispatched.delete(state.segment.index);
				wake();
			} else {
				waiting.push(state.segment);
				waiting.sort((left, right) => left.index - right.index);
			}
		}
		if (job.stopDispatchSignal?.aborted) {
			if (workers.size === 0) wake();
			return;
		}
		const hasEncoderLeft = [...workers.values()].some((entry) => !entry.isCopyOnly);
		const needsEncoder =
			waiting.some((segment) => !isNonEncoding(segment)) ||
			[...workers.values()].some((entry) => entry.segment && !isNonEncoding(entry.segment));
		if (
			workers.size === 0 ||
			(needsEncoder && !hasEncoderLeft) ||
			message.startsWith('WORKER_REQUIRES_MAIN_THREAD:') ||
			message.startsWith(SPLICE_FAILED)
		)
			fail(new Error(message));
		else assign();
	};
	const receive = (worker: SegmentWorker, event: SegmentWorkerEvent): void => {
		const state = workers.get(worker);
		if (!state || failure) return;
		if (event.type === 'error') {
			retire(worker, event.error);
			return;
		}
		if (event.type === 'segment-splice-fallback') {
			framesDone -= state.frames;
			const failedSeg = state.segment;
			workers.set(worker, { ...state, segment: null, frames: 0 });
			if (failedSeg && !job.stopDispatchSignal?.aborted) {
				const { splice: _ignored, ...rendered } = failedSeg;
				workCosts[failedSeg.index] = Math.max(
					workCosts[failedSeg.index] ?? 0,
					failedSeg.frameCount
				);
				waiting.push(rendered);
				waiting.sort((left, right) => left.index - right.index);
			}
			const hasEncoderLeft = [...workers.values()].some((entry) => !entry.isCopyOnly);
			if (!hasEncoderLeft) {
				fail(new Error(`${SPLICE_FAILED}no-encoding-worker-for-fallback`));
				return;
			}
			ready.add(worker);
			assign();
			wake();
			return;
		}
		if (event.type === 'segment-frame') {
			state.frames++;
			framesDone++;
			reported = Math.max(reported, framesDone);
			job.onProgress(reported);
			return;
		}
		if (event.type === 'segment-encoded') {
			finished.set(event.segment.index, event.segment);
			finishedBytes += segmentPacketBytes(event.segment);
			if (event.segment.timing) job.onTiming?.(event.segment.timing, segments.length);
			workers.set(worker, { ...state, segment: null, frames: 0 });
			job.onSegmentFinished?.(event.segment);
			if (job.stopDispatchSignal?.aborted) {
				workers.delete(worker);
				ready.delete(worker);
				worker.terminate();
				wake();
				return;
			}
		}
		ready.add(worker);
		assign();
		wake();
	};
	const onAbort = (): void => fail(abortError('Render cancelled'));
	const onStopDispatch = (): void => {
		waiting.length = 0;
		terminateIdleWorkers();
		wake();
	};

	if (job.signal?.aborted) throw abortError('Render cancelled');
	job.signal?.addEventListener('abort', onAbort, { once: true });
	job.stopDispatchSignal?.addEventListener('abort', onStopDispatch, {
		once: true
	});
	try {
		for (let index = 0; index < workerCount; index++) {
			const isCopyOnly =
				index >= limits.encoding && (hwEncoding > 0 || job.workerSettings !== undefined);
			const workerJob = job.workerSettings ? { ...job, settings: job.workerSettings(index) } : job;
			const worker = openWorker(workerJob, (event) => receive(worker, event), index);
			workers.set(worker, { segment: null, frames: 0, isCopyOnly });
		}
		let stream: string | null = null;
		for (const { index } of segments) {
			while (!finished.has(index)) {
				if (failure) throw failure;
				if (job.stopDispatchSignal?.aborted && !dispatched.has(index)) break;
				await new Promise<void>((resolve) => (wake = resolve));
			}
			if (failure) throw failure;
			if (!finished.has(index)) continue;
			const segment = finished.get(index)!;
			finished.delete(index);
			finishedBytes -= segmentPacketBytes(segment);
			// One header describes the whole file, so encoders that disagree cannot share it.
			// When `deferJoin` is set, raw encoded segments and already-joined spliced segments
			// coexist until the caller rewrites raw slice headers and verifies stream consistency.
			if (!job.settings.deferJoin) {
				const config = decoderConfigKey(segment.decoderConfig);
				stream ??= config;
				if (stream !== config) throw new Error('WORKER_RUNTIME_ERROR:encoder-settings-differ');
			}
			yield segment;
			written = index + 1;
			assign();
		}
	} finally {
		job.signal?.removeEventListener('abort', onAbort);
		job.stopDispatchSignal?.removeEventListener('abort', onStopDispatch);
		for (const worker of workers.keys()) worker.terminate();
		workers.clear();
	}
}
