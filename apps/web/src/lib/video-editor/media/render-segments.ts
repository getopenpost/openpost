/**
 * Splits a rendered video into segments that several workers compose and encode at once. Each
 * segment starts on a key frame of its own encoder, so the packets join into one stream.
 */
import type { VideoCodec } from 'mediabunny';
import { abortError } from '@openpost/editor-shared/abort';
import { decoderConfigKey } from '../export/instant-sources';
import type { ExportContainer } from '../export/container-formats';
import type { Project } from '../project/types';

/** Seconds between key frames. Segments start on one, so joining them keeps the cadence. */
export const KEY_FRAME_SECONDS = 2;
const MIN_SEGMENT_SECONDS = 4;
const MAX_SEGMENT_SECONDS = 10;
const MAX_WORKERS = 6;
/** One worker keeps about two cores busy with a software encoder; the rest stays free for the page. */
const CORES_PER_WORKER = 2.5;
const LOW_MEMORY_GB = 4;

export interface VideoSegment {
	index: number;
	/** First output frame; frame 0 is the start of the exported range. */
	firstFrame: number;
	frameCount: number;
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
}

export interface EncodedVideoSegment {
	index: number;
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
	signal?: AbortSignal;
	onProgress: (framesDone: number) => void;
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

export function segmentWorkerCount(cores: number, memoryGb: number | undefined): number {
	const limit = memoryGb !== undefined && memoryGb <= LOW_MEMORY_GB ? 2 : MAX_WORKERS;
	return Math.max(1, Math.min(limit, Math.floor(cores / CORES_PER_WORKER)));
}

/** Cut at key-frame times. Short videos get shorter segments, so every worker has some to do. */
export function planVideoSegments(
	totalFrames: number,
	fps: number,
	workers: number
): VideoSegment[] {
	const share = totalFrames / fps / (workers * 2);
	const seconds =
		workers === 1
			? MAX_SEGMENT_SECONDS
			: Math.min(
					MAX_SEGMENT_SECONDS,
					Math.max(MIN_SEGMENT_SECONDS, Math.ceil(share / KEY_FRAME_SECONDS) * KEY_FRAME_SECONDS)
				);
	const segments: VideoSegment[] = [];
	let firstFrame = 0;
	while (firstFrame < totalFrames) {
		const index = segments.length;
		// The first frame at or after a key-frame time, also when the rate is fractional.
		const end = Math.min(totalFrames, Math.ceil((index + 1) * seconds * fps - 1e-6));
		segments.push({ index, firstFrame, frameCount: end - firstFrame });
		firstFrame = end;
	}
	return segments;
}

/**
 * Hands segments to workers and yields them in order. A worker that fails gives its segment back
 * to the others, because a computer can refuse a further encoder while the open ones keep going.
 */
export async function* encodeSegmentsInWorkers(
	job: VideoSegmentJob,
	workerCount: number,
	openWorker: OpenSegmentWorker
): AsyncGenerator<EncodedVideoSegment> {
	const segments = planVideoSegments(job.totalFrames, job.project.metadata.fps, workerCount);
	const waiting = [...segments];
	const finished = new Map<number, EncodedVideoSegment>();
	const workers = new Map<SegmentWorker, { segment: VideoSegment | null; frames: number }>();
	const ready = new Set<SegmentWorker>();
	// Finished segments wait in memory for the ones before them.
	const lookahead = Math.min(workerCount, segments.length) * 2;
	let written = 0;
	let framesDone = 0;
	let reported = 0;
	let failure: Error | null = null;
	let wake = (): void => {};

	const fail = (error: Error): void => {
		failure ??= error;
		wake();
	};
	const assign = (): void => {
		for (const worker of ready) {
			const segment = waiting[0];
			if (!segment || segment.index >= written + lookahead) return;
			waiting.shift();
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
		if (workers.size === 0 || message.startsWith('WORKER_REQUIRES_MAIN_THREAD:'))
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
		for (let index = 0; index < Math.min(workerCount, segments.length); index++) {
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
