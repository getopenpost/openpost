import { describe, expect, it, vi } from 'vitest';
import type { Project } from '../project/types';
import {
	encodeSegmentsInWorkers,
	planVideoSegments,
	segmentWorkerCount,
	segmentWorkerLimits,
	type EncodedVideoSegment,
	type OpenSegmentWorker,
	type SegmentWorkerEvent,
	type VideoSegment,
	type VideoSegmentJob
} from './render-segments';

class FakeWorker {
	asked: VideoSegment[] = [];
	terminated = false;
	constructor(readonly emit: (event: SegmentWorkerEvent) => void) {}
	encode(segment: VideoSegment): void {
		this.asked.push(segment);
	}
	terminate(): void {
		this.terminated = true;
	}
	finish(codec = 'avc1'): void {
		const { index } = this.asked.at(-1)!;
		this.emit({ type: 'segment-encoded', segment: encoded(index, codec) });
	}
}

function encoded(index: number, codec = 'avc1'): EncodedVideoSegment {
	return { index, encodedFrames: 0, decoderConfig: { codec }, packets: [] };
}

function start(seconds: number, workerCount: number, signal?: AbortSignal) {
	const project: Project = {
		id: 'p',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: seconds,
		metadata: { width: 64, height: 64, fps: 30 }
	};
	const workers: FakeWorker[] = [];
	const openWorker: OpenSegmentWorker = (_job, emit) => {
		const worker = new FakeWorker(emit);
		workers.push(worker);
		return worker;
	};
	const onProgress = vi.fn<(frames: number) => void>();
	const job: VideoSegmentJob = {
		project,
		settings: {
			format: 'mp4',
			codec: 'avc',
			bitrate: 1,
			width: 64,
			height: 64,
			startFrame: 0,
			burnSubtitles: false
		},
		totalFrames: seconds * 30,
		signal,
		onProgress
	};
	const written: number[] = [];
	const done = (async () => {
		for await (const segment of encodeSegmentsInWorkers(
			job,
			{ total: workerCount, encoding: workerCount },
			openWorker
		))
			written.push(segment.index);
	})();
	// Failures are asserted later in each test; this keeps an early one from being unhandled.
	done.catch(() => undefined);
	return { workers, written, done, onProgress };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('video segments', () => {
	it.each([
		{ frames: 450, fps: 30, workers: 4 },
		{ frames: 36_000, fps: 30, workers: 4 },
		{ frames: 1799, fps: 30_000 / 1001, workers: 3 },
		{ frames: 7, fps: 25, workers: 4 }
	])('covers $frames frames once and cuts only on key frames', ({ frames, fps, workers }) => {
		const segments = planVideoSegments([{ firstFrame: 0, frameCount: frames }], fps, workers);
		let next = 0;
		for (const segment of segments) {
			expect(segment.firstFrame).toBe(next);
			// The first frame at or after an even second is where a single encoder puts a key frame.
			const seconds = segment.firstFrame / fps;
			expect(seconds % 2).toBeLessThan(1 / fps);
			next += segment.frameCount;
		}
		expect(next).toBe(frames);
	});

	it('gives every worker part of a short video', () => {
		expect(planVideoSegments([{ firstFrame: 0, frameCount: 15 * 30 }], 30, 4)).toHaveLength(4);
	});

	it('leaves cores and memory free on small computers', () => {
		expect(segmentWorkerCount(4, 8)).toBe(1);
		expect(segmentWorkerCount(16, 4)).toBe(2);
		expect(segmentWorkerCount(8, 8)).toBe(3);
		expect(segmentWorkerCount(32, undefined)).toBe(6);
	});

	it('opens copying workers for the memory there is', () => {
		const copying = (memoryGb?: number) => segmentWorkerLimits(16, memoryGb, true).total;
		expect([4, 8, undefined, 16].map(copying)).toEqual([2, 8, 8, 12]);
	});

	it('writes segments in order and does not run far ahead of an unfinished one', async () => {
		const { workers, written, done } = start(200, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		// Worker 0 holds segment 0 while worker 1 keeps finishing later ones.
		while (workers[1]!.asked.length < 10) {
			const before = workers[1]!.asked.length;
			workers[1]!.finish();
			await settle();
			if (workers[1]!.asked.length === before) break;
		}
		expect(written).toEqual([]);
		expect(workers[1]!.asked.map((segment) => segment.index)).toEqual([1, 2, 3]);
		workers[0]!.finish();
		await settle();
		expect(written).toEqual([0, 1, 2, 3]);
		for (let round = 0; round < 20 && written.length < 20; round++) {
			for (const worker of workers)
				if (!written.includes(worker.asked.at(-1)!.index)) worker.finish();
			await settle();
		}
		await done;
		expect(written).toEqual([...Array(20).keys()]);
		expect(workers.every((worker) => worker.terminated)).toBe(true);
	});

	it('gives the segment of a failed worker to the others without moving progress back', async () => {
		const { workers, written, done, onProgress } = start(16, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		const lost = workers[1]!.asked[0]!;
		for (let frame = 0; frame < 5; frame++) workers[1]!.emit({ type: 'segment-frame' });
		workers[1]!.emit({ type: 'error', error: 'Encoder creation error' });
		expect(workers[1]!.terminated).toBe(true);
		for (let index = 0; index < 4; index++) {
			workers[0]!.emit({ type: 'segment-frame' });
			workers[0]!.finish();
			await settle();
		}
		await done;
		expect(workers[0]!.asked.map((segment) => segment.index)).toContain(lost.index);
		expect(written).toEqual([0, 1, 2, 3]);
		const reports = onProgress.mock.calls.map(([frames]) => frames);
		expect(reports).toEqual([...reports].sort((left, right) => left - right));
	});

	it('reports the failure once no worker is left', async () => {
		const { workers, done } = start(16, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		for (const worker of workers) worker.emit({ type: 'error', error: 'Source is missing' });
		await expect(done).rejects.toThrow('Source is missing');
	});

	it('refuses to join encoders that describe their streams differently', async () => {
		const { workers, done } = start(16, 2);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		workers[0]!.finish('avc1.640028');
		workers[1]!.finish('avc1.42001f');
		await expect(done).rejects.toThrow('WORKER_RUNTIME_ERROR:encoder-settings-differ');
		expect(workers.every((worker) => worker.terminated)).toBe(true);
	});

	it('stops every worker when the export is cancelled', async () => {
		const controller = new AbortController();
		const { workers, done } = start(60, 3, controller.signal);
		for (const worker of workers) worker.emit({ type: 'segment-ready' });
		controller.abort();
		await expect(done).rejects.toMatchObject({ name: 'AbortError' });
		expect(workers).toHaveLength(3);
		expect(workers.every((worker) => worker.terminated)).toBe(true);
	});
});
