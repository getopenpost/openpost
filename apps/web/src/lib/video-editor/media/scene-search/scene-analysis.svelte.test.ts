import { describe, expect, it, vi } from 'vitest';
import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSource
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { analyzeMediaScenes, detectAdaptiveSceneCuts } from './scene-analysis-client';
import { extractDominantColorsFromImageSource, paletteToColorPhrase } from './dominant-colors';
import {
	detectSceneCutsFast,
	detectSceneCutsReference,
	SCENE_FEATURE_WIDTH
} from './scene-cut-detection';

function createDetailedTexture(): OffscreenCanvas {
	const canvas = new OffscreenCanvas(512, 288);
	const ctx = canvas.getContext('2d')!;
	const colors = ['#1d4ed8', '#dc2626', '#15803d', '#ca8a04', '#7e22ce', '#0f766e', '#ea580c'];
	for (let y = 0; y < 288; y += 24) {
		for (let x = 0; x < 512; x += 24) {
			ctx.fillStyle = colors[(x / 24 + (y / 24) * 3) % colors.length]!;
			ctx.fillRect(x, y, 22, 22);
			ctx.fillStyle = '#f8fafc';
			ctx.fillRect(x + 6, y + 6, 8, 8);
		}
	}
	return canvas;
}

async function encodeSyntheticClip(
	seconds: number,
	fps: number,
	keyFrameInterval: number,
	drawFrame: (ctx: OffscreenCanvasRenderingContext2D, frame: number, sec: number) => void,
	forcedKeyFrames?: ReadonlySet<number>
): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({
		target,
		format: new Mp4OutputFormat({ fastStart: 'in-memory' })
	});
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 500_000,
		keyFrameInterval
	});
	output.addVideoTrack(source, { frameRate: fps });
	await output.start();
	const canvas = new OffscreenCanvas(192, 108);
	const ctx = canvas.getContext('2d')!;
	const totalFrames = Math.round(seconds * fps);
	for (let frame = 0; frame < totalFrames; frame++) {
		const sec = frame / fps;
		drawFrame(ctx, frame, sec);
		const sample = new VideoSample(canvas, { timestamp: sec, duration: 1 / fps });
		if (forcedKeyFrames?.has(frame)) {
			await source.add(sample, { keyFrame: true });
		} else {
			await source.add(sample);
		}
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

async function compareFastAgainstReference(
	blob: Blob,
	fps: number
): Promise<{
	refTimes: number[];
	fastTimes: number[];
}> {
	const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
	try {
		const track = (await input.getPrimaryVideoTrack())!;
		const durationSec = await track.computeDuration();
		const [squareWidth, squareHeight, rotation, config] = await Promise.all([
			track.getSquarePixelWidth(),
			track.getSquarePixelHeight(),
			track.getRotation(),
			track.getDecoderConfig()
		]);
		const rotated = Math.abs(Math.round(rotation / 90)) % 2 === 1;
		const displayWidth = rotated ? squareHeight : squareWidth;
		const displayHeight = rotated ? squareWidth : squareHeight;
		const featureHeight = Math.max(
			2,
			Math.round((SCENE_FEATURE_WIDTH * displayHeight) / Math.max(1, displayWidth))
		);
		const refCuts = await detectSceneCutsReference(track, durationSec, { aborted: false });
		const fast = await detectSceneCutsFast(
			track,
			config!,
			durationSec,
			SCENE_FEATURE_WIDTH,
			featureHeight,
			rotation,
			{ aborted: false }
		);
		expect(fast).not.toBeNull();
		const refTimes = refCuts.map((cut) => cut.time);
		const fastTimes = fast!.cuts.map((cut) => cut.time);
		expect(fastTimes).toHaveLength(refTimes.length);
		const frameTol = 1 / fps + 0.005;
		for (let i = 0; i < refTimes.length; i++) {
			expect(Math.abs(fastTimes[i]! - refTimes[i]!)).toBeLessThanOrEqual(frameTol);
		}
		return { refTimes, fastTimes };
	} finally {
		input.dispose();
	}
}

async function createMultiSceneVideo(
	seconds: number,
	fps: number,
	keyFrameInterval: number
): Promise<Blob> {
	const colors = ['#d02020', '#20c040', '#2040e0', '#f0d020'];
	return encodeSyntheticClip(seconds, fps, keyFrameInterval, (ctx, _frame, sec) => {
		ctx.fillStyle = colors[Math.min(colors.length - 1, Math.floor(sec / 3))]!;
		ctx.fillRect(0, 0, 192, 108);
	});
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

	it('matches reference full decode on pans, shake, fades, flashes, A-B-A cutaways, and rapid cuts', async () => {
		const fps = 30;
		const texture = createDetailedTexture();

		// 1. Slow pan over detailed texture (no cuts, fixed GOP + early keyframe).
		const slowPan = await encodeSyntheticClip(
			6,
			fps,
			5,
			(ctx, _frame, sec) => {
				ctx.drawImage(
					texture,
					Math.min(300, sec * 40),
					Math.min(160, sec * 15),
					192,
					108,
					0,
					0,
					192,
					108
				);
			},
			new Set([60])
		);
		expect((await compareFastAgainstReference(slowPan, fps)).fastTimes).toEqual([]);

		// 2. Fast pan over detailed texture (no cuts).
		const fastPan = await encodeSyntheticClip(6, fps, 5, (ctx, _frame, sec) => {
			const sx = 160 + Math.round(140 * Math.sin(sec * 2.2));
			const sy = 90 + Math.round(70 * Math.cos(sec * 1.7));
			ctx.drawImage(texture, sx, sy, 192, 108, 0, 0, 192, 108);
		});
		expect((await compareFastAgainstReference(fastPan, fps)).fastTimes).toEqual([]);

		// 3. Handheld shake over detailed texture (no cuts).
		const shake = await encodeSyntheticClip(6, fps, 5, (ctx, _frame, sec) => {
			const sx = 160 + Math.round(18 * Math.sin(sec * 11) + 8 * Math.cos(sec * 19));
			const sy = 90 + Math.round(14 * Math.cos(sec * 13) + 6 * Math.sin(sec * 23));
			ctx.drawImage(texture, sx, sy, 192, 108, 0, 0, 192, 108);
		});
		expect((await compareFastAgainstReference(shake, fps)).fastTimes).toEqual([]);

		// 4. Smooth 1.5s crossfade (no false cuts).
		const fade = await encodeSyntheticClip(6, fps, 5, (ctx, _frame, sec) => {
			const alpha = sec < 2 ? 0 : sec > 3.5 ? 1 : (sec - 2) / 1.5;
			ctx.fillStyle = '#1e3a8a';
			ctx.fillRect(0, 0, 192, 108);
			ctx.globalAlpha = alpha;
			ctx.fillStyle = '#dc2626';
			ctx.fillRect(0, 0, 192, 108);
			ctx.globalAlpha = 1;
		});
		await compareFastAgainstReference(fade, fps);

		// 5. Single-frame white flash (rejected).
		const flash = await encodeSyntheticClip(5.5, fps, 5, (ctx, frame) => {
			ctx.fillStyle = frame === 75 ? '#ffffff' : '#1e3a8a';
			ctx.fillRect(0, 0, 192, 108);
		});
		expect((await compareFastAgainstReference(flash, fps)).fastTimes).toEqual([]);

		// 6. A-B-A with 1s cutaway inside a single 5s fixed GOP.
		const abaFixed = await encodeSyntheticClip(5.5, fps, 5, (ctx, _frame, sec) => {
			ctx.fillStyle = sec >= 1.5 && sec < 2.5 ? '#dc2626' : '#1e3a8a';
			ctx.fillRect(0, 0, 192, 108);
		});
		expect((await compareFastAgainstReference(abaFixed, fps)).fastTimes).toHaveLength(2);

		// 7. Three cuts within 2s inside a single 5s fixed GOP (1.0s, 1.6s, 2.2s).
		const threeCuts = await encodeSyntheticClip(5.5, fps, 5, (ctx, _frame, sec) => {
			ctx.fillStyle =
				sec < 1.0 ? '#1e3a8a' : sec < 1.6 ? '#dc2626' : sec < 2.2 ? '#16a34a' : '#eab308';
			ctx.fillRect(0, 0, 192, 108);
		});
		expect((await compareFastAgainstReference(threeCuts, fps)).fastTimes).toHaveLength(3);
	}, 60_000);
});
