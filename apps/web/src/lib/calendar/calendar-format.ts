import type { CalendarDate } from '@internationalized/date';
import { getLocaleTag } from '#lib/i18n.ts';

/** Formats a calendar date, which belongs to no time zone. */
export function formatDay(date: CalendarDate, options: Intl.DateTimeFormatOptions): string {
	return new Intl.DateTimeFormat(getLocaleTag(), { ...options, timeZone: 'UTC' }).format(
		date.toDate('UTC')
	);
}

export function formatDayRange(first: CalendarDate, last: CalendarDate): string {
	return new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		timeZone: 'UTC'
	}).formatRange(first.toDate('UTC'), last.toDate('UTC'));
}
