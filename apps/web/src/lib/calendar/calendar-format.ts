import type { CalendarDate } from '@internationalized/date';
import { getLocaleTag } from '#lib/i18n.ts';

/** Formats a calendar date, which belongs to no time zone. */
export function formatDay(date: CalendarDate, options: Intl.DateTimeFormatOptions): string {
	return new Intl.DateTimeFormat(getLocaleTag(), { ...options, timeZone: 'UTC' }).format(
		date.toDate('UTC')
	);
}

/** A week as the locale writes it. The year only appears when the week is outside this year. */
export function formatDayRange(
	first: CalendarDate,
	last: CalendarDate,
	today: CalendarDate
): string {
	const thisYear = first.year === today.year || last.year === today.year;
	return new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		year: thisYear ? undefined : 'numeric',
		timeZone: 'UTC'
	}).formatRange(first.toDate('UTC'), last.toDate('UTC'));
}
