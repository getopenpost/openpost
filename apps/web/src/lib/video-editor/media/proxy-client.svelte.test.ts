import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { clearProxyCache, getAutomaticProxy, pauseProxies } from './proxy-client';
import type { ProxyWorkerMessage, ProxyWorkerResponse } from './proxy-protocol';
import type { ObservedProxyWorkerResponse } from './proxy-worker.fixture';

const FRAMES = 900;
const created: string[] = [];
const activeResumes: Array<() => void> = [];
const NativeWorker = globalThis.Worker;

type TestWorkerInbound = ProxyWorkerResponse | ObservedProxyWorkerResponse;

class ObservedProxyWorker extends NativeWorker {
	static instances: ObservedProxyWorker[] = [];
	readonly postedPauses: boolean[] = [];
	addCount = 0;
	private pauseSettledWaiters: Array<{
		resolve: (addCount: number) => void;
		reject: (error: Error) => void;
	}> = [];
	private pauseSettledCount: number | null = null;
	private pauseError: Error | null = null;
	private clientOnMessage: Worker['onmessage'] = null;

	constructor(scriptURL: string | URL, options?: WorkerOptions) {
		const target = String(scriptURL).includes('proxy-worker')
			? new URL('./proxy-worker.fixture.ts', import.meta.url)
			: scriptURL;
		super(target, options);
		ObservedProxyWorker.instances.push(this);
		this.addEventListener('message', (event: MessageEvent<TestWorkerInbound>) => {
			const data = event.data;
			if (data?.type === 'test:add-settled') {
				this.addCount = data.count;
				return;
			}
			if (data?.type === 'test:pause-settled') {
				this.addCount = data.count;
				this.pauseSettledCount = data.count;
				for (const waiter of this.pauseSettledWaiters.splice(0)) waiter.resolve(data.count);
				return;
			}
			if (data?.type === 'error') {
				const error = new Error(data.message);
				this.pauseError = error;
				for (const waiter of this.pauseSettledWaiters.splice(0)) waiter.reject(error);
			}
			this.clientOnMessage?.call(this, event);
		});
	}

	override get onmessage(): Worker['onmessage'] {
		return this.clientOnMessage;
	}

	override set onmessage(handler: Worker['onmessage']) {
		this.clientOnMessage = handler;
	}

	override postMessage(
		message: ProxyWorkerMessage,
		options?: StructuredSerializeOptions | Transferable[]
	): void {
		if ('paused' in message) {
			if (message.paused) this.pauseSettledCount = null;
			this.postedPauses.push(message.paused);
		}
		if (options === undefined) {
			super.postMessage(message);
		} else {
			super.postMessage(message, Array.isArray(options) ? { transfer: options } : options);
		}
	}

	waitForPauseSettled(): Promise<number> {
		if (this.pauseError) return Promise.reject(this.pauseError);
		if (this.pauseSettledCount !== null) return Promise.resolve(this.pauseSettledCount);
		return new Promise((resolve, reject) => this.pauseSettledWaiters.push({ resolve, reject }));
	}
}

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

function pauseForTest(): () => void {
	const resume = pauseProxies();
	activeResumes.push(resume);
	return resume;
}

beforeEach(() => {
	ObservedProxyWorker.instances = [];
	vi.stubGlobal('Worker', ObservedProxyWorker);
});

afterEach(() => {
	for (const resume of activeResumes.splice(0)) resume();
	for (const id of created.splice(0)) clearProxyCache(id);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('stops making a preview copy while an export runs and finishes it afterwards', async () => {
	const media = await longRecording();
	const progress: number[] = [];
	let done = false;
	const proxy = getAutomaticProxy(media, (value) => progress.push(value)).finally(() => {
		done = true;
	});
	await vi.waitFor(() => expect(progress.length).toBeGreaterThan(0), { timeout: 10_000 });
	const worker = ObservedProxyWorker.instances.at(-1)!;

	const endFirstExport = pauseForTest();
	const endSecondExport = pauseForTest();
	expect(worker.postedPauses).toEqual([true]);

	// Ending one nested export twice must remain idempotent and keep the worker paused.
	endFirstExport();
	endFirstExport();
	expect(worker.postedPauses).toEqual([true]);

	// Wait for the worker to finish any frame already in flight and reach `await mayContinue`.
	const settledAddCount = await worker.waitForPauseSettled();
	expect(settledAddCount).toBeLessThan(FRAMES);
	const settledProgressCount = progress.length;

	// Run real WebCodecs work while paused and prove neither encoding nor progress advances.
	await encodeSampleFrames(60);
	expect(worker.addCount).toBe(settledAddCount);
	expect(progress).toHaveLength(settledProgressCount);
	expect(done).toBe(false);

	endSecondExport();
	expect(worker.postedPauses).toEqual([true, false]);
	expect((await proxy).size).toBeGreaterThan(0);
	expect(worker.addCount).toBe(FRAMES);
	expect(progress.at(-1)).toBeGreaterThan(0.95);
});

it('waits with a preview copy that is asked for during an export', async () => {
	const media = await longRecording();
	const endExport = pauseForTest();
	const progress: number[] = [];
	let done = false;
	const proxy = getAutomaticProxy(media, (value) => progress.push(value)).finally(() => {
		done = true;
	});

	await vi.waitFor(() => expect(ObservedProxyWorker.instances).toHaveLength(1), {
		timeout: 10_000
	});
	const worker = ObservedProxyWorker.instances[0]!;
	await vi.waitFor(() => expect(worker.postedPauses).toEqual([true]), { timeout: 10_000 });

	const settledAddCount = await worker.waitForPauseSettled();
	expect(settledAddCount).toBe(1);
	const settledProgressCount = progress.length;
	expect(settledProgressCount).toBeLessThanOrEqual(1);

	await encodeSampleFrames(60);
	expect(worker.addCount).toBe(settledAddCount);
	expect(progress).toHaveLength(settledProgressCount);
	expect(done).toBe(false);

	endExport();
	expect(worker.postedPauses).toEqual([true, false]);
	expect((await proxy).size).toBeGreaterThan(0);
	expect(worker.addCount).toBe(FRAMES);
});
