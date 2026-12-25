import { describe, expect, it } from 'vitest';
import { equalSpacing, type SpacingBox } from './equal-spacing';

/** A 100 wide box on the shared row, unless `row` moves it away. */
function box(start: number, row = 0): SpacingBox {
	return { start, end: start + 100, crossStart: row, crossEnd: row + 50 };
}

describe('equal spacing while moving a layer', () => {
	it('centres a layer between its two neighbours', () => {
		// Neighbours end at 100 and start at 500: 400 of room, 100 taken, 150 each side.
		const spacing = equalSpacing(box(245), [box(0), box(500)], 10);
		expect(spacing?.start).toBe(250);
		expect(spacing?.gaps.map((gap) => gap.to - gap.from)).toEqual([150, 150]);
	});

	it('repeats the gap of the two layers before it', () => {
		const spacing = equalSpacing(box(305), [box(0), box(150)], 10);
		expect(spacing?.start).toBe(300);
		expect(spacing?.gaps.map((gap) => gap.to - gap.from)).toEqual([50, 50]);
	});

	it('repeats the gap of the two layers after it', () => {
		expect(equalSpacing(box(86), [box(400), box(240)], 10)?.start).toBe(80);
	});

	it('leaves the layer alone when it is too far away or in another row', () => {
		expect(equalSpacing(box(270), [box(0), box(500)], 10)).toBeNull();
		expect(equalSpacing(box(245), [box(0, 300), box(500, 300)], 10)).toBeNull();
	});

	it('ignores a photo behind everything', () => {
		const photo = { start: -20, end: 1100, crossStart: -20, crossEnd: 1100 };
		expect(equalSpacing(box(245), [photo, box(0), box(500)], 10)?.start).toBe(250);
	});
});
