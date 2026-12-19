import { expect, it } from 'vitest';
import { calendarRequestRange } from './calendar-range';

it('joins adjacent weeks at the first valid instant when Santiago skips midnight', () => {
	const zone = 'America/Santiago';
	const previous = calendarRequestRange(new Date(2026, 7, 30, 12), new Date(2026, 8, 5, 12), zone);
	const next = calendarRequestRange(new Date(2026, 8, 6, 12), new Date(2026, 8, 12, 12), zone);

	expect(next.from).toBe('2026-09-06T04:00:00.000Z');
	expect(previous.before).toBe(next.from);
	expect(next.before).toBe('2026-09-13T03:00:00.000Z');
});
