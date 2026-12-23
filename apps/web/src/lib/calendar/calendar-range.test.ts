import { CalendarDate } from '@internationalized/date';
import { expect, it } from 'vitest';
import { calendarRequestRange } from './calendar-range';

it('joins adjacent weeks at the first valid instant when Santiago skips midnight', () => {
	const zone = 'America/Santiago';
	const previous = calendarRequestRange(
		new CalendarDate(2026, 8, 30),
		new CalendarDate(2026, 9, 5),
		zone
	);
	const next = calendarRequestRange(
		new CalendarDate(2026, 9, 6),
		new CalendarDate(2026, 9, 12),
		zone
	);

	expect(next.from).toBe('2026-09-06T04:00:00.000Z');
	expect(previous.before).toBe(next.from);
	expect(next.before).toBe('2026-09-13T03:00:00.000Z');
});
