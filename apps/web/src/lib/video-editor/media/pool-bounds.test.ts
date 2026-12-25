import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { WaveformWorkerRequest, WaveformWorkerResponse } from './waveform-worker';
import { ThumbnailUrlCache } from './thumbnail-url-cache';
import { clearWaveformCache, getWaveform } from './waveform-client';

class MockWaveformWorker {
	static created = 0;
	static active = 0;
	static maxActive = 0;
	onmessage: ((event: MessageEvent<WaveformWorkerResponse>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;

	constructor() {
		MockWaveformWorker.created += 1;
	}

	postMessage(request: WaveformWorkerRequest): void {
		if (request.type !== 'generate') return;
		MockWaveformWorker.active += 1;
		MockWaveformWorker.maxActive = Math.max(
			MockWaveformWorker.maxActive,
			MockWaveformWorker.active
		);
		setTimeout(() => {
			this.onmessage?.(
				new MessageEvent('message', {
					data: {
						type: 'init',
						requestId: request.requestId,
						durationSeconds: 1,
						totalSamples: 10
					}
				})
			);
			this.onmessage?.(
				new MessageEvent('message', {
					data: {
						type: 'chunk',
						requestId: request.requestId,
						startIndex: 0,
						peaks: new Float32Array(10)
					}
				})
			);
			MockWaveformWorker.active -= 1;
			this.onmessage?.(
				new MessageEvent('message', {
					data: {
						type: 'complete',
						requestId: request.requestId,
						maxPeak: 0.5
					}
				})
			);
		}, 15);
	}

	terminate(): void {
		// no-op
	}
}

function fakeAudioMedia(id: string): MediaMetadata {
	const file = new File([new Uint8Array(16)], `${id}.m4a`, { type: 'audio/mp4' });
	return {
		id,
		storageType: 'handle',
		// SAFETY: waveform resolution only calls getFile on a linked handle.
		fileHandle: {
			kind: 'file',
			name: file.name,
			getFile: async () => file
		} as FileSystemFileHandle,
		fileName: file.name,
		fileSize: file.size,
		mimeType: 'audio/mp4',
		duration: 1,
		width: 0,
		height: 0,
		fps: 0,
		codec: 'aac',
		bitrate: 1000,
		tags: ['audio']
	};
}

describe('bounded pools for thumbnails and waveforms', () => {
	const createdMediaIds: string[] = [];

	afterEach(async () => {
		for (const id of createdMediaIds.splice(0)) {
			await clearWaveformCache(id);
		}
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('bounds concurrent ThumbnailUrlCache loads and skips stale queued items', async () => {
		let inFlight = 0;
		let peakInFlight = 0;
		let totalLoaded = 0;
		const published = new Map<string, string | null>();
		const cache = new ThumbnailUrlCache(
			async (id) => {
				inFlight += 1;
				peakInFlight = Math.max(peakInFlight, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 10));
				inFlight -= 1;
				totalLoaded += 1;
				return `https://example.test/${id}.jpg`;
			},
			(id, url) => published.set(id, url),
			4
		);

		const allIds = Array.from({ length: 24 }, (_, i) => `item-${i}`);
		cache.sync(allIds, 1);
		// Immediately narrow to only 6 active items before queued ones start.
		cache.sync(allIds.slice(0, 6), 1);

		await vi.waitFor(() => expect(published.get('item-5')).toBe('https://example.test/item-5.jpg'));
		await new Promise((resolve) => setTimeout(resolve, 40));

		expect(peakInFlight).toBeLessThanOrEqual(4);
		expect(totalLoaded).toBeLessThanOrEqual(10);
		cache.dispose();
	});

	it('reuses pooled waveform workers and caps concurrency to 2 across 6 simultaneous decodes', async () => {
		MockWaveformWorker.created = 0;
		MockWaveformWorker.active = 0;
		MockWaveformWorker.maxActive = 0;
		vi.stubGlobal('Worker', MockWaveformWorker);

		const items = Array.from({ length: 6 }, (_, i) => {
			const id = `wf-pool-${crypto.randomUUID().slice(0, 8)}-${i}`;
			createdMediaIds.push(id);
			return fakeAudioMedia(id);
		});

		const results = await Promise.all(items.map((media) => getWaveform(media)));
		expect(results.every((data) => data.isComplete)).toBe(true);
		expect(MockWaveformWorker.maxActive).toBeLessThanOrEqual(2);
		expect(MockWaveformWorker.created).toBeLessThanOrEqual(2);
	});
});
