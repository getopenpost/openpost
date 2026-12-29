import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImageEditorCanvasZoom } from './canvas-zoom';
import { ImageEditorController } from './editor.svelte';

/** A 400 x 200 viewport, so its centre is at 200, 100. */
let viewport: HTMLElement;
let editor: ImageEditorController;
let zoom: ImageEditorCanvasZoom;

beforeEach(() => {
	viewport = document.createElement('div');
	viewport.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:200px';
	document.body.append(viewport);
	editor = new ImageEditorController();
	Object.assign(editor, { zoom: 0.5, panX: 10, panY: -20 });
	zoom = new ImageEditorCanvasZoom(editor, () => viewport);
});

afterEach(() => {
	zoom.dispose();
	viewport.remove();
});

/** The spot of the page under a point of the screen, measured from the page's centre. */
function pagePoint(x: number, y: number) {
	return {
		x: (x - 200 - editor.panX) / editor.zoom,
		y: (y - 100 - editor.panY) / editor.zoom
	};
}

function touch(pointerId: number, clientX: number, clientY: number): PointerEvent {
	return new PointerEvent('pointermove', { pointerType: 'touch', pointerId, clientX, clientY });
}

function frame(): Promise<number> {
	return new Promise((resolve) => requestAnimationFrame(resolve));
}

describe('zooming the canvas', () => {
	it('keeps the page under the pointer still while the wheel zooms, once a frame', async () => {
		const before = pagePoint(300, 40);
		const wheel = { ctrlKey: true, deltaY: -40, clientX: 300, clientY: 40 };
		zoom.wheel(new WheelEvent('wheel', wheel));
		zoom.wheel(new WheelEvent('wheel', wheel));
		expect(editor.zoom).toBe(0.5);
		await frame();
		expect(editor.zoom).toBeCloseTo(0.5 * Math.exp(0.2), 6);
		expect(pagePoint(300, 40).x).toBeCloseTo(before.x, 6);
		expect(pagePoint(300, 40).y).toBeCloseTo(before.y, 6);
	});

	it('pans with the wheel, and sideways with Shift', async () => {
		zoom.wheel(new WheelEvent('wheel', { deltaX: 3, deltaY: 8 }));
		zoom.wheel(new WheelEvent('wheel', { deltaY: 5, shiftKey: true }));
		await frame();
		expect([editor.panX, editor.panY, editor.zoom]).toEqual([2, -28, 0.5]);
	});

	it('follows two fingers with what was between them, and stops at the zoom limits', () => {
		expect(zoom.touchStart(touch(1, 100, 100))).toBe(false);
		expect(zoom.touchMove(touch(1, 120, 100))).toBe(false);
		const before = pagePoint(170, 100);
		expect(zoom.touchStart(touch(2, 220, 100))).toBe(true);
		expect(zoom.touchMove(touch(2, 320, 100))).toBe(true);
		expect(editor.zoom).toBeCloseTo(1, 6);
		expect(pagePoint(220, 100).x).toBeCloseTo(before.x, 6);
		zoom.touchMove(touch(2, 9000, 100));
		expect(editor.zoom).toBe(4);
		zoom.touchEnd(touch(2, 9000, 100));
		expect(zoom.touchMove(touch(1, 50, 100))).toBe(false);
		expect(editor.zoom).toBe(4);
	});
});

it('does not jump when a third contact replaces a finger during a pinch', () => {
	zoom.touchStart(touch(1, 100, 100));
	zoom.touchStart(touch(2, 200, 100));
	zoom.touchStart(touch(3, 380, 100));
	zoom.touchEnd(touch(1, 100, 100));
	zoom.touchMove(touch(3, 380, 100));
	expect([editor.zoom, editor.panX, editor.panY]).toEqual([0.5, 10, -20]);
});
