import { describe, expect, it } from 'vitest';
import { foldDay, placeInLanes, visibleEntries } from './day-layout.ts';

describe('foldDay', () => {
	it('gives posts less room as a day fills, then folds', () => {
		expect(foldDay(1, 120)).toEqual({ variant: 'tall', shown: 1 });
		expect(foldDay(2, 120)).toEqual({ variant: 'card', shown: 2 });
		expect(foldDay(5, 120)).toEqual({ variant: 'line', shown: 5 });
		expect(foldDay(9, 120)).toEqual({ variant: 'line', shown: 4 });
	});

	it('always keeps one post in view', () => {
		expect(foldDay(3, 10)).toEqual({ variant: 'line', shown: 1 });
	});
});

describe('placeInLanes', () => {
	const options = { hourHeight: 60, height: 40, maxLanes: 2 };

	it('gives posts apart from each other the full width', () => {
		const { placed, folds } = placeInLanes([{ minutes: 600 }, { minutes: 540 }], options);
		expect(placed.map(({ top, lane, lanes }) => [top, lane, lanes])).toEqual([
			[540, 0, 1],
			[600, 0, 1]
		]);
		expect(folds).toEqual([]);
	});

	it('puts posts that would cover each other side by side', () => {
		const { placed } = placeInLanes([{ minutes: 540 }, { minutes: 555 }], options);
		expect(placed.map(({ lane, lanes }) => [lane, lanes])).toEqual([
			[0, 2],
			[1, 2]
		]);
	});

	it('counts the posts that do not fit beside the first', () => {
		const { placed, folds } = placeInLanes(
			Array.from({ length: 4 }, () => ({ minutes: 540 })),
			options
		);
		expect(placed).toHaveLength(1);
		expect(folds).toMatchObject([{ top: 540, lanes: 2 }]);
		expect(folds[0].hidden).toHaveLength(3);
	});

	it('keeps the last minutes of the day inside the grid', () => {
		expect(placeInLanes([{ minutes: 1439 }], options).placed[0].top).toBe(1400);
	});
});

describe('foldDay on touch', () => {
	it('keeps every post finger-sized and folds sooner', () => {
		expect(foldDay(2, 90, true)).toEqual({ variant: 'card', shown: 2 });
		expect(foldDay(4, 78, true)).toEqual({ variant: 'card', shown: 1 });
	});
});

describe('visibleEntries', () => {
	it('keeps a late failed post in sight on a folded day, in time order', () => {
		const day = ['8:00', '9:00', '10:00', '18:00 failed'];
		expect(visibleEntries(day, 2, (post) => (post.endsWith('failed') ? 1 : 0))).toEqual([
			'8:00',
			'18:00 failed'
		]);
	});
});
