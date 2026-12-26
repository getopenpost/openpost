/**
 * Verifies incremental damage-tracked planar compositing matches full-frame planar compositing
 * bit-for-bit across static frames, camera bubbles with rounded corners, appearing/disappearing
 * captions, and SIMD video diffing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import type { Project, TimelineItem } from '../project/types.ts';
import { analyzeTimelineStatics } from '../export/static-plan.ts';
import { CanvasStackCompositor } from './canvas-stack-compositor.ts';
import { VIDEO_COLOR_SPACE } from './planar-picture.ts';
import { mediaPool } from './pool.svelte.ts';
import { renderMultiTrackVideoArtifact, TimelineSegmentRenderer } from './render-export.ts';
import { encodeSegmentsInWorkers, type OpenSegmentWorker } from './render-segments.ts';
import {
	VideoPictureComposer,
	type PictureLayer,
	type PictureStep
} from './video-picture-composer.ts';

const WIDTH = 640;
const HEIGHT = 360;

// SAFETY: tests supply the fields each item kind needs.
const item = (changes: Partial<TimelineItem> = {}): TimelineItem =>
	({
		id: 'clip',
		type: 'video',
		trackId: 'v1',
		label: 'Clip',
		from: 0,
		durationInFrames: 100,
		...changes
	}) as TimelineItem;

function makeScene(width: number, height: number, seed: number): Uint8Array<ArrayBuffer> {
	const planes = new Uint8Array((width * height * 3) / 2);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			planes[y * width + x] =
				32 + Math.round(160 * (0.5 + 0.5 * Math.sin((x + seed * 7) * 0.03 + y * 0.02)));
		}
	}
	const uOff = width * height;
	const vOff = uOff + (width * height) / 4;
	const cw = width / 2;
	const ch = height / 2;
	for (let y = 0; y < ch; y++) {
		for (let x = 0; x < cw; x++) {
			planes[uOff + y * cw + x] = 96 + ((x + seed * 3) & 63);
			planes[vOff + y * cw + x] = 96 + ((y + seed * 5) & 63);
		}
	}
	return planes;
}

function paintBox(
	planes: Uint8Array,
	width: number,
	height: number,
	x0: number,
	y0: number,
	w: number,
	h: number,
	luma: number,
	uVal: number,
	vVal: number
): void {
	for (let y = y0; y < y0 + h; y++) {
		for (let x = x0; x < x0 + w; x++) planes[y * width + x] = luma;
	}
	const uOff = width * height;
	const vOff = uOff + (width * height) / 4;
	const cw = width / 2;
	for (let y = y0 >> 1; y < (y0 + h) >> 1; y++) {
		for (let x = x0 >> 1; x < (x0 + w) >> 1; x++) {
			planes[uOff + y * cw + x] = uVal;
			planes[vOff + y * cw + x] = vVal;
		}
	}
}

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
	expect(actual.length).toBe(expected.length);
	for (let i = 0; i < actual.length; i++) {
		if (actual[i] !== expected[i]) {
			throw new Error(`Byte mismatch at ${i}: got ${actual[i]}, expected ${expected[i]}`);
		}
	}
}

describe('incremental damage-tracked planar compositing', () => {
	const frames: VideoFrame[] = [];
	const makeFrame = (
		planes: Uint8Array<ArrayBuffer>,
		width: number,
		height: number
	): VideoFrame => {
		const f = new VideoFrame(planes, {
			format: 'I420',
			codedWidth: width,
			codedHeight: height,
			timestamp: 0,
			colorSpace: VIDEO_COLOR_SPACE
		});
		frames.push(f);
		return f;
	};

	const makeCoverCanvas = (text: string, color: string): OffscreenCanvas => {
		const c = new OffscreenCanvas(320, 64);
		const ctx = c.getContext('2d')!;
		ctx.clearRect(0, 0, 320, 64);
		ctx.fillStyle = color;
		ctx.fillRect(10, 10, 300, 44);
		ctx.fillStyle = '#ffffff';
		ctx.font = 'bold 24px sans-serif';
		ctx.fillText(text, 24, 40);
		return c;
	};

	let canvas: OffscreenCanvas;
	let stack: CanvasStackCompositor;
	let incComposer: VideoPictureComposer;
	let fullComposer: VideoPictureComposer;

	beforeAll(() => {
		canvas = new OffscreenCanvas(WIDTH, HEIGHT);
		stack = new CanvasStackCompositor(canvas, true, {
			referenceSize: { width: WIDTH, height: HEIGHT }
		});
		incComposer = new VideoPictureComposer(WIDTH, HEIGHT, () => stack);
		fullComposer = new VideoPictureComposer(WIDTH, HEIGHT, () => stack);
	});

	afterAll(() => {
		for (const f of frames) f.close();
		incComposer.dispose();
		fullComposer.dispose();
		stack.dispose();
	});

	async function fullComposeBytes(steps: PictureStep[], frame: number): Promise<Uint8Array> {
		const vf = await fullComposer.compose(steps, frame, '#26324a');
		if (!vf) throw new Error('Expected planar full compose');
		const out = new Uint8Array(vf.allocationSize());
		await vf.copyTo(out);
		vf.close();
		return out;
	}

	it('matches full compositing bit-for-bit across screen diff, camera bubble, and captions', async () => {
		const srcW = 960;
		const srcH = 540;
		const baseScreen = makeScene(srcW, srcH, 1);
		const screen0 = makeFrame(baseScreen.slice(), srcW, srcH);

		// Frame 1: only a small cursor box changes on the large screen recording.
		const screen1Data = baseScreen.slice();
		paintBox(screen1Data, srcW, srcH, 160, 128, 32, 32, 220, 40, 210);
		const screen1 = makeFrame(screen1Data, srcW, srcH);

		// Frame 2: same screen1 (0 screen changes) + new camera frame + caption appears.
		const screen2 = makeFrame(screen1Data.slice(), srcW, srcH);

		const cam0 = makeFrame(makeScene(320, 180, 10), 320, 180);
		const cam1 = makeFrame(makeScene(320, 180, 11), 320, 180);
		const cam2 = makeFrame(makeScene(320, 180, 12), 320, 180);

		const capCanvas = makeCoverCanvas('Hello world', '#101010');

		const screenLayer = (vf: VideoFrame): PictureLayer => ({
			source: { source: vf, width: srcW, height: srcH, opaque: true, turns: 0 },
			item: item({
				id: 'screen',
				type: 'video',
				transform: { x: 0, y: 0, width: WIDTH * 0.86, height: HEIGHT * 0.86, cornerRadius: 16 }
			}),
			alpha: 1
		});
		const camLayer = (vf: VideoFrame): PictureLayer => ({
			source: { source: vf, width: 320, height: 180, opaque: true, turns: 0 },
			item: item({
				id: 'cam',
				type: 'video',
				crop: { left: 0.2, right: 0.2, top: 0, bottom: 0 },
				transform: { x: 200, y: 90, width: 160, height: 96, cornerRadius: 48 }
			}),
			alpha: 1
		});
		const capLayer = (rev: number): PictureLayer => ({
			source: { source: capCanvas, width: 320, height: 64, revision: rev },
			item: item({
				id: 'cap-0',
				type: 'text',
				transform: { x: 0, y: 130, width: 320, height: 64 }
			}),
			alpha: 1
		});

		incComposer.resetIncremental();

		// Frame 0: initial full redraw.
		const steps0: PictureStep[] = [screenLayer(screen0), camLayer(cam0)];
		const inc0 = await incComposer.composeIncremental(steps0, 0, '#26324a', undefined, {
			diffThreshold: 0
		});
		expect(inc0).not.toBeNull();
		expect(inc0!.fullRedraw).toBe(true);
		expectBytesEqual(inc0!.planes, await fullComposeBytes(steps0, 0));

		// Frame 1: exact same frames -> 0 changed MBs!
		const inc1Same = await incComposer.composeIncremental(steps0, 1, '#26324a', undefined, {
			diffThreshold: 0
		});
		expect(inc1Same).not.toBeNull();
		expect(inc1Same!.changedCount).toBe(0);
		expect(inc1Same!.fullRedraw).toBe(false);
		expectBytesEqual(inc1Same!.planes, await fullComposeBytes(steps0, 1));

		// Frame 2: small screen cursor change + new camera bubble frame.
		const steps2: PictureStep[] = [screenLayer(screen1), camLayer(cam1)];
		const inc2 = await incComposer.composeIncremental(steps2, 2, '#26324a', undefined, {
			diffThreshold: 0
		});
		expect(inc2).not.toBeNull();
		expect(inc2!.fullRedraw).toBe(false);
		expect(inc2!.changedCount).toBeGreaterThan(0);
		expect(inc2!.changedCount).toBeLessThan(inc2!.mbCount * 0.25);
		expectBytesEqual(inc2!.planes, await fullComposeBytes(steps2, 2));

		// Frame 3: screen unchanged (new VideoFrame object with identical pixels), camera updates, caption appears!
		const steps3: PictureStep[] = [screenLayer(screen2), camLayer(cam2), capLayer(1)];
		const inc3 = await incComposer.composeIncremental(steps3, 3, '#26324a', undefined, {
			diffThreshold: 0
		});
		expect(inc3).not.toBeNull();
		expect(inc3!.fullRedraw).toBe(false);
		expect(inc3!.changedCount).toBeLessThan(inc3!.mbCount * 0.45);
		expectBytesEqual(inc3!.planes, await fullComposeBytes(steps3, 3));

		// Frame 4: caption disappears (removed layer cleanly restored to screen + background)!
		const steps4: PictureStep[] = [screenLayer(screen2), camLayer(cam2)];
		const inc4 = await incComposer.composeIncremental(steps4, 4, '#26324a', undefined, {
			diffThreshold: 0
		});
		expect(inc4).not.toBeNull();
		expect(inc4!.fullRedraw).toBe(false);
		expectBytesEqual(inc4!.planes, await fullComposeBytes(steps4, 4));
	});

	it('bounds error under 1-2 level source flicker and never drifts across 320 frames', async () => {
		const srcW = WIDTH;
		const srcH = HEIGHT;
		const base = makeScene(srcW, srcH, 7);
		const layerFor = (vf: VideoFrame): PictureLayer => ({
			source: { source: vf, width: srcW, height: srcH, opaque: true, turns: 0 },
			item: item({
				id: 'paused-screen',
				type: 'video',
				transform: { x: 0, y: 0, width: WIDTH, height: HEIGHT }
			}),
			alpha: 1
		});

		incComposer.resetIncremental();
		let maxAbsDiff = 0;
		let zeroChangeFrames = 0;
		const totalFrames = 320;
		const pixels = base.slice();

		for (let f = 0; f < totalFrames; f++) {
			// Slow 1-level ramp in a patch + 1-level flicker elsewhere: small deltas must never
			// accumulate unboundedly beyond diffThreshold (2).
			const patchShift = Math.floor(f / 4);
			for (let y = 32; y < 80; y++) {
				for (let x = 48; x < 112; x++) {
					pixels[y * srcW + x] = Math.min(235, base[y * srcW + x]! + patchShift);
				}
			}
			const flicker = f % 2 === 0 ? 0 : 1;
			for (let y = 160; y < 224; y++) {
				for (let x = 200; x < 280; x++) {
					pixels[y * srcW + x] = Math.min(235, base[y * srcW + x]! + flicker);
				}
			}
			const vf = new VideoFrame(pixels, {
				format: 'I420',
				codedWidth: srcW,
				codedHeight: srcH,
				timestamp: 0,
				colorSpace: VIDEO_COLOR_SPACE
			});
			try {
				const steps: PictureStep[] = [layerFor(vf)];
				const inc = await incComposer.composeIncremental(steps, f, '#000000', undefined, {
					diffThreshold: 2
				});
				expect(inc).not.toBeNull();
				if (inc!.changedCount === 0) zeroChangeFrames++;
				// Check exact bound every 16 frames and on the final frame.
				if (f % 16 === 0 || f === totalFrames - 1) {
					const full = await fullComposeBytes(steps, f);
					for (let i = 0; i < full.length; i++) {
						const d = Math.abs(inc!.planes[i]! - full[i]!);
						if (d > maxAbsDiff) maxAbsDiff = d;
					}
				}
			} finally {
				vf.close();
			}
		}

		// Flicker-only frames skipped work, while slow ramp refreshed before error exceeded threshold.
		expect(zeroChangeFrames).toBeGreaterThan(200);
		expect(maxAbsDiff).toBeLessThanOrEqual(2);
	});

	it('paints solidColor rectangle shapes identically to full compose on full and partial redraws', async () => {
		const dummyCanvas = new OffscreenCanvas(WIDTH, HEIGHT);
		const backdrop: PictureLayer = {
			source: {
				source: dummyCanvas,
				width: WIDTH,
				height: HEIGHT,
				opaque: true,
				solidColor: '#26324a'
			},
			item: item({
				id: 'solid-bg',
				type: 'shape',
				shapeType: 'rectangle',
				fillType: 'solid',
				fillColor: '#26324a',
				fillEnabled: true,
				strokeEnabled: false,
				transform: { x: 0, y: 0, width: WIDTH, height: HEIGHT }
			}),
			alpha: 1
		};
		const capCanvas = makeCoverCanvas('Hello world', '#101010');
		const capLayer: PictureLayer = {
			source: { source: capCanvas, width: 320, height: 64, revision: 1 },
			item: item({
				id: 'cap-solid',
				type: 'text',
				transform: { x: 0, y: 130, width: 320, height: 64 }
			}),
			alpha: 1
		};

		incComposer.resetIncremental();
		const steps0: PictureStep[] = [backdrop];
		const inc0 = await incComposer.composeIncremental(steps0, 0, '#000000');
		expect(inc0).not.toBeNull();
		expectBytesEqual(inc0!.planes, await fullComposeBytes(steps0, 0));

		const steps1: PictureStep[] = [backdrop, capLayer];
		const inc1 = await incComposer.composeIncremental(steps1, 1, '#000000');
		expect(inc1).not.toBeNull();
		expect(inc1!.fullRedraw).toBe(false);
		expectBytesEqual(inc1!.planes, await fullComposeBytes(steps1, 1));

		const inc2 = await incComposer.composeIncremental(steps0, 2, '#000000');
		expect(inc2).not.toBeNull();
		expect(inc2!.fullRedraw).toBe(false);
		expectBytesEqual(inc2!.planes, await fullComposeBytes(steps0, 2));
	});

	it('exports a trimPathEnd shape drawing over a still photo matching a full render without freezing', async () => {
		const W = 320;
		const H = 180;
		const FPS = 30;
		const TOTAL = 60;

		// Generate a rich still photo blob and register it in mediaPool.
		const photoCanvas = new OffscreenCanvas(W, H);
		const pctx = photoCanvas.getContext('2d')!;
		const grad = pctx.createLinearGradient(0, 0, W, H);
		grad.addColorStop(0, '#1e3550');
		grad.addColorStop(0.5, '#2b5876');
		grad.addColorStop(1, '#4e4376');
		pctx.fillStyle = grad;
		pctx.fillRect(0, 0, W, H);
		pctx.fillStyle = '#d4e2f0';
		for (let i = 0; i < 6; i++) {
			pctx.fillRect(20 + i * 48, 24 + (i % 2) * 80, 28, 28);
		}
		const photoBlob = await photoCanvas.convertToBlob({ type: 'image/png' });
		const photoUrl = URL.createObjectURL(photoBlob);
		mediaPool.clear();
		mediaPool.upsert(
			{
				id: 'still-photo',
				storageType: 'cloud',
				remoteUrl: photoUrl,
				fileName: 'still-photo.png',
				fileSize: photoBlob.size,
				mimeType: 'image/png',
				duration: 0,
				width: W,
				height: H,
				fps: 0,
				bitrate: 0,
				codec: '',
				videoCodecSupported: true,
				audioCodecSupported: true,
				hasAudio: false,
				tags: ['image'],
				fileLastModified: 0
			},
			'ready'
		);

		const project: Project = {
			id: 'trim-path-export',
			name: 'trim-path-export',
			description: '',
			createdAt: 0,
			updatedAt: 0,
			duration: TOTAL / FPS,
			metadata: { width: W, height: H, fps: FPS, backgroundColor: '#000000' },
			timeline: {
				tracks: [
					{
						id: 'v-top',
						name: 'Shape',
						kind: 'video',
						order: 0,
						height: 64,
						visible: true,
						muted: false,
						locked: false,
						solo: false
					},
					{
						id: 'v-base',
						name: 'Photo',
						kind: 'video',
						order: 1,
						height: 64,
						visible: true,
						muted: false,
						locked: false,
						solo: false
					}
				],
				items: [
					{
						id: 'photo-bg',
						type: 'image',
						trackId: 'v-base',
						mediaId: 'still-photo',
						label: 'Photo',
						from: 0,
						durationInFrames: TOTAL,
						sourceWidth: W,
						sourceHeight: H,
						transform: { x: 0, y: 0, width: W, height: H, opacity: 1 }
					},
					{
						id: 'draw-line',
						type: 'shape',
						trackId: 'v-top',
						label: 'Self-Drawing Line',
						from: 0,
						durationInFrames: TOTAL,
						shapeType: 'path',
						pathClosed: false,
						fillEnabled: false,
						strokeEnabled: true,
						strokeColor: '#ff7a18',
						strokeWidth: 14,
						trimPathStart: 0,
						trimPathEnd: 100,
						trimPathOffset: 0,
						pathVertices: [
							{ position: [0.05, 0.25], inHandle: [0, 0], outHandle: [0, 0] },
							{ position: [0.5, 0.75], inHandle: [0, 0], outHandle: [0, 0] },
							{ position: [0.95, 0.25], inHandle: [0, 0], outHandle: [0, 0] }
						],
						transform: { x: 0, y: 0, width: 240, height: 64, opacity: 1 },
						keyframes: {
							trimPathEnd: { frames: [0, TOTAL - 1], values: [0, 100] }
						}
					}
				],
				transitions: []
			}
		};

		try {
			const analysis = analyzeTimelineStatics({
				project,
				media: new Map(mediaPool.mediaList.map((m) => [m.id, m])),
				startFrame: 0,
				totalFrames: TOTAL,
				width: W,
				height: H,
				burnSubtitles: true
			});
			expect(analysis.repeatCount).toBe(0);

			let sawPartialSegment = false;
			const openInProcessWorker: OpenSegmentWorker = (job, onEvent) => {
				const renderer = new TimelineSegmentRenderer(job.project, job.settings);
				queueMicrotask(() => onEvent({ type: 'segment-ready' }));
				return {
					encode: (seg) => {
						if (seg.damage === 'partial') sawPartialSegment = true;
						void renderer
							.encode(seg, () => onEvent({ type: 'segment-frame' }), job.signal)
							.then(
								(segment) => onEvent({ type: 'segment-encoded', segment }),
								(err) => onEvent({ type: 'error', error: String(err) })
							);
					},
					terminate: () => renderer.dispose()
				};
			};

			const encodeSegments = (job: Parameters<typeof encodeSegmentsInWorkers>[0]) =>
				encodeSegmentsInWorkers(job, { total: 1, encoding: 1 }, openInProcessWorker);

			const [damageArtifact, fullArtifact] = await Promise.all([
				renderMultiTrackVideoArtifact(project, {
					format: 'mp4',
					codec: 'avc',
					quality: 'high',
					width: W,
					height: H,
					copyPictures: true,
					encodeSegments
				}),
				renderMultiTrackVideoArtifact(project, {
					format: 'mp4',
					codec: 'avc',
					quality: 'high',
					width: W,
					height: H,
					copyPictures: false,
					encodeSegments
				})
			]);
			expect(sawPartialSegment).toBe(true);

			const decodeSampledRgba = async (blob: Blob, indices: readonly number[]) => {
				const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
				try {
					const track = await input.getPrimaryVideoTrack();
					expect(track).not.toBeNull();
					const sink = new VideoSampleSink(track!);
					const outCanvas = new OffscreenCanvas(W, H);
					const ctx = outCanvas.getContext('2d', { willReadFrequently: true })!;
					const frames = new Map<number, Uint8ClampedArray>();
					let totalDecoded = 0;
					for await (const sample of sink.samples()) {
						try {
							if (indices.includes(totalDecoded)) {
								sample.draw(ctx, 0, 0, W, H);
								frames.set(totalDecoded, ctx.getImageData(0, 0, W, H).data.slice());
							}
							totalDecoded++;
						} finally {
							sample.close();
						}
					}
					return { totalDecoded, frames };
				} finally {
					input.dispose();
				}
			};

			const sampleIndices = [0, 15, 30, 45, 59];
			const [damageDecoded, fullDecoded] = await Promise.all([
				decodeSampledRgba(damageArtifact.blob, sampleIndices),
				decodeSampledRgba(fullArtifact.blob, sampleIndices)
			]);

			expect(damageDecoded.totalDecoded).toBe(TOTAL);
			expect(fullDecoded.totalDecoded).toBe(TOTAL);

			const psnrRgb = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
				let mse = 0;
				const pixels = a.length / 4;
				for (let i = 0; i < a.length; i += 4) {
					const dr = a[i]! - b[i]!;
					const dg = a[i + 1]! - b[i + 1]!;
					const db = a[i + 2]! - b[i + 2]!;
					mse += dr * dr + dg * dg + db * db;
				}
				mse /= pixels * 3;
				if (mse === 0) return 100;
				return 10 * Math.log10((255 * 255) / mse);
			};

			// Must not freeze: frame 0, frame 30, and frame 59 differ substantially as the path draws in.
			const f0 = damageDecoded.frames.get(0)!;
			const f30 = damageDecoded.frames.get(30)!;
			const f59 = damageDecoded.frames.get(59)!;
			expect(psnrRgb(f0, f30)).toBeLessThan(32);
			expect(psnrRgb(f30, f59)).toBeLessThan(32);

			// Every sampled frame of the damage-tracked export matches the full render cleanly.
			for (const idx of sampleIndices) {
				const psnr = psnrRgb(damageDecoded.frames.get(idx)!, fullDecoded.frames.get(idx)!);
				expect(psnr).toBeGreaterThanOrEqual(34);
			}
		} finally {
			mediaPool.clear();
			URL.revokeObjectURL(photoUrl);
		}
	}, 60_000);
});
