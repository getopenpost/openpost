import { describe, expect, it } from 'vitest';
import { pauseFootage } from './pause-footage';

const plan = (over: Partial<Parameters<typeof pauseFootage>[0]>) =>
	pauseFootage({ quiet: [], at: 10, frames: 30, secondsPerFrame: 1 / 30, ...over });

describe('pauseFootage', () => {
	it('runs on after the last word, then leads into the next one', () => {
		const quiet = [
			{ start: 10, end: 10.5 },
			{ start: 19.5, end: 20 }
		];
		expect(plan({ quiet, resume: 20 })).toEqual({ tail: 15, fillers: [], head: 15, missing: 0 });
	});

	it('never plays the same quiet from both sides', () => {
		const { tail, head } = plan({ quiet: [{ start: 10, end: 10.8 }], resume: 10.8, frames: 60 });
		expect(tail + head).toBeLessThanOrEqual(24);
	});

	it('gives a piece from elsewhere enough time to be seen', () => {
		const quiet = [
			{ start: 10, end: 10.8 },
			{ start: 50, end: 60 }
		];
		// 0.8 s of the asked 1 s is right here; a 0.2 s piece would flicker.
		expect(plan({ quiet })).toMatchObject({ tail: 12, fillers: [{ frames: 18 }], missing: 0 });
	});

	it('shows different footage in every pause while there is some', () => {
		const used: { start: number; end: number }[] = [];
		const quiet = [{ start: 40, end: 45 }];
		const starts = [1, 2, 3].map(() => plan({ quiet, used }).fillers[0]!.start);
		const sorted = starts.toSorted((left, right) => left - right);
		expect(sorted[1]! - sorted[0]!).toBeGreaterThanOrEqual(1);
		expect(sorted[2]! - sorted[1]!).toBeGreaterThanOrEqual(1);
	});

	it('repeats a short quiet moment rather than leaving a hole', () => {
		const long = plan({ quiet: [{ start: 40, end: 41 }], frames: 60 });
		expect(long.missing).toBe(0);
		expect(long.fillers.reduce((sum, piece) => sum + piece.frames, 0)).toBe(60);
	});

	it('says how much is missing without any quiet moment', () => {
		expect(plan({})).toEqual({ tail: 0, fillers: [], head: 0, missing: 30 });
	});
});
