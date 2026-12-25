import { describe, expect, it } from 'vitest';
import { placeBesideSelection, selectionScreenBox } from './selection-box';

const layer = {
	x: 100,
	y: 200,
	width: 400,
	height: 100,
	rotation: 0,
	flip_x: false,
	flip_y: false
};
const view = {
	page: { width: 1000, height: 1000 },
	viewport: { width: 800, height: 600 },
	zoom: 0.5,
	panX: 10,
	panY: -20
};

describe('the box around a selection on screen', () => {
	it('follows zoom and pan', () => {
		// The page is 500 wide in an 800 wide view, so it starts at 150, plus 10 of pan.
		expect(selectionScreenBox([layer], view)).toEqual({
			left: 210,
			top: 130,
			right: 410,
			bottom: 180
		});
	});

	it('surrounds a turned layer and every selected layer', () => {
		const turned = selectionScreenBox([{ ...layer, rotation: 90 }], view)!;
		expect(turned.left).toBeCloseTo(160);
		expect(turned.right).toBeCloseTo(210);
		expect(turned.bottom).toBeCloseTo(330);
		expect(selectionScreenBox([layer, { ...layer, x: 600 }], view)!.right).toBe(660);
		expect(selectionScreenBox([], view)).toBeNull();
	});
});

describe('the bar beside a selection', () => {
	const bar = { width: 300, height: 40 };
	const area = { width: 800, height: 600 };

	it('sits centred under the selection', () => {
		expect(
			placeBesideSelection({ left: 200, top: 100, right: 400, bottom: 200 }, bar, area)
		).toEqual({ left: 150, top: 214 });
	});

	it('goes above, clear of the rotate handle, when there is no room below', () => {
		expect(placeBesideSelection({ left: 0, top: 300, right: 60, bottom: 580 }, bar, area)).toEqual({
			left: 8,
			top: 216
		});
	});

	it('stays on screen when the selection fills the view or is out of sight', () => {
		expect(
			placeBesideSelection({ left: -50, top: -50, right: 900, bottom: 900 }, bar, area).top
		).toBe(552);
		expect(
			placeBesideSelection({ left: 900, top: -300, right: 1000, bottom: -200 }, bar, area)
		).toEqual({ left: 492, top: 8 });
	});
});
