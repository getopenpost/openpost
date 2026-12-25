import { describe, expect, it, vi } from 'vitest';
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { analyzeMediaScenes, detectAdaptiveSceneCuts } from './scene-analysis-client';
import { extractDominantColorsFromImageSource, paletteToColorPhrase } from './dominant-colors';

async function createMultiSceneVideo(
	seconds: number,
	fps: number,
	keyFrameInterval: number
): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({
		target,
		format: new Mp4OutputFormat({ fastStart: 'in-memory' })
	});
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 400_000,
		keyFrameInterval
	});
	output.addVideoTrack(source, { frameRate: fps });
	await output.start();
	const canvas = new OffscreenCanvas(192, 108);
	const ctx = canvas.getContext('2d')!;
	const colors = ['#d02020', '#20c040', '#2040e0', '#f0d020'];
	const totalFrames = seconds * fps;
	for (let frame = 0; frame < totalFrames; frame++) {
		const sec = frame / fps;
		ctx.fillStyle = colors[Math.min(colors.length - 1, Math.floor(sec / 3))]!;
		ctx.fillRect(0, 0, 192, 108);
		const sample = new VideoSample(canvas, { timestamp: sec, duration: 1 / fps });
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

function fakeMedia(id: string, blob: Blob, duration: number, fps: number): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		// SAFETY: scene analysis only reads bytes through getFile.
		fileHandle: {
			kind: 'file',
			name: `${id}.mp4`,
			getFile: async () => new File([blob], `${id}.mp4`, { type: 'video/mp4' })
		} as FileSystemFileHandle,
		fileName: `${id}.mp4`,
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration,
		width: 192,
		height: 108,
		fps,
		codec: 'avc',
		bitrate: 400_000,
		tags: ['video']
	};
}

let createdWorkerCount = 0;
const NativeWorker = globalThis.Worker;

class CountingWorker extends NativeWorker {
	constructor(scriptURL: string | URL, options?: WorkerOptions) {
		super(scriptURL, options);
		createdWorkerCount += 1;
	}
}

describe('scene analysis fast path and worker pooling', () => {
	it('detects scene cuts accurately and reuses one pooled worker across clips', async () => {
		const blob = await createMultiSceneVideo(12, 30, 1);
		const mediaA = fakeMedia(`scene-a-${crypto.randomUUID().slice(0, 8)}`, blob, 12, 30);
		const mediaB = fakeMedia(`scene-b-${crypto.randomUUID().slice(0, 8)}`, blob, 12, 30);

		createdWorkerCount = 0;
		vi.stubGlobal('Worker', CountingWorker);
		try {
			const analysisA = await analyzeMediaScenes(mediaA, { force: true });
			const cutsB = await detectAdaptiveSceneCuts(mediaB);

			// 4 scenes -> 3 cuts near 3s, 6s, 9s.
			expect(analysisA.scenes).toHaveLength(4);
			expect(cutsB).toHaveLength(3);
			for (const [index, expected] of [3, 6, 9].entries()) {
				expect(Math.abs(cutsB[index]!.time - expected)).toBeLessThan(0.4);
			}
			for (const scene of analysisA.scenes) {
				expect(scene.palette?.length).toBeGreaterThan(0);
				expect(paletteToColorPhrase(scene.palette!)).not.toBe('');
			}
			// One pooled worker serves both sequential analyses.
			expect(createdWorkerCount).toBeLessThanOrEqual(1);
		} finally {
			vi.unstubAllGlobals();
		}
	}, 30_000);

	it('extracts dominant colors directly from an OffscreenCanvas without JPEG decoding', () => {
		const canvas = new OffscreenCanvas(64, 64);
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = '#e04020';
		ctx.fillRect(0, 0, 64, 64);
		const bitmapSpy = vi.spyOn(globalThis, 'createImageBitmap');
		const colors = extractDominantColorsFromImageSource(canvas);
		expect(colors.palette.length).toBeGreaterThan(0);
		expect(colors.phrase).not.toBe('');
		expect(bitmapSpy).toHaveBeenCalledTimes(0);
		bitmapSpy.mockRestore();
	});
});
