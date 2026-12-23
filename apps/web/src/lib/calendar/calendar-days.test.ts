import { CalendarDate } from '@internationalized/date';
import { expect, it } from 'vitest';
import { monthDays, weekDays } from './calendar-days.ts';

it('shows only the weeks a month touches', () => {
	const days = monthDays(new CalendarDate(2026, 12, 1), 1, new CalendarDate(2026, 12, 23));
	expect(days).toHaveLength(35);
	expect([days[0].key, days[34].key]).toEqual(['2026-11-30', '2027-01-03']);
	expect(days.filter((day) => day.today).map((day) => day.key)).toEqual(['2026-12-23']);
	expect(days.filter((day) => day.past)).toHaveLength(23);
	expect(days.filter((day) => day.outsideMonth)).toHaveLength(4);
});

it('adds the coming week when today is in the last week of the month', () => {
	const today = new CalendarDate(2054, 9, 30);
	expect(monthDays(today, 0, today).at(-1)?.key).toBe('2054-10-10');
	expect(monthDays(today, 0, new CalendarDate(2054, 9, 2)).at(-1)?.key).toBe('2054-10-03');
});

it('starts the week on the chosen day', () => {
	const today = new CalendarDate(2026, 10, 1);
	expect(weekDays(today, 0, today)[0].key).toBe('2026-09-27');
	expect(weekDays(today, 1, today)[0].key).toBe('2026-09-28');
});
