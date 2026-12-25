/**
 * Verifies incremental damage-tracked planar compositing matches full-frame planar compositing
 * bit-for-bit across static frames, camera bubbles with rounded corners, appearing/disappearing
 * captions, and SIMD video diffing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types.ts';
import { CanvasStackCompositor } from './canvas-stack-compositor.ts';
import { VIDEO_COLOR_SPACE } from './planar-picture.ts';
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
});
