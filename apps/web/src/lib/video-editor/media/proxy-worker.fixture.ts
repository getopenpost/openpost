import { CanvasSink, VideoSampleSource } from 'mediabunny';
import type { ProxyWorkerMessage } from './proxy-protocol';
import './proxy-worker';

export type ObservedProxyWorkerResponse =
	| { type: 'test:add-settled'; count: number }
	| { type: 'test:pause-settled'; count: number };

let addCount = 0;
let currentNext: Promise<IteratorResult<unknown>> | null = null;
let awaitingAdd = false;
let currentAdd: Promise<void> | null = null;
const addStartedWaiters: Array<() => void> = [];

function notifyAddStarted(): void {
	for (const resolve of addStartedWaiters.splice(0)) resolve();
}

function waitForAddStart(): Promise<void> {
	return new Promise((resolve) => addStartedWaiters.push(resolve));
}

const originalCanvases = CanvasSink.prototype.canvases;
CanvasSink.prototype.canvases = function (
	this: CanvasSink,
	...args: Parameters<CanvasSink['canvases']>
) {
	const generator = originalCanvases.apply(this, args);
	const originalNext = generator.next.bind(generator);
	generator.next = (...nextArgs) => {
		const promise = originalNext(...nextArgs);
		currentNext = promise;
		void promise.then(
			(result) => {
				if (currentNext === promise) currentNext = null;
				if (!result.done) awaitingAdd = true;
			},
			() => {
				if (currentNext === promise) currentNext = null;
			}
		);
		return promise;
	};
	return generator;
};

const originalAdd = VideoSampleSource.prototype.add;
VideoSampleSource.prototype.add = function (
	this: VideoSampleSource,
	...args: Parameters<VideoSampleSource['add']>
) {
	awaitingAdd = false;
	addCount += 1;
	const count = addCount;
	const promise = originalAdd.apply(this, args);
	currentAdd = promise;
	notifyAddStarted();
	void promise.then(
		() => {
			if (currentAdd === promise) currentAdd = null;
			// Schedule after generate()'s continuation runs reportProxyProgress().
			queueMicrotask(() => {
				self.postMessage({ type: 'test:add-settled', count } satisfies ObservedProxyWorkerResponse);
			});
		},
		() => {
			if (currentAdd === promise) currentAdd = null;
		}
	);
	return promise;
};

const productionOnMessage = self.onmessage;
self.onmessage = (event: MessageEvent<ProxyWorkerMessage>): void => {
	productionOnMessage?.call(self, event);
	if ('paused' in event.data && event.data.paused) {
		void settlePause();
	}
};

async function settlePause(): Promise<void> {
	// Paused before the decode/encode loop started: wait for the first frame to enter source.add().
	if (addCount === 0 && currentNext === null && !awaitingAdd && currentAdd === null) {
		await waitForAddStart();
	}
	// A CanvasSink.next() call already in flight still encodes one frame before reaching await mayContinue.
	if (currentNext) {
		const addCountBeforeNext = addCount;
		const result = await currentNext.catch(() => ({ done: true, value: undefined }));
		if (!result.done && addCount === addCountBeforeNext) {
			await waitForAddStart();
		}
	}
	if (awaitingAdd && !currentAdd) {
		await waitForAddStart();
	}
	if (currentAdd) {
		await currentAdd.catch(() => undefined);
	}
	// Flush generate()'s continuation after `await source.add(sample)` so `sample.close()`,
	// `reportProxyProgress(...)`, and `await mayContinue` all run before posting settlement.
	await Promise.resolve();
	await Promise.resolve();
	self.postMessage({
		type: 'test:pause-settled',
		count: addCount
	} satisfies ObservedProxyWorkerResponse);
}
