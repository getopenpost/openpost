import { describe, expect, it } from 'vitest';
import { areaBetween, isMarkableArea } from './feedback-capture';

const viewport = { width: 1000, height: 600 };

describe('areaBetween', () => {
	it('spans the two points whichever way the drag went', () => {
		expect(areaBetween({ x: 300, y: 200 }, { x: 100, y: 50 }, viewport)).toEqual({
			x: 100,
			y: 50,
			width: 200,
			height: 150
		});
	});

	it('stops at the viewport edges', () => {
		expect(areaBetween({ x: -40, y: 500 }, { x: 1200, y: 900 }, viewport)).toEqual({
			x: 0,
			y: 500,
			width: 1000,
			height: 100
		});
	});
});

describe('isMarkableArea', () => {
	it('treats a near-click as no area', () => {
		expect(isMarkableArea({ x: 10, y: 10, width: 5, height: 40 })).toBe(false);
		expect(isMarkableArea({ x: 10, y: 10, width: 8, height: 8 })).toBe(true);
	});
});
