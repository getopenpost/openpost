import { describe, expect, it } from 'vitest';
import { captureSourcePixelsCanvas2D, renderColorEffectsWithCanvas2D } from './cpu-renderer';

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

		// Same guarantee for captureSourcePixelsCanvas2D on a reused canvas.
		const captureTarget = window.document.createElement('canvas');
		expect(captureSourcePixelsCanvas2D(captureTarget, opaqueRed, 4, 4)).not.toBeNull();
		const captured = captureSourcePixelsCanvas2D(captureTarget, halfBlue, 4, 4);
		expect(captured).not.toBeNull();
		expect(captured!.data[0]).toBe(0);
		expect(captured!.data[1]).toBe(0);
		expect(captured!.data[2]).toBe(255);
		expect(captured!.data[3]).toBeGreaterThanOrEqual(126);
		expect(captured!.data[3]).toBeLessThanOrEqual(129);
	});
});
