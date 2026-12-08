import { describe, expect, it } from 'vitest';
import type { EngineTranscriptWord, PCMChunk } from '@openpost/editor-shared/transcript';
import { PcmTranscriptionQueue, RecentWordFilter } from './pcm-transcription-queue';

function chunk(timestamp: number, final = false): PCMChunk {
	return { samples: new Float32Array(160), timestamp, final, totalDuration: 60 };
}

function word(text: string, start: number, end: number): EngineTranscriptWord {
	return { text, start, end };
}

async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(options: { failAt?: number } = {}) {
	let ready = false;
	const started: number[] = [];
	const depths: number[] = [];
	const errors: string[] = [];
	const pending: (() => void)[] = [];
	const queue = new PcmTranscriptionQueue({
		isReady: () => ready,
		transcribe: (next) => {
			started.push(next.timestamp);
			return new Promise<void>((resolve, reject) => {
				pending.push(() =>
					next.timestamp === options.failAt ? reject(new Error('decode failed')) : resolve()
				);
			});
		},
		reportDepth: (depth) => depths.push(depth),
		reportError: (message) => errors.push(message)
	});
	const finishCurrent = async () => {
		pending.shift()?.();
		await settle();
	};
	return {
		queue,
		started,
		depths,
		errors,
		finishCurrent,
		markReady: () => {
			ready = true;
		}
	};
}

describe('PcmTranscriptionQueue', () => {
	it('holds chunks until the model is ready, then transcribes one at a time in arrival order', async () => {
		const { queue, started, depths, finishCurrent, markReady } = setup();
		queue.enqueue(chunk(0));
		queue.enqueue(chunk(30));
		queue.enqueue(chunk(60));
		await settle();
		expect(started).toEqual([]);
		expect(depths).toEqual([1, 2, 3]);

		markReady();
		queue.start();
		await settle();
		expect(started).toEqual([0]);

		await finishCurrent();
		expect(started).toEqual([0, 30]);
		await finishCurrent();
		await finishCurrent();
		expect(started).toEqual([0, 30, 60]);
		expect(depths).toEqual([1, 2, 3, 2, 1, 0]);
	});

	it('pauses after the current chunk and continues on resume', async () => {
		const { queue, started, finishCurrent, markReady } = setup();
		markReady();
		queue.enqueue(chunk(0));
		queue.enqueue(chunk(30));
		await settle();
		queue.pause();

		await finishCurrent();
		expect(started).toEqual([0]);

		queue.resume();
		await settle();
		expect(started).toEqual([0, 30]);
	});

	it('drops queued chunks on reset', async () => {
		const { queue, started, finishCurrent, markReady } = setup();
		queue.enqueue(chunk(0));
		queue.enqueue(chunk(30));
		queue.reset();
		markReady();
		queue.start();
		await finishCurrent();
		expect(started).toEqual([]);

		queue.enqueue(chunk(90));
		await settle();
		expect(started).toEqual([90]);
	});

	it('reports a failed chunk and waits for the next chunk before continuing', async () => {
		const { queue, started, errors, finishCurrent, markReady } = setup({ failAt: 0 });
		markReady();
		queue.enqueue(chunk(0));
		queue.enqueue(chunk(30));
		await settle();

		await finishCurrent();
		expect(errors).toEqual(['decode failed']);
		expect(started).toEqual([0]);

		queue.enqueue(chunk(60, true));
		await settle();
		expect(started).toEqual([0, 30]);
		await finishCurrent();
		expect(started).toEqual([0, 30, 60]);
	});
});

describe('RecentWordFilter', () => {
	it('drops words repeated by an overlapping chunk window', () => {
		const filter = new RecentWordFilter();
		expect(filter.accept([word('Hello', 0, 0.4), word('world.', 0.5, 0.9)])).toEqual([
			word('Hello', 0, 0.4),
			word('world.', 0.5, 0.9)
		]);

		const overlap = filter.accept([
			word('hello', 0.2, 0.5),
			word('World', 0.6, 1.0),
			word('again', 1.1, 1.4)
		]);
		expect(overlap).toEqual([word('again', 1.1, 1.4)]);
	});

	it('keeps a repeated word that neither starts close to nor overlaps the earlier one', () => {
		const filter = new RecentWordFilter();
		filter.accept([word('yes', 0, 0.3)]);
		expect(filter.accept([word('yes', 2, 2.3)])).toEqual([word('yes', 2, 2.3)]);
	});

	it('treats a word within half a second of the same word as a repeat even without overlap', () => {
		const filter = new RecentWordFilter();
		filter.accept([word('go', 1, 1.1)]);
		expect(filter.accept([word('go', 1.45, 1.6)])).toEqual([]);
	});

	it('keeps punctuation-only tokens', () => {
		const filter = new RecentWordFilter();
		filter.accept([word('...', 0, 0.2)]);
		expect(filter.accept([word('...', 0, 0.2)])).toEqual([word('...', 0, 0.2)]);
	});

	it('forgets words that ended more than eight seconds before the newest word', () => {
		const filter = new RecentWordFilter();
		filter.accept([word('alpha', 0, 1)]);
		filter.accept([word('beta', 9, 9.5)]);
		expect(filter.accept([word('alpha', 0.2, 0.8)])).toEqual([word('alpha', 0.2, 0.8)]);
	});

	it('forgets every word on reset', () => {
		const filter = new RecentWordFilter();
		filter.accept([word('alpha', 0, 1)]);
		filter.reset();
		expect(filter.accept([word('alpha', 0, 1)])).toEqual([word('alpha', 0, 1)]);
	});
});
