import type { Week } from '@openpost/query-catalog';
import { expect, it } from 'vitest';
import {
	cardAltText,
	comparison,
	formatShare,
	neighbourWeek,
	streakEnds,
	weekPanels
} from './week-story.ts';

const busy: Week = {
	timezone: 'Europe/Lisbon',
	start: '2026-12-14',
	end: '2026-12-20',
	days: 7,
	earliest: '2026-09-21',
	latest: '2026-12-21',
	sent: { value: 4, previous: 3, daily: [1, 0, 1, 0, 1, 1, 0] },
	seen: { value: 1200, previous: 1000, daily: [100, 200, 100, 100, 500, 100, 100] },
	answered: { value: 3, previous: 0, daily: [1, 0, 0, 0, 0, 1, 1] },
	growth: {
		gained: 9,
		networks: [{ platform: 'bluesky', gained: 9, followers: 210 }]
	},
	streak: { weeks: 13, longest: 13, recent: [1, 2, 4] }
};

it('tells only the facts that were measured and happened', () => {
	expect(weekPanels(busy)).toEqual(['sent', 'seen', 'growth', 'answered', 'streak', 'card']);
	expect(
		weekPanels({
			...busy,
			seen: undefined,
			growth: undefined,
			answered: { value: 0, daily: [] },
			streak: { ...busy.streak, weeks: 1 }
		})
	).toEqual(['sent', 'card']);
});

it('tells a quiet week as one, with an image only when a number is left to show', () => {
	const quiet = {
		...busy,
		sent: { value: 0, previous: 4, daily: [] },
		growth: undefined,
		answered: undefined,
		streak: { ...busy.streak, weeks: 0 }
	};
	expect(weekPanels(quiet)).toEqual(['quiet', 'seen', 'card']);
	expect(weekPanels({ ...quiet, seen: undefined })).toEqual(['quiet']);
});

it('says what every number is compared with', () => {
	const seen = busy.seen!;
	expect(comparison(busy, seen, { percent: true })).toBe('+20% from 1,000 the week before');
	expect(comparison(busy, busy.sent)).toBe('3 the week before');
	expect(comparison({ ...busy, days: 3 }, busy.sent)).toBe('3 by this time the week before');
	expect(comparison(busy, { value: 5 }, { percent: true })).toBe(
		'The week before was not measured'
	);
	expect(comparison({ ...busy, earliest: busy.start }, seen)).toBe('Your first week with a post');
	// From nothing, or past ten times, a percentage would mislead.
	expect(comparison(busy, { value: 5, previous: 0 }, { percent: true })).toBe('0 the week before');
	expect(comparison(busy, { value: 5000, previous: 3 }, { percent: true })).toBe(
		'3 the week before'
	);
});

it('moves between the first week with a post and this one', () => {
	expect(neighbourWeek(busy, -1)).toBe('2026-12-07');
	expect(neighbourWeek(busy, 1)).toBe('2026-12-21');
	expect(neighbourWeek({ ...busy, start: busy.latest }, 1)).toBeUndefined();
	expect(neighbourWeek({ ...busy, start: busy.earliest! }, -1)).toBeUndefined();
	expect(streakEnds(busy)).toEqual(['Nov 30', 'Dec 14']);
});

it('describes the image from the facts on it', () => {
	const words = cardAltText(busy, ['1,200 post views', '4 posts sent'], '+20% on the week before');
	expect(words).toContain('1,200 post views and 4 posts sent');
	expect(words).toContain('+20% on the week before.');
	expect(words).toContain('Most on Friday: 500.');
});

it('distinguishes a measured zero share from a missing or unusable total', () => {
	expect(formatShare(0, 100)).toBe('0%');
	expect(formatShare(0, 0)).toBe('-');
	expect(formatShare(Infinity, 1)).toBe('-');
	expect(formatShare(10, NaN)).toBe('-');
});
