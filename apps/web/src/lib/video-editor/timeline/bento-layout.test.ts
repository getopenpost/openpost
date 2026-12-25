import { describe, expect, it } from 'vitest';
import {
	computeCoverCrop,
	computeLayoutCells,
	hasCanvasAspectMismatch,
	isVerticalOnWideCanvas
} from './bento-layout';
import {
	calculateFocusPanFromDrag,
	focusPointFromCrop,
	hasRefitCropExcess,
	nextFocusPanKeyboard
} from '../preview/on-canvas-tools';
import { calculateMediaCropLayout } from '../media/crop-layout';

describe('bento-layout geometry (hand-verified coordinates)', () => {
	it('computes exact cover crops and focus points without aspect distortion', () => {
		// 1920x1080 (16:9) filling a 960x1080 (8:9) cell: visible width is 0.5, excess is 0.5.
		const centered = computeCoverCrop(1920, 1080, 960, 1080, { x: 0.5, y: 0.5 });
		expect(centered).toEqual({ left: 0.25, right: 0.25, top: 0, bottom: 0, refit: true });

		// Focus all the way left (x = 0) keeps left = 0, right = 0.5.
		const leftFocus = computeCoverCrop(1920, 1080, 960, 1080, { x: 0, y: 0.5 });
		expect(leftFocus).toEqual({ left: 0, right: 0.5, top: 0, bottom: 0, refit: true });

		// Focus all the way right (x = 1) keeps left = 0.5, right = 0.
		const rightFocus = computeCoverCrop(1920, 1080, 960, 1080, { x: 1, y: 0.5 });
		expect(rightFocus).toEqual({ left: 0.5, right: 0, top: 0, bottom: 0, refit: true });

		// 1080x1920 (9:16) filling a 1920x1080 (16:9) cell: visible height is (9/16)/(16/9) = 81/256.
		const verticalInWide = computeCoverCrop(1080, 1920, 1920, 1080, { x: 0.5, y: 0.2 });
		const expectedExcess = 1 - 81 / 256;
		expect(verticalInWide?.refit).toBe(true);
		expect(verticalInWide?.left).toBe(0);
		expect(verticalInWide?.right).toBe(0);
		expect(verticalInWide?.top).toBeCloseTo(expectedExcess * 0.2, 6);
		expect(verticalInWide?.bottom).toBeCloseTo(expectedExcess * 0.8, 6);

		// Matching aspect ratios need no crop.
		expect(computeCoverCrop(1920, 1080, 960, 540)).toBeUndefined();
	});

	it('places side-by-side fill cells with gap and rounded corners on 1920x1080', () => {
		const items = [
			{ id: 'a', sourceWidth: 1920, sourceHeight: 1080 },
			{ id: 'b', sourceWidth: 1920, sourceHeight: 1080 }
		];
		const cells = computeLayoutCells(items, 1920, 1080, {
			preset: 'side-by-side',
			gap: 20,
			cornerRadius: 16
		});

		const a = cells.get('a')!;
		const b = cells.get('b')!;
		// (1920 - 20) / 2 = 950 each; left at [0..950], right at [970..1920].
		expect(a.cell).toEqual({ x: 0, y: 0, width: 950, height: 1080 });
		expect(b.cell).toEqual({ x: 970, y: 0, width: 950, height: 1080 });
		expect(a.transform.x).toBe(-485);
		expect(b.transform.x).toBe(485);
		expect(a.transform.cornerRadius).toBe(16);
		expect(a.crop?.refit).toBe(true);
		// Verify calculateMediaCropLayout maps the cropped region to cover the 950x1080 viewport.
		const layout = calculateMediaCropLayout(1920, 1080, 950, 1080, a.crop, 'fill');
		expect(layout.viewportRect.x).toBe(0);
		expect(layout.viewportRect.y).toBe(0);
		expect(layout.viewportRect.width).toBeGreaterThanOrEqual(950);
		expect(layout.viewportRect.width).toBeLessThanOrEqual(951);
		expect(layout.viewportRect.height).toBe(1080);
	});

	it('supports per-cell fit vs fill and custom focus points', () => {
		const items = [
			{ id: 'fillCell', sourceWidth: 1920, sourceHeight: 1080 },
			{ id: 'fitCell', sourceWidth: 1920, sourceHeight: 1080 }
		];
		const cells = computeLayoutCells(items, 1920, 1080, {
			preset: 'side-by-side',
			cells: [{ fit: 'fill', focus: { x: 0.2, y: 0.5 } }, { fit: 'fit' }]
		});

		const filled = cells.get('fillCell')!;
		expect(filled.transform.width).toBe(960);
		expect(filled.transform.height).toBe(1080);
		expect(filled.crop).toEqual({ left: 0.1, right: 0.4, top: 0, bottom: 0, refit: true });

		const fitted = cells.get('fitCell')!;
		// 16:9 fitted inside 960x1080 => 960x540, no crop.
		expect(fitted.transform.width).toBe(960);
		expect(fitted.transform.height).toBe(540);
		expect(fitted.crop).toBeUndefined();
	});

	it('lays out stacked, three-row, one-big-two-small, and grid-4 on wide and vertical canvases', () => {
		const four = ['a', 'b', 'c', 'd'].map((id) => ({
			id,
			sourceWidth: 1920,
			sourceHeight: 1080
		}));

		const stacked = computeLayoutCells(four.slice(0, 2), 1920, 1080, { preset: 'stacked' });
		expect(stacked.get('a')!.cell).toEqual({ x: 0, y: 0, width: 1920, height: 540 });
		expect(stacked.get('b')!.cell).toEqual({ x: 0, y: 540, width: 1920, height: 540 });

		const threeRow = computeLayoutCells(four.slice(0, 3), 1920, 1080, { preset: 'three-row' });
		expect(threeRow.get('a')!.cell).toEqual({ x: 0, y: 0, width: 640, height: 1080 });
		expect(threeRow.get('b')!.cell).toEqual({ x: 640, y: 0, width: 640, height: 1080 });
		expect(threeRow.get('c')!.cell).toEqual({ x: 1280, y: 0, width: 640, height: 1080 });

		const bigTwoWide = computeLayoutCells(four.slice(0, 3), 1920, 1080, {
			preset: 'one-big-two-small'
		});
		expect(bigTwoWide.get('a')!.cell).toEqual({ x: 0, y: 0, width: 1280, height: 1080 });
		expect(bigTwoWide.get('b')!.cell).toEqual({ x: 1280, y: 0, width: 640, height: 540 });
		expect(bigTwoWide.get('c')!.cell).toEqual({ x: 1280, y: 540, width: 640, height: 540 });

		const bigTwoVertical = computeLayoutCells(four.slice(0, 3), 1080, 1920, {
			preset: 'one-big-two-small'
		});
		expect(bigTwoVertical.get('a')!.cell).toEqual({ x: 0, y: 0, width: 1080, height: 1280 });
		expect(bigTwoVertical.get('b')!.cell).toEqual({ x: 0, y: 1280, width: 540, height: 640 });
		expect(bigTwoVertical.get('c')!.cell).toEqual({ x: 540, y: 1280, width: 540, height: 640 });

		const grid4 = computeLayoutCells(four, 1920, 1080, { preset: 'grid-4' });
		expect(grid4.get('a')!.cell).toEqual({ x: 0, y: 0, width: 960, height: 540 });
		expect(grid4.get('b')!.cell).toEqual({ x: 960, y: 0, width: 960, height: 540 });
		expect(grid4.get('c')!.cell).toEqual({ x: 0, y: 540, width: 960, height: 540 });
		expect(grid4.get('d')!.cell).toEqual({ x: 960, y: 540, width: 960, height: 540 });
	});

	it('places picture-in-picture overlays in each of the four corners', () => {
		const pair = [
			{ id: 'main', sourceWidth: 1920, sourceHeight: 1080 },
			{ id: 'cam', sourceWidth: 1920, sourceHeight: 1080 }
		];
		const tl = computeLayoutCells(pair, 1920, 1080, { preset: 'pip-tl', gap: 40 });
		const tr = computeLayoutCells(pair, 1920, 1080, { preset: 'pip-tr', gap: 40 });
		const bl = computeLayoutCells(pair, 1920, 1080, { preset: 'pip-bl', gap: 40 });
		const br = computeLayoutCells(pair, 1920, 1080, { preset: 'pip-br', gap: 40 });

		expect(tl.get('main')!.cell).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
		const camTl = tl.get('cam')!.cell;
		const camTr = tr.get('cam')!.cell;
		const camBl = bl.get('cam')!.cell;
		const camBr = br.get('cam')!.cell;

		expect(camTl.x).toBe(40);
		expect(camTl.y).toBe(40);
		expect(camTr.x + camTr.width).toBe(1920 - 40);
		expect(camTr.y).toBe(40);
		expect(camBl.x).toBe(40);
		expect(camBl.y + camBl.height).toBe(1080 - 40);
		expect(camBr.x + camBr.width).toBe(1920 - 40);
		expect(camBr.y + camBr.height).toBe(1080 - 40);
	});

	it('lays out vertical-beside-wide at the phone natural width with wide filling the rest', () => {
		const items = [
			{ id: 'phone', sourceWidth: 1080, sourceHeight: 1920 },
			{ id: 'wide', sourceWidth: 1920, sourceHeight: 1080 }
		];
		const cells = computeLayoutCells(items, 1920, 1080, { preset: 'vertical-beside-wide' });
		const phone = cells.get('phone')!;
		const wide = cells.get('wide')!;

		// Phone 9:16 at height 1080 => 1080 * 9 / 16 = 607.5 -> 608px; wide gets 1920 - 608 = 1312px.
		expect(phone.cell).toEqual({ x: 0, y: 0, width: 608, height: 1080 });
		expect(wide.cell).toEqual({ x: 608, y: 0, width: 1312, height: 1080 });
		// Phone matches its own aspect within 0.5px, so minimal or zero crop; wide crops left/right.
		expect(wide.crop?.refit).toBe(true);
		expect((wide.crop?.left ?? 0) + (wide.crop?.right ?? 0)).toBeCloseTo(1 - 1312 / 1920, 4);

		// Reversed order keeps wide on the left and phone on the right (1312.5 -> 1313, 607.5 -> 607).
		const swapped = computeLayoutCells([items[1]!, items[0]!], 1920, 1080, {
			preset: 'vertical-beside-wide'
		});
		expect(swapped.get('wide')!.cell).toEqual({ x: 0, y: 0, width: 1313, height: 1080 });
		expect(swapped.get('phone')!.cell).toEqual({ x: 1313, y: 0, width: 607, height: 1080 });

		// On a vertical 1080x1920 canvas, phone fills top (1312.5 -> 1313px) and wide gets its full-width height (607.5 -> 607px).
		const onVertical = computeLayoutCells(items, 1080, 1920, { preset: 'vertical-beside-wide' });
		expect(onVertical.get('phone')!.cell).toEqual({ x: 0, y: 0, width: 1080, height: 1313 });
		expect(onVertical.get('wide')!.cell).toEqual({ x: 0, y: 1313, width: 1080, height: 607 });
	});

	it('places two and three vertical clips side by side on a wide canvas', () => {
		const phones = ['p1', 'p2', 'p3'].map((id) => ({
			id,
			sourceWidth: 1080,
			sourceHeight: 1920
		}));
		const two = computeLayoutCells(phones.slice(0, 2), 1920, 1080, { preset: 'two-vertical' });
		expect(two.get('p1')!.cell).toEqual({ x: 0, y: 0, width: 960, height: 1080 });
		expect(two.get('p2')!.cell).toEqual({ x: 960, y: 0, width: 960, height: 1080 });

		const three = computeLayoutCells(phones, 1920, 1080, { preset: 'three-vertical' });
		expect(three.get('p1')!.cell).toEqual({ x: 0, y: 0, width: 640, height: 1080 });
		expect(three.get('p2')!.cell).toEqual({ x: 640, y: 0, width: 640, height: 1080 });
		expect(three.get('p3')!.cell).toEqual({ x: 1280, y: 0, width: 640, height: 1080 });

		expect(isVerticalOnWideCanvas(1080, 1920, 1920, 1080)).toBe(true);
		expect(isVerticalOnWideCanvas(1920, 1080, 1920, 1080)).toBe(false);
		expect(isVerticalOnWideCanvas(1080, 1920, 1080, 1920)).toBe(false);
		expect(hasCanvasAspectMismatch(1080, 1920, 1920, 1080)).toBe(true);
		expect(hasCanvasAspectMismatch(1920, 1080, 1080, 1920)).toBe(true);
		expect(hasCanvasAspectMismatch(1080, 1080, 1080, 1920)).toBe(true);
		expect(hasCanvasAspectMismatch(1080, 1920, 1080, 1920)).toBe(false);
		expect(hasCanvasAspectMismatch(1920, 1080, 1920, 1080)).toBe(false);
	});

	it('pans focus point via drag and keyboard arrows while preserving crop area and refit', () => {
		const startCrop = computeCoverCrop(1920, 1080, 960, 1080, { x: 0.5, y: 0.5 })!;
		expect(hasRefitCropExcess(startCrop)).toBe(true);
		expect(focusPointFromCrop(startCrop)).toEqual({ x: 0.5, y: 0.5 });

		// Dragging 192px right on a 960px cell (mediaWidth = 1920) shifts left by -192/1920 = -0.10.
		const panned = calculateFocusPanFromDrag({
			startCrop,
			startPoint: { x: 100, y: 100 },
			currentPoint: { x: 292, y: 100 },
			rotation: 0,
			cellWidth: 960,
			cellHeight: 1080
		});
		expect(panned.refit).toBe(true);
		expect(panned.left).toBeCloseTo(0.15, 6);
		expect(panned.right).toBeCloseTo(0.35, 6);
		expect(panned.left + panned.right).toBeCloseTo(0.5, 6);

		// Keyboard ArrowLeft moves focus right (increases left inset), Home recenters.
		const nudged = nextFocusPanKeyboard('ArrowLeft', true, startCrop)!;
		expect(nudged.refit).toBe(true);
		expect(nudged.left).toBeCloseTo(0.3, 6);
		expect(nudged.right).toBeCloseTo(0.2, 6);

		const centered = nextFocusPanKeyboard('Home', false, nudged)!;
		expect(centered.left).toBeCloseTo(0.25, 6);
		expect(centered.right).toBeCloseTo(0.25, 6);
	});
});
