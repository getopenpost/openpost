import { describe, expect, it } from 'vitest';
import { renderColorEffectsWithCanvas2D } from './cpu-renderer';
import { ImageGradeRenderer } from './image-grade';
import { defaultEditorColorGradeAdjustments } from './model';

function makeSolidSourceCanvas(
	width: number,
	height: number,
	fillStyle: string
): HTMLCanvasElement {
	const canvas = window.document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d')!;
	ctx.clearRect(0, 0, width, height);
	ctx.fillStyle = fillStyle;
	ctx.fillRect(0, 0, width, height);
	return canvas;
}

describe('cpu-renderer canvas clearing for transparent sources', () => {
	it('falls back when acquiring the GPU fails and frees the fallback on dispose', () => {
		const renderer = new ImageGradeRenderer(() => {
			throw new Error('Context lost');
		});
		const source = makeSolidSourceCanvas(1, 1, 'black');
		const canvas = renderer.render(source, 1, 1, {
			...defaultEditorColorGradeAdjustments(),
			brightness: 1
		});
		expect(canvas).toBeInstanceOf(HTMLCanvasElement);
		if (canvas instanceof HTMLCanvasElement)
			expect([...canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data]).toEqual([
				255, 255, 255, 255
			]);
		renderer.dispose();
		expect(canvas?.width).toBe(0);
		expect(canvas?.height).toBe(0);
	});

	it('clears reused canvases of identical size before drawing semi-transparent pixels', () => {
		const target = window.document.createElement('canvas');
		const opaqueRed = makeSolidSourceCanvas(4, 4, 'rgba(255, 0, 0, 1)');
		const halfBlue = makeSolidSourceCanvas(4, 4, 'rgba(0, 0, 255, 0.5)');

		// First render fills target with opaque red.
		expect(renderColorEffectsWithCanvas2D(target, opaqueRed, 4, 4, [])).toBe(true);
		// Second render at the exact same dimensions must clear red before drawing half-transparent blue.
		expect(renderColorEffectsWithCanvas2D(target, halfBlue, 4, 4, [])).toBe(true);
		const rendered = target.getContext('2d')!.getImageData(2, 2, 1, 1).data;
		expect(rendered[0]).toBe(0);
		expect(rendered[1]).toBe(0);
		expect(rendered[2]).toBe(255);
		expect(rendered[3]).toBeGreaterThanOrEqual(126);
		expect(rendered[3]).toBeLessThanOrEqual(129);
	});
});
