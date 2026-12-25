/**
 * Browser pixel-parity proof: compares CanvasStackCompositor (preview + canvas
 * export) against VideoPictureComposer / PlanarCompositor (memory compositor)
 * for stabilized clips (including rotation) and hidden areas (cover, pixelate, blur).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types.ts';
import { CanvasStackCompositor } from '../media/canvas-stack-compositor.ts';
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

	async function compareMemoryAndCanvas(item: TimelineItem, frameIndex: number, edge = 0) {
		const evaluated = evaluateMotionFrame(item, frameIndex, 30);
		const vf = makeFrame();
		const layer: PictureLayer = {
			source: { source: vf, ...SOURCE, opaque: true, turns: 0 },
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
});
