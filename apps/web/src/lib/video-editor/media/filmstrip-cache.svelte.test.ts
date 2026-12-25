import { afterEach, describe, expect, it, vi } from 'vitest';
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { filmstripCache } from './filmstrip-client';
import { openPersistedFilmstrip } from './filmstrip-persistence';

async function createTestVideo(seconds: number, keyFrameInterval: number): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({
		target,
		format: new Mp4OutputFormat({ fastStart: 'in-memory' })
	});
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 300_000,
		keyFrameInterval
	});
	output.addVideoTrack(source, { frameRate: 2 });
	await output.start();
	const canvas = new OffscreenCanvas(160, 90);
	const ctx = canvas.getContext('2d')!;
	for (let frame = 0; frame < seconds * 2; frame++) {
		ctx.fillStyle = `hsl(${(frame * 17) % 360} 70% 50%)`;
		ctx.fillRect(0, 0, 160, 90);
		const sample = new VideoSample(canvas, { timestamp: frame / 2, duration: 0.5 });
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

function fakeMedia(id: string, blob: Blob, duration: number): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		// SAFETY: filmstrip extraction only calls getFile on a linked handle.
		fileHandle: {
			kind: 'file',
			name: `${id}.mp4`,
			getFile: async () => new File([blob], `${id}.mp4`, { type: 'video/mp4' })
		} as FileSystemFileHandle,
		fileName: `${id}.mp4`,
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration,
		width: 160,
		height: 90,
		fps: 2,
		codec: 'avc',
		bitrate: 300_000,
		tags: ['video']
	};
}

describe('filmstrip OPFS reload cache and incremental extraction', () => {
	const createdIds: string[] = [];

	afterEach(async () => {
		vi.restoreAllMocks();
		for (const id of createdIds.splice(0)) {
			await filmstripCache.clearMedia(id);
		}
		filmstripCache.clearAll();
	});

	it('reuses persisted OPFS frames across reload with zero worker extractions', async () => {
		const id = `fs-reload-${crypto.randomUUID().slice(0, 8)}`;
		createdIds.push(id);
		const blob = await createTestVideo(8, 2);
		const media = fakeMedia(id, blob, 8);

		// First load extracts and persists to OPFS.
		const cold = await filmstripCache.getFilmstrip(media, {
			targetFrameIndices: [0, 3, 6]
		});
		expect(cold.frames.length).toBeGreaterThanOrEqual(8);

		// Wait until index.json is flushed to OPFS.
		await vi.waitFor(async () => {
			const store = await openPersistedFilmstrip(id);
			expect(store?.sortedIndices.length).toBeGreaterThanOrEqual(8);
		});

		// Simulate page reload by clearing all in-memory state and worker pools.
		filmstripCache.clearAll();

		// Spy on Worker creation after reload: zero extraction workers should be spawned.
		const workerCtor = vi.spyOn(globalThis, 'Worker');
		const reloaded = await filmstripCache.getFilmstrip(media, {
			targetFrameIndices: [0, 3, 6]
		});

		expect(reloaded.isComplete).toBe(true);
		expect(reloaded.frames.some((frame) => frame.index === 0)).toBe(true);
		expect(reloaded.frames.some((frame) => frame.index === 3)).toBe(true);
		expect(reloaded.frames.some((frame) => frame.index === 6)).toBe(true);
		expect(workerCtor).toHaveBeenCalledTimes(0);
	}, 30_000);

	it('keeps every thumbnail at its own second when keyframes are far apart', async () => {
		const id = `fs-sparse-${crypto.randomUUID().slice(0, 8)}`;
		createdIds.push(id);
		// Each second has its own color, and only 0, 8 and 16 are keyframes.
		const media = fakeMedia(id, await createTestVideo(24, 8), 24);
		const filmstrip = await filmstripCache.getFilmstrip(media, {
			targetFrameIndices: [4, 12, 20]
		});
		const context = new OffscreenCanvas(1, 1).getContext('2d')!;
		const hueAt = (index: number): number => {
			const frame = filmstrip.frames.find((candidate) => candidate.index === index)!;
			context.drawImage(frame.bitmap!, 0, 0, 1, 1);
			const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => value / 255);
			const max = Math.max(r!, g!, b!);
			const spread = max - Math.min(r!, g!, b!);
			const sector =
				max === r
					? ((g! - b!) / spread) % 6
					: max === g
						? (b! - r!) / spread + 2
						: (r! - g!) / spread + 4;
			return (sector * 60 + 360) % 360;
		};
		for (const index of [4, 12, 20]) {
			const expected = (index * 2 * 17) % 360;
			const distance = Math.abs(((hueAt(index) - expected + 540) % 360) - 180);
			expect(distance, `thumbnail of second ${index}`).toBeLessThan(12);
		}
	}, 30_000);
});
