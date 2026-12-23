import { afterEach, expect, it, vi } from 'vitest';
import { CanvasStackCompositor } from '../../media/canvas-stack-compositor';
import type { TimelineItem } from '../../project/types';
import { GpuCompositor } from './compositor';
import { getGpuEffectDefaultParams } from './registry';

const SOURCE = { width: 640, height: 360 };
const OUTPUT = { width: 320, height: 180 };
type Size = typeof OUTPUT;
const TIME = 0.5;

afterEach(() => vi.restoreAllMocks());

/** A camera-like picture: soft colour, a few hard edges and fine detail. */
function picture(): OffscreenCanvas {
	const canvas = new OffscreenCanvas(SOURCE.width, SOURCE.height);
	const context = canvas.getContext('2d')!;
	const sky = context.createLinearGradient(0, 0, SOURCE.width, SOURCE.height);
	sky.addColorStop(0, '#2a5fb0');
	sky.addColorStop(0.5, '#e0a070');
	sky.addColorStop(1, '#1f3020');
	context.fillStyle = sky;
	context.fillRect(0, 0, SOURCE.width, SOURCE.height);
	context.fillStyle = '#f4e0d0';
	context.beginPath();
	context.arc(300, 170, 90, 0, Math.PI * 2);
	context.fill();
	context.fillStyle = '#101820';
	for (let x = 20; x < 200; x += 9) context.fillRect(x, 250, 3, 80);
	return canvas;
}

function clip(effectIds: string[]): TimelineItem {
	return {
		id: 'clip',
		type: 'video',
		label: 'Clip',
		trackId: 'track',
		from: 0,
		durationInFrames: 30,
		effects: effectIds.map((effectId) => ({
			id: effectId,
			type: 'gpu' as const,
			enabled: true,
			effectId,
			params: getGpuEffectDefaultParams(effectId)
		}))
	};
}

function exportFrame(
	source: OffscreenCanvas,
	item: TimelineItem,
	size: Size = OUTPUT
): Uint8ClampedArray {
	const output = new OffscreenCanvas(size.width, size.height);
	const stack = new CanvasStackCompositor(output);
	try {
		stack.beginFrame(size.width, size.height, '#000000');
		stack.compositeLayer({ source, ...SOURCE }, item, 1, TIME);
		const read = new OffscreenCanvas(size.width, size.height).getContext('2d')!;
		read.drawImage(output, 0, 0);
		return read.getImageData(0, 0, size.width, size.height).data;
	} finally {
		stack.dispose();
	}
}

function meanDifference(left: Uint8ClampedArray, right: Uint8ClampedArray): number {
	let total = 0;
	for (let index = 0; index < left.length; index++) total += Math.abs(left[index]! - right[index]!);
	return total / left.length;
}

/** The effects at the full size of the source, and only then the smaller output. */
function shrunkAfterwards(
	source: OffscreenCanvas,
	effectIds: string[],
	size?: Size
): Uint8ClampedArray {
	const canvas = new OffscreenCanvas(SOURCE.width, SOURCE.height);
	const compositor = GpuCompositor.create(canvas)!;
	try {
		compositor.render(
			source,
			SOURCE.width,
			SOURCE.height,
			effectIds.map((effectId) => ({ effectId, params: getGpuEffectDefaultParams(effectId) })),
			{ time: TIME }
		);
		return exportFrame(canvas, clip([]), size);
	} finally {
		compositor.dispose();
	}
}

it.each([
	['blocks', ['gpu-blocks']],
	['grain', ['gpu-grain']],
	['grain over a grade', ['gpu-grayscale', 'gpu-grain']]
])('draws %s from a large recording at the size of the recording', (_name, effectIds) => {
	const source = picture();
	const expected = shrunkAfterwards(source, effectIds);
	const render = vi.spyOn(GpuCompositor.prototype, 'render');
	expect(meanDifference(exportFrame(source, clip(effectIds)), expected)).toBe(0);
	expect(render.mock.calls.map(([, width, height]) => [width, height])).toEqual([[640, 360]]);
});

it('grades a large recording at the size of the video', () => {
	const source = picture();
	const effectIds = ['gpu-grayscale', 'gpu-curves'];
	const expected = shrunkAfterwards(source, effectIds);
	const render = vi.spyOn(GpuCompositor.prototype, 'render');
	expect(meanDifference(exportFrame(source, clip(effectIds)), expected)).toBeLessThan(1);
	expect(render.mock.calls.map(([, width, height]) => [width, height])).toEqual([[320, 180]]);
});

it('never grades below half the size of a recording, so fine lines survive a very small one', () => {
	const source = picture();
	const effectIds = ['gpu-grayscale', 'gpu-curves'];
	const small = { width: 100, height: 56 };
	const expected = shrunkAfterwards(source, effectIds, small);
	const render = vi.spyOn(GpuCompositor.prototype, 'render');
	expect(meanDifference(exportFrame(source, clip(effectIds), small), expected)).toBeLessThan(2);
	expect(render.mock.calls.map(([, width, height]) => [width, height])).toEqual([[320, 180]]);
});
