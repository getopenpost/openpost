/** Draws the same layers in memory and on the canvas, and compares what an encoder would get. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemEffect } from '../effects/types.ts';
import type { ProceduralBackground, TimelineItem, TimelineTransition } from '../project/types.ts';
import { CanvasStackCompositor } from './canvas-stack-compositor.ts';
import { VIDEO_COLOR_SPACE } from './planar-picture.ts';
import {
	VideoPictureComposer,
	type PictureLayer,
	type PictureLayerSource,
	type PictureStep
} from './video-picture-composer.ts';

const WIDTH = 320;
const HEIGHT = 240;
const SOURCE = { width: 640, height: 480 };

// SAFETY: every test gives the fields its kind of item needs.
const item = (changes: Partial<TimelineItem> = {}): TimelineItem =>
	({
		id: 'clip',
		type: 'video',
		trackId: 'v1',
		label: 'Clip',
		from: 0,
		durationInFrames: 30,
		...changes
	}) as TimelineItem;
const effect = (effectId: string, params: ItemEffect['params']): ItemEffect => ({
	id: effectId,
	type: 'gpu',
	enabled: true,
	effectId,
	params
});
const blur = effect('gpu-gaussian-blur', { radius: 28, samples: 16 });

/** Soft shapes in colour, with different borders so that no edge can stand in for another. */
function scene(width: number, height: number, limit: number): Uint8Array<ArrayBuffer> {
	const planes = new Uint8Array(width * height * 1.5);
	const [low, span] = limit === 255 ? [0, 255] : [16, 219];
	const wave = (at: number, turns: number): number =>
		0.5 + 0.5 * Math.sin(at * turns * Math.PI * 2);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const [across, down] = [x / width, y / height];
			const value = 0.3 + 0.2 * across + 0.1 * down + 0.1 * wave(across + down / 2, 4);
			planes[y * width + x] = Math.round(low + span * value);
		}
	const [u, v] = [width * height, width * height * 1.25];
	for (let y = 0; y < height / 2; y++)
		for (let x = 0; x < width / 2; x++) {
			const at = (y * width) / 2 + x;
			planes[u + at] = Math.round(112 + 30 * wave(x / width, 3));
			planes[v + at] = Math.round(120 + 30 * wave(y / height, 3));
		}
	return planes;
}

/** The same picture as the camera saw it, a quarter turn at a time counterclockwise. */
function lying(
	planes: Uint8Array,
	width: number,
	height: number,
	turns: number
): VideoFrameBufferInit & { data: Uint8Array<ArrayBuffer> } {
	const [across, down] = turns % 2 ? [height, width] : [width, height];
	const data = new Uint8Array(planes.length);
	for (const [start, shrink] of [
		[0, 1],
		[width * height, 2],
		[width * height * 1.25, 2]
	] as const) {
		const [w, h, stride] = [width / shrink, height / shrink, across / shrink];
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				const [toX, toY] = [
					[x, y],
					[y, w - 1 - x],
					[w - 1 - x, h - 1 - y],
					[h - 1 - y, x]
				][turns]!;
				data[start + toY! * stride + toX!] = planes[start + y * w + x]!;
			}
	}
	return { data, format: 'I420', codedWidth: across, codedHeight: down, timestamp: 0 };
}

function interleaved(planes: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(planes, (value, at) => {
		if (at < size) return value;
		const chroma = at - size;
		return planes[size + (chroma >> 1) + (chroma % 2 ? size / 4 : 0)]!;
	});
}

describe('pictures drawn in memory', () => {
	const frames: VideoFrame[] = [];
	const frame = (
		{ width, height }: { width: number; height: number } = SOURCE,
		colorSpace: VideoColorSpaceInit = VIDEO_COLOR_SPACE,
		turns = 0,
		planes = scene(width, height, colorSpace.fullRange ? 255 : 235)
	): VideoFrame => {
		const { data, ...init } = lying(planes, width, height, turns);
		const made = new VideoFrame(data, { ...init, colorSpace });
		frames.push(made);
		return made;
	};
	const layer = (
		changes: Partial<TimelineItem> = {},
		source: Partial<PictureLayerSource> = {},
		alpha = 1
	): PictureLayer => ({
		source: { source: source.source ?? frame(), ...SOURCE, opaque: true, turns: 0, ...source },
		item: item(changes),
		alpha
	});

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
		for (const made of frames) made.close();
		composer.dispose();
		stack.dispose();
	});

	async function planesOf(picture: VideoFrame): Promise<Uint8Array> {
		const planes = new Uint8Array(picture.allocationSize());
		await picture.copyTo(planes);
		picture.close();
		return planes;
	}

	/**
	 * Mean and largest difference of luma and chroma. The canvas cuts edges between pixels without
	 * smoothing them, so up to `edge` samples may differ more than the largest. `drawn` replaces
	 * sources for the canvas.
	 */
	async function difference(
		steps: PictureStep[],
		{
			effects,
			drawn = steps,
			edge = 0
		}: { effects?: ItemEffect[]; drawn?: PictureStep[]; edge?: number } = {}
	): Promise<{ mean: number; most: number }> {
		const picture = await composer.compose(steps, 0, '#203040', effects);
		if (!picture) throw new Error('Drawn on the canvas');
		stack.beginFrame(WIDTH, HEIGHT, '#203040');
		for (const step of drawn)
			if ('transition' in step)
				stack.compositeTransition(step.outgoing, step.incoming, step.transition, step.progress, 0);
			else stack.compositeLayer(step.source, step.item, step.alpha, 0);
		stack.applyOutputEffects(effects, 0);
		stack.assertExactRender();
		const [ours, theirs] = await Promise.all([picture, composer.fromCanvas(canvas)].map(planesOf));
		const away = ours!.map((value, at) => Math.abs(value - theirs![at]!)).sort();
		return {
			mean: away.reduce((sum, value) => sum + value, 0) / away.length,
			most: away[away.length - 1 - edge]!
		};
	}

	it.each<[string, Partial<TimelineItem>, { alpha?: number; edge?: number }?]>([
		['at half its size', {}],
		[
			'moved and larger',
			{ transform: { x: 25, y: -14, width: WIDTH * 1.3, height: HEIGHT * 1.3 } }
		],
		[
			'small, off the pixels',
			{ transform: { x: 11.3, y: 7.7, width: 150.5, height: 111.3 } },
			{ edge: 800 }
		],
		['partly outside', { transform: { x: -120, y: 90, width: WIDTH, height: HEIGHT } }],
		['mirrored', { transform: { flipHorizontal: true, flipVertical: true, x: 20 } }],
		['cropped', { crop: { left: 0.2, top: 0.1, right: 0.15, bottom: 0.3 } }],
		[
			'squeezed anisotropically (3x1 split screen)',
			{
				crop: { left: 0.333, right: 0.333, top: 0, bottom: 0 },
				transform: { width: WIDTH / 3, height: HEIGHT }
			},
			{ edge: 600 }
		],
		[
			'with round corners',
			{ transform: { width: 200, height: 150, cornerRadius: 30 } },
			{ edge: 200 }
		],
		['half see-through', { transform: { width: 200, height: 150 } }, { alpha: 0.5 }],
		[
			'with a shadow',
			{
				clipShadow: { color: '#000000aa', blur: 24, offsetX: 8, offsetY: 12 },
				transform: { width: 200, height: 150, cornerRadius: 12 }
			},
			{ edge: 80 }
		],
		['blurred', { effects: [blur] }],
		[
			'blurred, larger and cropped',
			{
				effects: [blur],
				crop: { left: 0.1, right: 0.2, top: 0, bottom: 0 },
				transform: { width: WIDTH * 1.5, height: HEIGHT * 1.5, x: 30 }
			}
		],
		['blurred a little', { effects: [effect('gpu-gaussian-blur', { radius: 8, samples: 8 })] }],
		[
			'in other colours',
			{ effects: [effect('gpu-color-wheels', { contrast: 1.2, saturation: 20, temperature: 30 })] }
		],
		[
			'in other colours around a blur',
			{
				effects: [
					effect('gpu-exposure', { exposure: 0.3 }),
					blur,
					effect('gpu-saturation', { amount: 1.4 })
				]
			}
		]
	])('draws a video %s like the canvas', async (_, changes, { alpha, edge } = {}) => {
		const { mean, most } = await difference([layer(changes, {}, alpha)], { edge });
		expect(mean).toBeLessThan(0.7);
		expect(most).toBeLessThan(12);
	});

	it('keeps a crop of a few pixels off a video of the size of the picture', async () => {
		const size = { width: WIDTH, height: HEIGHT };
		const crop = { left: 0, right: 0, top: 0, bottom: 4 / HEIGHT };
		const { mean, most } = await difference([layer({ crop }, { source: frame(size), ...size })]);
		expect(mean).toBeLessThan(0.7);
		expect(most).toBeLessThan(12);
	});

	it('zooms by less than a thousandth up to the far edge', async () => {
		const size = { width: 1920, height: 64 };
		const planes = new Uint8Array(size.width * size.height * 1.5).fill(128);
		for (let at = 0; at < size.width * size.height; at++)
			planes[at] = at % size.width < 1912 ? 60 : 180;
		const wide = new VideoPictureComposer(size.width, size.height, () => stack);
		const source = frame(size, VIDEO_COLOR_SPACE, 0, planes);
		// The left edge stays, so the border at 1912 goes to 1913.5.
		const transform = { width: 1921.5, height: 64, x: 0.75 };
		const picture = await wide.compose([layer({ transform }, { source, ...size })], 0, '#000000');
		const luma = await planesOf(picture!);
		wide.dispose();
		expect(luma[1912]).toBeLessThan(75);
		expect(luma[1914]).toBeGreaterThan(165);
	});

	it.each([0, 1, 2, 3])('blurs up to uneven far edges, turned by %i quarters', async (turns) => {
		const size = { width: 602, height: 346 };
		const planes = scene(size.width, size.height, 235);
		// Lines close to the far edges, but not on them.
		for (let y = 0; y < size.height; y++)
			for (let x = 0; x < size.width; x++)
				if ((x >= 584 && x < 594) || (y >= 328 && y < 338)) planes[y * size.width + x] = 30;
		const blurred = (turn: number): PictureLayer => {
			const source = frame(size, VIDEO_COLOR_SPACE, turn, planes);
			return layer({ effects: [blur] }, { source, ...size, turns: turn });
		};
		const { mean, most } = await difference([blurred(turns)], { drawn: [blurred(0)] });
		expect(mean).toBeLessThan(0.7);
		expect(most).toBeLessThan(12);
	});

	it.each([1, 2, 3])('turns a video by %i quarters', async (turns) => {
		const turned = layer({}, { source: frame(SOURCE, VIDEO_COLOR_SPACE, turns), turns });
		const { mean, most } = await difference([turned], { drawn: [layer()] });
		expect(mean).toBeLessThan(0.7);
		expect(most).toBeLessThan(6);
	});

	it.each([2, 4, 5])('shrinks a video %i times', async (times) => {
		const size = { width: WIDTH * times, height: HEIGHT * times };
		const { mean, most } = await difference([layer({}, { source: frame(size), ...size })]);
		expect(mean).toBeLessThan(0.7);
		expect(most).toBeLessThan(6);
	});

	it.each<[string, VideoColorSpaceInit]>([
		[
			'BT.601',
			{ primaries: 'smpte170m', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false }
		],
		['full range', { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: true }],
		['no', {}]
	])('shows a video with %s colours like the canvas', async (_, colours) => {
		const source = frame(SOURCE, colours);
		for (const effects of [undefined, [effect('gpu-saturation', { amount: 1.3 })]]) {
			const { mean, most } = await difference([layer({ effects }, { source })]);
			expect(mean).toBeLessThan(0.8);
			expect(most).toBeLessThan(8);
		}
	});

	it('takes colour in pairs', async () => {
		const { width, height } = SOURCE;
		const data = interleaved(scene(width, height, 235), width * height);
		const source = new VideoFrame(data, {
			format: 'NV12',
			codedWidth: width,
			codedHeight: height,
			timestamp: 0,
			colorSpace: VIDEO_COLOR_SPACE
		});
		frames.push(source);
		for (const transform of [{}, { width: SOURCE.width, height: SOURCE.height }]) {
			const { mean, most } = await difference([layer({ transform }, { source })]);
			expect(mean).toBeLessThan(0.7);
			expect(most).toBeLessThan(6);
		}
	});

	it('draws photos, backgrounds and effects over everything', async () => {
		const image = await createImageBitmap(frame());
		const mesh: ProceduralBackground = {
			kind: 'mesh-gradient',
			colors: ['#ff7a18', '#af002d', '#319197', '#1a1a2e'],
			smoothness: 0.5,
			rotation: 20,
			scale: 1,
			offsetX: 0,
			offsetY: 0
		};
		const background: PictureLayer = {
			source: null,
			item: item({ id: 'back', type: 'background', background: mesh }),
			alpha: 1
		};
		const photo = layer(
			{ type: 'image', transform: { width: 170, height: 128, x: 40 } },
			{ source: image, turns: undefined }
		);
		const effects = [effect('gpu-contrast', { amount: 1.2 })];
		const { mean, most } = await difference([background, photo], { effects });
		image.close();
		expect(mean).toBeLessThan(0.8);
		expect(most).toBeLessThan(12);
	});

	// The last one is of a timing curve that goes past its end.
	it.each([0.2, 0.5, 0.8, 1.3])('dissolves like the canvas at %f', async (progress) => {
		const outgoing = layer({ id: 'one' });
		const incoming = layer({ id: 'two', effects: [effect('gpu-invert', {})] });
		const transition: TimelineTransition = {
			id: 't',
			type: 'crossfade',
			presentation: 'fade',
			fromItemId: 'one',
			toItemId: 'two',
			durationInFrames: 10
		};
		const step = { transition, progress, outgoing, incoming };
		const { mean, most } = await difference([step], { edge: 3 * (WIDTH + HEIGHT) });
		expect(mean).toBeLessThan(0.8);
		expect(most).toBeLessThan(8);
	});

	it.each<[string, Partial<TimelineItem>]>([
		['turned', { transform: { rotation: 10 } }],
		['blended', { blendMode: 'multiply' }],
		['with soft edges', { crop: { left: 0.1, right: 0, top: 0, bottom: 0, softness: 0.2 } }],
		['with an effect that needs the GPU', { effects: [effect('gpu-glow', {})] }]
	])('leaves a video that is %s to the canvas', async (_, changes) => {
		expect(await composer.compose([layer(changes)], 0, '#000000')).toBeNull();
	});
});
