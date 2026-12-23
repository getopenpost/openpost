import { describe, expect, it } from 'vitest';
import {
	MAX_STORYBOARD_SAMPLES,
	sheetLayout,
	sheetTimestamp,
	storyboardSamples
} from './storyboard';

const seconds = {
	duration: 3600,
	defaultSamples: 12,
	names: { explicit: 'times_seconds', start: 'start_seconds', end: 'end_seconds' },
	integer: false
};

describe('storyboard samples', () => {
	it('spreads samples over the middle of equal parts', () => {
		const times = storyboardSamples({ ...seconds, samples: 48 });
		expect(times).toHaveLength(48);
		expect(times[0]).toBe(37.5);
		expect(times.at(-1)).toBe(3562.5);
		expect(storyboardSamples({ ...seconds, start: 10, end: 20, samples: 2 })).toEqual([12.5, 17.5]);
		expect(storyboardSamples({ ...seconds, start: 10, end: 20, samples: 1 })).toEqual([15]);
	});

	it('keeps exact moments in order and once', () => {
		// How many is already clear from the list.
		expect(storyboardSamples({ ...seconds, explicit: [90, 44.5, 90], samples: 3 })).toEqual([
			44.5, 90
		]);
	});

	it('uses whole frames for a sequence, also when it is shorter than the samples', () => {
		const frames = { ...seconds, duration: 3, integer: true, samples: 6 };
		expect(storyboardSamples(frames)).toEqual([0, 1, 2]);
	});

	it.each([
		['too many samples', { samples: MAX_STORYBOARD_SAMPLES + 1 }],
		['a range past the end', { start: 10, end: 3601 }],
		['a time past the end', { explicit: [3600] }],
		['too many times', { explicit: Array.from({ length: 49 }, (_, index) => index) }],
		['no samples', { samples: 0 }],
		['both ways of choosing', { explicit: [1], start: 4 }]
	])('rejects %s', (_, request) => {
		expect(() => storyboardSamples({ ...seconds, ...request })).toThrow();
	});
});

describe('storyboard sheet', () => {
	it('labels minutes, hours and close samples', () => {
		expect(sheetTimestamp(65.9)).toBe('1:05');
		expect(sheetTimestamp(3725)).toBe('1:02:05');
		expect(sheetTimestamp(44.52, true)).toBe('0:44.5');
		expect(sheetTimestamp(59.97, true)).toBe('1:00.0');
	});

	it.each([
		[48, 16 / 9, 6],
		[48, 9 / 16, 8],
		[9, 16 / 9, 3],
		[1, 16 / 9, 1]
	])(
		'fits %i frames of aspect %f in %i columns within the image limit',
		(samples, aspect, columns) => {
			const layout = sheetLayout(samples, aspect);
			expect(layout.columns).toBe(columns);
			expect(layout.columns * layout.rows).toBeGreaterThanOrEqual(samples);
			expect(layout.columns * layout.cellWidth).toBeLessThanOrEqual(1568);
			expect(layout.rows * layout.cellHeight).toBeLessThanOrEqual(1568);
		}
	);
});
