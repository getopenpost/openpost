/**
 * Splits a rendered video into segments that several workers compose and encode at once. Each
 * segment starts on a key frame of its own encoder, so the packets join into one stream.
 */
import type { VideoCodec } from 'mediabunny';
import { abortError } from '@openpost/editor-shared/abort';
import { decoderConfigKey } from '../export/instant-sources';
import type { ExportContainer } from '../export/container-formats';
import type { ExportPiece, SpliceGroup, SpliceStretch } from '../export/splice-plan';
import type { Project } from '../project/types';

/** Seconds between key frames. Segments start on one, so joining them keeps the cadence. */
export const KEY_FRAME_SECONDS = 2;
const MIN_SEGMENT_SECONDS = 4;
const MAX_SEGMENT_SECONDS = 10;
const MAX_WORKERS = 6;
/** One worker keeps about two cores busy with a software encoder; the rest stays free for the page. */
const CORES_PER_WORKER = 2.5;
const LOW_MEMORY_GB = 4;
/** Copying pictures keeps one core busy, so more of these workers fit. Every fourth core stays free. */
const SPLICING_CORE_SHARE = 0.75;
const MAX_SPLICING_WORKERS = 12;
/** Each keeps the decoded and parsed pictures of a group: 250 MB with its code, 2 GB together. */
const MAX_SPLICING_WORKERS_LESS_MEMORY = 8;
/** Browsers without this value count as this much, and many report no more than it. */
const USUAL_MEMORY_GB = 8;
const SPLICE_SEGMENT_SECONDS = 4;
/** Finished segments beyond the one each worker has open. Bounds what waits in memory. */
const EXTRA_LOOKAHEAD = 4;
/**
 * An encoder's first frames look a little worse while it finds its settings. A segment that
 * continues another encoded one therefore starts this many frames early, so nothing shows where
 * they meet. After copied pictures the coding changes anyway, and only the very first frame would
 * stand out.
 */
const WARM_UP_FRAMES = 15;
const WARM_UP_FRAMES_AFTER_COPY = 3;
/** A shorter rest joins the segment before it. */
const MIN_REST_SECONDS = 1;
/** The streams could not be joined after all. The export starts again without copied pictures. */
export const SPLICE_FAILED = 'SPLICE_FAILED:';

export interface VideoSegment {
	index: number;
	/** First output frame; frame 0 is the start of the exported range. */
	firstFrame: number;
	frameCount: number;
	/** Copied from this clip's source instead of encoded. */
	splice?: SpliceStretch;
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
	/**
	 * Decoder descriptions of this export's encoder and of the copied sources. With it every
	 * segment comes back as part of the one stream they join into.
	 */
	join?: readonly Uint8Array[];
}

export interface EncodedVideoSegment {
	index: number;
	/** Frames that went through the encoder; the others kept the source's pictures. */
	encodedFrames: number;
	decoderConfig: VideoDecoderConfig;
	/** Decode order, timestamps in output seconds. */
	packets: Array<{
		data: Uint8Array<ArrayBuffer>;
		type: 'key' | 'delta';
		timestamp: number;
		duration: number;
	}>;
}

export interface VideoSegmentJob {
	project: Project;
	settings: VideoSegmentSettings;
	totalFrames: number;
	/** What is copied and what is encoded. Everything is encoded without it. */
	pieces?: readonly ExportPiece[];
	signal?: AbortSignal;
	onProgress: (framesDone: number) => void;
}

export interface SegmentWorkerLimits {
	/** Workers open at once. */
	total: number;
	/** How many of them may encode at the same time. */
	encoding: number;
}

/** Encodes a video away from the page and yields its segments in order. */
export type VideoSegmentEncoder = (job: VideoSegmentJob) => AsyncGenerator<EncodedVideoSegment>;

export type SegmentWorkerEvent =
	| { type: 'segment-ready' }
	| { type: 'segment-frame' }
	| { type: 'segment-encoded'; segment: EncodedVideoSegment }
	| { type: 'error'; error: string };

export interface SegmentWorker {
	/** Asked for one segment at a time, first after `segment-ready`. */
	encode(segment: VideoSegment): void;
	terminate(): void;
}

export type OpenSegmentWorker = (
	job: VideoSegmentJob,
	onEvent: (event: SegmentWorkerEvent) => void
) => SegmentWorker;

const isLowMemory = (memoryGb: number | undefined): boolean =>
	memoryGb !== undefined && memoryGb <= LOW_MEMORY_GB;

/** How many workers may encode at once. */
export function segmentWorkerCount(cores: number, memoryGb: number | undefined): number {
	const limit = isLowMemory(memoryGb) ? 2 : MAX_WORKERS;
	return Math.max(1, Math.min(limit, Math.floor(cores / CORES_PER_WORKER)));
}

/** More workers than encoders when some of them copy pictures. */
export function segmentWorkerLimits(
	cores: number,
	memoryGb: number | undefined,
	copies: boolean
): SegmentWorkerLimits {
	const encoding = segmentWorkerCount(cores, memoryGb);
	if (!copies) return { total: encoding, encoding };
	const usual =
		(memoryGb ?? USUAL_MEMORY_GB) > USUAL_MEMORY_GB
			? MAX_SPLICING_WORKERS
			: MAX_SPLICING_WORKERS_LESS_MEMORY;
	const limit = isLowMemory(memoryGb) ? 2 : usual;
	const copying = Math.min(limit, Math.floor(cores * SPLICING_CORE_SHARE));
	return { total: Math.max(encoding, copying), encoding };
}

/** Whole key-frame intervals. Short videos get shorter segments, so every worker has some to do. */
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
	const cuts: Array<{ firstFrame: number; frameCount: number; groups: SpliceGroup[] }> = [];
	let frame = firstFrame;
	for (const group of splice.groups) {
		let current = cuts.at(-1);
		if (!current || current.frameCount >= SPLICE_SEGMENT_SECONDS * fps) {
			current = { firstFrame: frame, frameCount: 0, groups: [] };
			cuts.push(current);
		}
		current.groups.push(group);
		current.frameCount += group.advances.length;
		frame += group.advances.length;
	}
	return cuts.map(({ groups, ...frames }) => ({ ...frames, splice: { ...splice, groups } }));
}

/** Cut what is encoded at key-frame times, and what is copied at the source's key frames. */
export function planVideoSegments(
	pieces: readonly ExportPiece[],
	fps: number,
	encodingWorkers: number
): VideoSegment[] {
	const encodedFrames = pieces.reduce(
		(total, piece) => total + (piece.splice ? 0 : piece.frameCount),
		0
	);
	const seconds = encodedSegmentSeconds(encodedFrames / fps, encodingWorkers);
	const segments: Array<Omit<VideoSegment, 'index'>> = [];
	for (const { splice, ...piece } of pieces) {
		if (splice) {
			segments.push(...cutSplice({ ...piece, splice }, fps));
			continue;
		}
		const end = piece.firstFrame + piece.frameCount;
		let firstFrame = piece.firstFrame;
		for (let cut = 1; firstFrame < end; cut++) {
			// The first frame at or after a key-frame time, also when the rate is fractional.
			let next = piece.firstFrame + Math.ceil(cut * seconds * fps - 1e-6);
			if (next + MIN_REST_SECONDS * fps > end) next = end;
			segments.push({
				firstFrame,
				frameCount: next - firstFrame,
				warmUpFrames: Math.min(firstFrame, cut === 1 ? WARM_UP_FRAMES_AFTER_COPY : WARM_UP_FRAMES)
			});
			firstFrame = next;
		}
	}
	return segments.map((segment, index) => ({ index, ...segment }));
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
	const segments = planVideoSegments(
		job.pieces ?? [{ firstFrame: 0, frameCount: job.totalFrames }],
		job.project.metadata.fps,
		limits.encoding
	);
	const workerCount = Math.min(limits.total, segments.length);
	const waiting = [...segments];
	const finished = new Map<number, EncodedVideoSegment>();
	const workers = new Map<SegmentWorker, { segment: VideoSegment | null; frames: number }>();
	const ready = new Set<SegmentWorker>();
	// Finished segments wait in memory for the ones before them.
	const lookahead = workerCount + Math.min(workerCount, EXTRA_LOOKAHEAD);
	const capacity = Math.max(limits.total, limits.encoding * CORES_PER_WORKER);
	let written = 0;
	let framesDone = 0;
	let reported = 0;
	let failure: Error | null = null;
	let wake = (): void => {};

	const fail = (error: Error): void => {
		failure ??= error;
		wake();
	};
	/** The next segment the computer has room for. An encoder takes the place of several copiers. */
	const takeNext = (): VideoSegment | null => {
		let encoding = 0;
		let copying = 0;
		for (const { segment } of workers.values()) {
			if (segment?.splice) copying++;
			else if (segment) encoding++;
		}
		const fits = ({ splice }: VideoSegment): boolean =>
			splice
				? encoding * CORES_PER_WORKER + copying + 1 <= capacity
				: encoding < limits.encoding && (encoding + 1) * CORES_PER_WORKER + copying <= capacity;
		const at = waiting.findIndex((segment) => segment.index < written + lookahead && fits(segment));
		return at < 0 ? null : waiting.splice(at, 1)[0]!;
	};
	const assign = (): void => {
		for (const worker of ready) {
			const segment = takeNext();
			if (!segment) return;
			ready.delete(worker);
			workers.set(worker, { segment, frames: 0 });
			worker.encode(segment);
		}
	};
	const retire = (worker: SegmentWorker, message: string): void => {
		const state = workers.get(worker);
		if (!state) return;
		workers.delete(worker);
		ready.delete(worker);
		worker.terminate();
		framesDone -= state.frames;
		if (state.segment) {
			waiting.push(state.segment);
			waiting.sort((left, right) => left.index - right.index);
		}
		if (
			workers.size === 0 ||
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
		if (event.type === 'segment-frame') {
			state.frames++;
			framesDone++;
			reported = Math.max(reported, framesDone);
			job.onProgress(reported);
			return;
		}
		if (event.type === 'segment-encoded') {
			finished.set(event.segment.index, event.segment);
			workers.set(worker, { segment: null, frames: 0 });
		}
		ready.add(worker);
		assign();
		wake();
	};
	const onAbort = (): void => fail(abortError('Render cancelled'));

	if (job.signal?.aborted) throw abortError('Render cancelled');
	job.signal?.addEventListener('abort', onAbort, { once: true });
	try {
		for (let index = 0; index < workerCount; index++) {
			const worker = openWorker(job, (event) => receive(worker, event));
			workers.set(worker, { segment: null, frames: 0 });
		}
		let stream: string | null = null;
		for (const { index } of segments) {
			while (!finished.has(index)) {
				if (failure) throw failure;
				await new Promise<void>((resolve) => (wake = resolve));
			}
			if (failure) throw failure;
			const segment = finished.get(index)!;
			finished.delete(index);
			// One header describes the whole file, so encoders that disagree cannot share it.
			const config = decoderConfigKey(segment.decoderConfig);
			stream ??= config;
			if (stream !== config) throw new Error('WORKER_RUNTIME_ERROR:encoder-settings-differ');
			yield segment;
			written = index + 1;
			assign();
		}
	} finally {
		job.signal?.removeEventListener('abort', onAbort);
		for (const worker of workers.keys()) worker.terminate();
		workers.clear();
	}
}
