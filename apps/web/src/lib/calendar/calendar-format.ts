import type { CalendarDate } from '@internationalized/date';
import { getLocaleTag } from '#lib/i18n.ts';

/** Formats a calendar date, which belongs to no time zone. */
export function formatDay(date: CalendarDate, options: Intl.DateTimeFormatOptions): string {
	return new Intl.DateTimeFormat(getLocaleTag(), { ...options, timeZone: 'UTC' }).format(
		date.toDate('UTC')
	);
}

/** The day of a planned date, short. The year only appears when it is not obvious. */
export function formatPlannedDay(at: string, timeZone: string, now = Date.now()): string {
	const far = Math.abs(Date.parse(at) - now) > 300 * 24 * 60 * 60 * 1000;
	return new Date(at).toLocaleDateString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		year: far ? 'numeric' : undefined,
		timeZone
	});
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
