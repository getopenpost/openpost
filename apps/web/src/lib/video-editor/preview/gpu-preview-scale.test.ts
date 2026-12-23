import { describe, expect, it } from 'vitest';
import { gpuPreviewScale, layerCanvasShare } from './gpu-preview-scale';

function scale(
	source: [number, number],
	layer: [number, number],
	canvas: [number, number],
	preview: [number, number]
) {
	return gpuPreviewScale(
		{ width: source[0], height: source[1] },
		{ width: preview[0], height: preview[1] },
		{ x: layerCanvasShare(layer[0], canvas[0]), y: layerCanvasShare(layer[1], canvas[1]) }
	);
}

describe('graded layer resolution in the preview', () => {
	it('keeps every pixel of a landscape clip that is cropped to fill a vertical video', () => {
		expect(scale([1920, 1080], [3413, 1920], [1080, 1920], [1080, 1920])).toBe(1);
	});

	it('keeps the detail of a 4K clip that is punched in to twice its size', () => {
		expect(scale([3840, 2160], [3840, 2160], [1920, 1080], [1920, 1080])).toBe(1);
	});

	it('renders no more pixels than the preview shows', () => {
		expect(scale([3840, 2160], [1920, 1080], [1920, 1080], [960, 540])).toBe(0.25);
		expect(scale([1920, 1080], [480, 270], [1920, 1080], [1920, 1080])).toBe(0.25);
	});
});
