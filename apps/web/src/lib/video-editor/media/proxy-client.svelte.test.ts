import { afterEach, expect, it, vi } from 'vitest';
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { clearProxyCache, getAutomaticProxy, pauseProxies } from './proxy-client';
import type { ProxyWorkerMessage } from './proxy-protocol';

const FRAMES = 900;
const created: string[] = [];
const activeResumes: Array<() => void> = [];

async function encodeSampleFrames(frameCount: number): Promise<ArrayBuffer> {
	const target = new BufferTarget();
	const output = new Output({ target, format: new Mp4OutputFormat() });
	const source = new VideoSampleSource({ codec: 'avc', bitrate: 200_000 });
	output.addVideoTrack(source, { frameRate: 30 });
	await output.start();
	const canvas = new OffscreenCanvas(160, 90);
	const context = canvas.getContext('2d')!;
	for (let frame = 0; frame < frameCount; frame++) {
		context.fillStyle = `hsl(${frame % 360} 70% 50%)`;
		context.fillRect(0, 0, 160, 90);
		const sample = new VideoSample(canvas, { timestamp: frame / 30, duration: 1 / 30 });
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return target.buffer!;
}

async function longRecording(): Promise<MediaMetadata> {
	const buffer = await encodeSampleFrames(FRAMES);
	const id = `proxy-${crypto.randomUUID()}`;
	created.push(id);
	const file = new File([buffer], `${id}.mp4`, { type: 'video/mp4' });
	return {
		id,
		storageType: 'handle',
		// SAFETY: linked source resolution only calls getFile on the native handle.
		fileHandle: {
			kind: 'file',
			name: file.name,
			getFile: async () => file
		} as FileSystemFileHandle,
		fileName: file.name,
		fileSize: file.size,
		mimeType: 'video/mp4',
		duration: FRAMES / 30,
		width: 160,
		height: 90,
		fps: 30,
		codec: 'avc',
		bitrate: 200_000,
		tags: []
	};
}

function spyWorkerPauseMessages(): boolean[] {
	const postedPauses: boolean[] = [];
	const originalPostMessage = Worker.prototype.postMessage;
	vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
		this: Worker,
		message: ProxyWorkerMessage,
		options?: StructuredSerializeOptions | Transferable[]
	) {
		if ('paused' in message) {
			postedPauses.push(message.paused);
		}
		if (options === undefined) {
			originalPostMessage.call(this, message);
		} else {
			originalPostMessage.call(
				this,
				message,
				Array.isArray(options) ? { transfer: options } : options
			);
		}
	});
	return postedPauses;
}

function pauseForTest(): () => void {
	const resume = pauseProxies();
	activeResumes.push(resume);
	return resume;
}

afterEach(() => {
	for (const resume of activeResumes.splice(0)) resume();
	for (const id of created.splice(0)) clearProxyCache(id);
	vi.restoreAllMocks();
});

it('stops making a preview copy while an export runs and finishes it afterwards', async () => {
	const postedPauses = spyWorkerPauseMessages();
	const media = await longRecording();
	const progress: number[] = [];
	let done = false;
	const proxy = getAutomaticProxy(media, (value) => progress.push(value)).finally(() => {
		done = true;
	});
	await vi.waitFor(() => expect(progress.length).toBeGreaterThan(0), { timeout: 10_000 });

	const endFirstExport = pauseForTest();
	const endSecondExport = pauseForTest();
	expect(postedPauses).toEqual([true]);

	// Ending one nested export twice must remain idempotent and keep the worker paused.
	endFirstExport();
	endFirstExport();
	expect(postedPauses).toEqual([true]);

	// Drain any progress messages already queued before the worker received pause,
	// then run real WebCodecs work and prove no further progress lands while paused.
	await encodeSampleFrames(60);
	const settledCount = progress.length;
	await encodeSampleFrames(60);
	expect(progress).toHaveLength(settledCount);
	expect(done).toBe(false);

	endSecondExport();
	expect(postedPauses).toEqual([true, false]);
	expect((await proxy).size).toBeGreaterThan(0);
	expect(progress.at(-1)).toBeGreaterThan(0.95);
});

it('waits with a preview copy that is asked for during an export', async () => {
	const postedPauses = spyWorkerPauseMessages();
	const media = await longRecording();
	const endExport = pauseForTest();
	const progress: number[] = [];
	let done = false;
	const proxy = getAutomaticProxy(media, (value) => progress.push(value)).finally(() => {
		done = true;
	});

	await vi.waitFor(() => expect(postedPauses).toEqual([true]), { timeout: 10_000 });
	await encodeSampleFrames(60);
	expect(done).toBe(false);
	expect(progress.length).toBeLessThanOrEqual(1);

	endExport();
	expect(postedPauses).toEqual([true, false]);
	expect((await proxy).size).toBeGreaterThan(0);
});
