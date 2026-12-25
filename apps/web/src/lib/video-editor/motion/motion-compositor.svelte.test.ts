/**
 * Browser pixel-parity proof: compares CanvasStackCompositor (preview + canvas
 * export) against VideoPictureComposer / PlanarCompositor (memory compositor)
 * for stabilized clips (including rotation) and hidden areas (cover, pixelate, blur).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	Input,
	Output,
	VideoSample,
	VideoSampleSource,
	WebMOutputFormat,
	getFirstEncodableVideoCodec
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../project/types.ts';
import { CanvasStackCompositor, drawTransformedLayer } from '../media/canvas-stack-compositor.ts';
import { extractFreezeFrame } from '../media/freeze-frame.ts';
import {
	analyzeVideoTrackRange,
	mergeCameraMotionSamples
} from '../media/source-motion/camera-motion-range.ts';
import { VIDEO_COLOR_SPACE } from '../media/planar-picture.ts';
import { VideoPictureComposer, type PictureLayer } from '../media/video-picture-composer.ts';
import { evaluateMotionFrame } from './frame-state.ts';
import type { CameraMotionTrack, HideArea } from './types.ts';

const WIDTH = 320;
const HEIGHT = 240;
const SOURCE = { width: 320, height: 240 };

function makeSmoothScene(width: number, height: number): Uint8Array<ArrayBuffer> {
	const planes = new Uint8Array(width * height * 1.5);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const wave = 0.5 + 0.5 * Math.sin((x / width) * Math.PI * 6 + (y / height) * Math.PI * 4);
			planes[y * width + x] = Math.round(32 + 170 * (0.35 + 0.35 * (x / width) + 0.3 * wave));
		}
	}
	const uOff = width * height;
	const vOff = uOff + (width * height) / 4;
	for (let y = 0; y < height / 2; y++) {
		for (let x = 0; x < width / 2; x++) {
			const idx = y * (width / 2) + x;
			planes[uOff + idx] = Math.round(104 + 36 * Math.sin((x / (width / 2)) * Math.PI * 2));
			planes[vOff + idx] = Math.round(112 + 32 * Math.cos((y / (height / 2)) * Math.PI * 2));
		}
	}
	return planes;
}

describe('Preview / Export / Memory compositor parity for Steady & Hide', () => {
	const frames: VideoFrame[] = [];
	let canvas: OffscreenCanvas;
	let stack: CanvasStackCompositor;
	let composer: VideoPictureComposer;

	beforeAll(() => {
		canvas = new OffscreenCanvas(WIDTH, HEIGHT);
		stack = new CanvasStackCompositor(canvas, true, {
			referenceSize: { width: WIDTH, height: HEIGHT }
		});
		composer = new VideoPictureComposer(WIDTH, HEIGHT, () => stack);
	});

	afterAll(() => {
		for (const f of frames) f.close();
		composer.dispose();
		stack.dispose();
	});

	function makeFrame(): VideoFrame {
		const data = makeSmoothScene(SOURCE.width, SOURCE.height);
		const vf = new VideoFrame(data, {
			format: 'I420',
			codedWidth: SOURCE.width,
			codedHeight: SOURCE.height,
			timestamp: 0,
			colorSpace: VIDEO_COLOR_SPACE
		});
		frames.push(vf);
		return vf;
	}

	async function readPlanes(picture: VideoFrame): Promise<Uint8Array> {
		const out = new Uint8Array(picture.allocationSize());
		await picture.copyTo(out);
		picture.close();
		return out;
	}

	async function compareMemoryAndCanvas(
		item: TimelineItem,
		frameIndex: number,
		edge = 0,
		customFrame?: { frame: VideoFrame; width: number; height: number }
	) {
		const evaluated = evaluateMotionFrame(item, frameIndex, 30);
		const vf = customFrame?.frame ?? makeFrame();
		const layer: PictureLayer = {
			source: {
				source: vf,
				width: customFrame?.width ?? SOURCE.width,
				height: customFrame?.height ?? SOURCE.height,
				opaque: true,
				turns: 0
			},
			item: evaluated,
			alpha: 1
		};
		const memoryPicture = await composer.compose([layer], frameIndex, '#000000');
		expect(memoryPicture).not.toBeNull();

		stack.beginFrame(WIDTH, HEIGHT, '#000000');
		stack.compositeLayer(layer.source, evaluated, 1, frameIndex / 30);
		stack.assertExactRender();

		const [memPlanes, canvasPlanes] = await Promise.all([
			readPlanes(memoryPicture!),
			readPlanes(composer.fromCanvas(canvas))
		]);
		const diffs = memPlanes.map((v, i) => Math.abs(v - canvasPlanes[i]!)).sort((a, b) => a - b);
		const mean = diffs.reduce((s, d) => s + d, 0) / diffs.length;
		const most = diffs[diffs.length - 1 - edge]!;
		return { mean, most, memPlanes };
	}

	it('matches pixels for rotated + translated + zoomed stabilization in memory vs canvas', async () => {
		const track: CameraMotionTrack = {
			version: 1,
			width: WIDTH,
			height: HEIGHT,
			fps: 30,
			duration: 1,
			samples: Array.from({ length: 15 }, (_, i) => ({
				time: i / 30,
				dx: i === 0 ? 0 : i % 2 ? 0.03 : -0.03,
				dy: i === 0 ? 0 : i % 2 ? -0.02 : 0.02,
				dTheta: i === 0 ? 0 : i % 2 ? 0.045 : -0.045,
				dLogScale: 0,
				inliers: 40,
				cut: false
			}))
		};
		const clip: TimelineItem = {
			id: 'stab-clip',
			trackId: 'v1',
			from: 0,
			durationInFrames: 15,
			label: 'Shaky',
			type: 'video',
			sourceWidth: WIDTH,
			sourceHeight: HEIGHT,
			stabilization: { enabled: true, strength: 1, lock: true, track }
		};
		const { mean, most } = await compareMemoryAndCanvas(clip, 3, 200);
		expect(mean).toBeLessThan(1.5);
		expect(most).toBeLessThan(12);
	});

	it.each<[string, HideArea]>([
		[
			'cover rectangle',
			{
				id: 'h-cover',
				mode: 'cover',
				shape: 'rectangle',
				color: '#102030',
				start: 0,
				end: 2,
				box: { x: 0.25, y: 0.25, width: 0.4, height: 0.4 },
				enabled: true
			}
		],
		[
			'pixelate rectangle',
			{
				id: 'h-pix',
				mode: 'pixelate',
				shape: 'rectangle',
				strength: 0.65,
				start: 0,
				end: 2,
				box: { x: 0.25, y: 0.25, width: 0.4, height: 0.4 },
				enabled: true
			}
		],
		[
			'blur ellipse',
			{
				id: 'h-blur',
				mode: 'blur',
				shape: 'ellipse',
				strength: 0.65,
				start: 0,
				end: 2,
				box: { x: 0.25, y: 0.25, width: 0.4, height: 0.4 },
				enabled: true
			}
		]
	])('matches pixels for Hide area (%s) in memory vs canvas', async (_, area) => {
		const clip: TimelineItem = {
			id: 'hide-clip',
			trackId: 'v1',
			from: 0,
			durationInFrames: 30,
			label: 'Clip',
			type: 'video',
			sourceWidth: WIDTH,
			sourceHeight: HEIGHT,
			hideAreas: [area]
		};
		const { mean, most } = await compareMemoryAndCanvas(clip, 5, 400);
		expect(mean).toBeLessThan(2.0);
		expect(most).toBeLessThan(16);
	});

	it('matches pixels when Steady (rotated) and Hide (cover) run together on the same clip', async () => {
		const track: CameraMotionTrack = {
			version: 1,
			width: WIDTH,
			height: HEIGHT,
			fps: 30,
			duration: 1,
			samples: Array.from({ length: 15 }, (_, i) => ({
				time: i / 30,
				dx: i === 0 ? 0 : i % 2 ? 0.02 : -0.02,
				dy: i === 0 ? 0 : i % 2 ? -0.015 : 0.015,
				dTheta: i === 0 ? 0 : i % 2 ? 0.03 : -0.03,
				dLogScale: 0,
				inliers: 40,
				cut: false
			}))
		};
		const clip: TimelineItem = {
			id: 'stab-hide-clip',
			trackId: 'v1',
			from: 0,
			durationInFrames: 15,
			label: 'Combined',
			type: 'video',
			sourceWidth: WIDTH,
			sourceHeight: HEIGHT,
			stabilization: { enabled: true, strength: 1, lock: true, track },
			hideAreas: [
				{
					id: 'combo-cover',
					mode: 'cover',
					shape: 'rectangle',
					color: '#000000',
					start: 0,
					end: 1,
					box: { x: 0.3, y: 0.3, width: 0.3, height: 0.3 },
					enabled: true
				}
			]
		};
		const { mean, most } = await compareMemoryAndCanvas(clip, 3, 500);
		expect(mean).toBeLessThan(2.0);
		expect(most).toBeLessThan(16);
	});

	it('matches pixels when a 2x larger source is halved before rotated Steady resampling', async () => {
		const bigW = WIDTH * 2;
		const bigH = HEIGHT * 2;
		const bigPlanes = makeSmoothScene(bigW, bigH);
		const bigFrame = new VideoFrame(bigPlanes, {
			format: 'I420',
			codedWidth: bigW,
			codedHeight: bigH,
			timestamp: 600,
			colorSpace: VIDEO_COLOR_SPACE
		});
		try {
			const track: CameraMotionTrack = {
				version: 1,
				width: bigW,
				height: bigH,
				fps: 30,
				duration: 1,
				samples: Array.from({ length: 15 }, (_, i) => ({
					time: i / 30,
					dx: i === 0 ? 0 : i % 2 ? 0.015 : -0.015,
					dy: i === 0 ? 0 : i % 2 ? -0.01 : 0.01,
					dTheta: i === 0 ? 0 : i % 2 ? 0.025 : -0.025,
					dLogScale: 0,
					inliers: 40,
					cut: false
				}))
			};
			const clip: TimelineItem = {
				id: 'big-stab-clip',
				trackId: 'v1',
				from: 0,
				durationInFrames: 15,
				label: '4K-like',
				type: 'video',
				sourceWidth: bigW,
				sourceHeight: bigH,
				stabilization: { enabled: true, strength: 1, lock: true, track }
			};
			const { mean, most } = await compareMemoryAndCanvas(clip, 3, 400, {
				frame: bigFrame,
				width: bigW,
				height: bigH
			});
			expect(mean).toBeLessThan(2.0);
			expect(most).toBeLessThan(16);
		} finally {
			bigFrame.close();
		}
	});

	it('redacts hidden areas when extracting a freeze frame from a video clip', async () => {
		const fw = 160;
		const fh = 120;
		const codec = await getFirstEncodableVideoCodec(['vp8', 'vp9'], {
			width: fw,
			height: fh,
			bitrate: 400_000
		});
		expect(codec).not.toBeNull();
		const target = new BufferTarget();
		const output = new Output({ format: new WebMOutputFormat(), target });
		const source = new VideoSampleSource({ codec: codec!, bitrate: 400_000 });
		output.addVideoTrack(source, { frameRate: 10 });
		await output.start();
		const canvas = new OffscreenCanvas(fw, fh);
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = '#f0f0f0';
		ctx.fillRect(0, 0, fw, fh);
		for (let i = 0; i < 6; i++) {
			const sample = new VideoSample(canvas, { timestamp: i * 0.1, duration: 0.1 });
			await source.add(sample);
			sample.close();
		}
		await output.finalize();
		const videoFile = new File([target.buffer!], 'bright.webm', { type: 'video/webm' });
		const media: MediaMetadata = {
			id: 'freeze-media',
			storageType: 'handle',
			// SAFETY: resolveMediaBlob only calls fileHandle.getFile().
			fileHandle: { getFile: async () => videoFile } as FileSystemFileHandle,
			fileName: 'bright.webm',
			fileSize: videoFile.size,
			mimeType: 'video/webm',
			duration: 0.6,
			width: fw,
			height: fh,
			fps: 10,
			codec: 'vp8',
			bitrate: 400_000,
			hasAudio: false,
			tags: ['video']
		};
		const clip: TimelineItem = {
			id: 'freeze-clip',
			trackId: 'v1',
			from: 0,
			durationInFrames: 18,
			label: 'Bright',
			type: 'video',
			mediaId: media.id,
			sourceStart: 0,
			sourceEnd: 6,
			sourceDuration: 6,
			sourceFps: 10,
			sourceWidth: fw,
			sourceHeight: fh,
			hideAreas: [
				{
					id: 'secret',
					mode: 'cover',
					color: '#000000',
					box: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
				}
			]
		};
		const extracted = await extractFreezeFrame(media, clip, 6, 30);
		const bitmap = await createImageBitmap(extracted.blob);
		try {
			const checkCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			const checkCtx = checkCanvas.getContext('2d')!;
			checkCtx.drawImage(bitmap, 0, 0);
			const pixels = checkCtx.getImageData(0, 0, bitmap.width, bitmap.height).data;
			const centerAt = (Math.floor(fh / 2) * fw + Math.floor(fw / 2)) * 4;
			const cornerAt = (4 * fw + 4) * 4;
			// Hidden center must be black; unhidden corner stays bright.
			expect(pixels[centerAt]!).toBeLessThan(20);
			expect(pixels[cornerAt]!).toBeGreaterThan(200);
		} finally {
			bitmap.close();
		}
	});

	it('decodes only the requested clip range on a long file and joins keyframe splits cleanly', async () => {
		const fw = 160;
		const fh = 90;
		const fps = 10;
		const totalSeconds = 15;
		const totalFrames = fps * totalSeconds; // 150 frames, keyframes every 10 frames (1 s)
		const codec = await getFirstEncodableVideoCodec(['vp8', 'vp9'], {
			width: fw,
			height: fh,
			bitrate: 300_000
		});
		expect(codec).not.toBeNull();
		const target = new BufferTarget();
		const output = new Output({ format: new WebMOutputFormat(), target });
		const source = new VideoSampleSource({
			codec: codec!,
			bitrate: 300_000,
			keyFrameInterval: 1
		});
		output.addVideoTrack(source, { frameRate: fps });
		await output.start();
		const drawCanvas = new OffscreenCanvas(fw, fh);
		const ctx = drawCanvas.getContext('2d')!;
		for (let i = 0; i < totalFrames; i++) {
			ctx.fillStyle = '#202020';
			ctx.fillRect(0, 0, fw, fh);
			// Textured panning grid so every frame pair has measurable camera motion.
			const shift = (i * 1.5) % 24;
			ctx.fillStyle = '#e0e0e0';
			for (let gx = -24; gx < fw + 24; gx += 18) {
				for (let gy = -24; gy < fh + 24; gy += 18) {
					ctx.fillRect(gx + shift, gy + ((i * 0.5) % 18), 7, 7);
				}
			}
			const sample = new VideoSample(drawCanvas, { timestamp: i / fps, duration: 1 / fps });
			await source.add(sample, { keyFrame: i % fps === 0 });
			sample.close();
		}
		await output.finalize();

		const blob = new Blob([target.buffer!], { type: 'video/webm' });
		const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
		try {
			const track = await input.getPrimaryVideoTrack();
			expect(track).not.toBeNull();

			// Measuring a 5 s clip [5s..10s] out of a 15 s file must decode only its range (<< 150 frames).
			const rangeRes = await analyzeVideoTrackRange(track!, {
				startSeconds: 5,
				endSeconds: 10
			});
			expect(rangeRes.decodedFrames).toBeGreaterThanOrEqual(45);
			expect(rangeRes.decodedFrames).toBeLessThan(90);
			expect(rangeRes.track.samples[0]!.time).toBeLessThanOrEqual(5.2);
			expect(rangeRes.track.samples.at(-1)!.time).toBeGreaterThanOrEqual(9.8);

			// Splitting [4s..10s] across a keyframe at 7s and joining must match a single-pass decode at the seam.
			const fullSlice = await analyzeVideoTrackRange(track!, { startSeconds: 4, endSeconds: 10 });
			const leftChunk = await analyzeVideoTrackRange(track!, { startSeconds: 4, endSeconds: 7.12 });
			const rightChunk = await analyzeVideoTrackRange(track!, { startSeconds: 7, endSeconds: 10 });
			const merged = mergeCameraMotionSamples(leftChunk.track.samples, rightChunk.track.samples);
			const fullAtSeam = fullSlice.track.samples.find((s) => Math.abs(s.time - 7) < 0.06);
			const mergedAtSeam = merged.find((s) => Math.abs(s.time - 7) < 0.06);
			expect(fullAtSeam).toBeDefined();
			expect(mergedAtSeam).toBeDefined();
			expect(Math.abs(mergedAtSeam!.dx - fullAtSeam!.dx)).toBeLessThan(1e-3);
		} finally {
			input.dispose?.();
		}
	});

	it('fails closed instead of drawing or returning unredacted pixels when 2D context cannot be created', async () => {
		const targetCanvas = new OffscreenCanvas(WIDTH, HEIGHT);
		const targetCtx = targetCanvas.getContext('2d')!;
		targetCtx.clearRect(0, 0, WIDTH, HEIGHT);

		const frame = makeFrame();
		const hiddenClip: TimelineItem = {
			id: 'fail-closed-clip',
			trackId: 'v1',
			from: 0,
			durationInFrames: 15,
			label: 'Hidden',
			type: 'video',
			sourceWidth: WIDTH,
			sourceHeight: HEIGHT,
			hideAreas: [
				{
					id: 'secret-box',
					mode: 'cover',
					color: '#000000',
					box: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
					enabled: true
				}
			]
		};
		const evaluated = evaluateMotionFrame(hiddenClip, 2, 30);

		const originalGetContext = OffscreenCanvas.prototype.getContext;
		// SAFETY: Narrow to the 2D overload because Function.prototype.call resolves only the last overload (webgpu).
		const callOriginal2d = originalGetContext as (
			this: OffscreenCanvas,
			contextId: '2d',
			options?: CanvasRenderingContext2DSettings
		) => OffscreenCanvasRenderingContext2D | null;
		const stubOffscreen2d = (
			shouldFail: (canvas: OffscreenCanvas, options?: CanvasRenderingContext2DSettings) => boolean
		): (() => void) => {
			function wrapped(
				this: OffscreenCanvas,
				contextId: '2d',
				options?: CanvasRenderingContext2DSettings
			): OffscreenCanvasRenderingContext2D | null {
				if (contextId === '2d' && shouldFail(this, options)) return null;
				return callOriginal2d.call(this, contextId, options);
			}
			// SAFETY: test overrides OffscreenCanvas.prototype.getContext for 2D context creation only.
			OffscreenCanvas.prototype.getContext = wrapped as typeof OffscreenCanvas.prototype.getContext;
			return () => {
				OffscreenCanvas.prototype.getContext = originalGetContext;
			};
		};
		let restoreGetContext = stubOffscreen2d((canvas) => canvas !== targetCanvas);

		try {
			expect(() =>
				drawTransformedLayer(targetCtx, frame, WIDTH, HEIGHT, evaluated, WIDTH, HEIGHT, 1)
			).toThrow(/Could not apply hidden areas/);

			// Target canvas must remain completely blank (no unredacted pixels painted).
			const alphaSum = targetCtx
				.getImageData(0, 0, WIDTH, HEIGHT)
				.data.reduce((sum, value, idx) => (idx % 4 === 3 ? sum + value : sum), 0);
			expect(alphaSum).toBe(0);

			// Freeze frame must also fail closed when 2D redaction context is unavailable.
			const fw = 120;
			const fh = 90;
			const codec = await getFirstEncodableVideoCodec(['vp8', 'vp9'], {
				width: fw,
				height: fh,
				bitrate: 250_000
			});
			expect(codec).not.toBeNull();
			restoreGetContext();

			const bufTarget = new BufferTarget();
			const out = new Output({ format: new WebMOutputFormat(), target: bufTarget });
			const src = new VideoSampleSource({ codec: codec!, bitrate: 250_000 });
			out.addVideoTrack(src, { frameRate: 10 });
			await out.start();
			const drawC = new OffscreenCanvas(fw, fh);
			const drawCtx = drawC.getContext('2d')!;
			drawCtx.fillStyle = '#ffffff';
			drawCtx.fillRect(0, 0, fw, fh);
			for (let i = 0; i < 4; i++) {
				const s = new VideoSample(drawC, { timestamp: i * 0.1, duration: 0.1 });
				await src.add(s);
				s.close();
			}
			await out.finalize();
			const videoFile = new File([bufTarget.buffer!], 'secret.webm', { type: 'video/webm' });
			const media: MediaMetadata = {
				id: 'freeze-fail-closed',
				storageType: 'handle',
				// SAFETY: resolveMediaBlob only calls fileHandle.getFile().
				fileHandle: { getFile: async () => videoFile } as FileSystemFileHandle,
				fileName: 'secret.webm',
				fileSize: videoFile.size,
				mimeType: 'video/webm',
				duration: 0.4,
				width: fw,
				height: fh,
				fps: 10,
				codec: 'vp8',
				bitrate: 250_000,
				hasAudio: false,
				tags: ['video']
			};
			const freezeClip: TimelineItem = {
				...hiddenClip,
				id: 'freeze-fail-clip',
				mediaId: media.id,
				sourceStart: 0,
				sourceEnd: 4,
				sourceDuration: 4,
				sourceFps: 10,
				sourceWidth: fw,
				sourceHeight: fh
			};

			// Stub 2D context to return null specifically for the redaction canvas (willReadFrequently: true).
			restoreGetContext = stubOffscreen2d(
				(_canvas, options) => options?.willReadFrequently === true
			);

			await expect(extractFreezeFrame(media, freezeClip, 3, 30)).rejects.toThrow(
				/Could not apply hidden areas to freeze frame/
			);
		} finally {
			restoreGetContext();
		}
	});
});
