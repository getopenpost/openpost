import { expect, it } from 'vitest';
import { hourSpan, nextOccurrence } from './posting-times.ts';

it('offers the next time an hour comes round on the Workspace clock', () => {
	// Wednesday 23 December 2026, 23:30 UTC. Lisbon agrees, Tokyo is already at Thursday 08:30.
	const now = new Date('2026-12-23T23:30:00Z');
	const next = (weekday: number, hour: number, timezone = 'Europe/Lisbon') =>
		nextOccurrence(weekday, hour, timezone, now).toString();
	expect(next(1, 9)).toBe('2026-12-28');
	expect(next(3, 9)).toBe('2026-12-30');
	expect(next(4, 9)).toBe('2026-12-24');
	expect(next(4, 9, 'Asia/Tokyo')).toBe('2026-12-24');
	expect(next(4, 8, 'Asia/Tokyo')).toBe('2026-12-31');
});

it('draws at least twelve hours and never leaves the day', () => {
	expect(hourSpan([9, 17])).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
	expect(hourSpan([23])).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
	expect(hourSpan([0, 23])).toHaveLength(24);
});
