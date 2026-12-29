import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Instant = Date | string | number;

function toDate(value: Instant | null | undefined): Date | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	const date = new Date(value);
	// Go sends its zero time for "never".
	return Number.isNaN(date.getTime()) || date.getUTCFullYear() < 1900 ? undefined : date;
}

function formatInstant(date: Date, options: Intl.DateTimeFormatOptions): string {
	try {
		return new Intl.DateTimeFormat(getLocaleTag(), options).format(date);
	} catch (error) {
		// An older browser may not know the Workspace time zone.
		if (error instanceof RangeError) return '';
		throw error;
	}
}

/** Dates within about ten months read without their year. */
function yearIfUnclear(date: Date, now: number): 'numeric' | undefined {
	return Math.abs(now - date.getTime()) > 300 * DAY ? 'numeric' : undefined;
}

/**
 * How long ago something happened, up to a week ("5 minutes ago", "yesterday"), then its date.
 * `narrow` is for rows with little room: "5m ago". Works for coming moments too.
 * Pair it with `formatFullTimestamp` for the `title` and accessible label.
 */
export function formatRelativeTime(
	value: Instant | null | undefined,
	now = Date.now(),
	style: 'long' | 'narrow' = 'long'
): string {
	const date = toDate(value);
	if (!date || !Number.isFinite(now)) return '';
	const difference = date.getTime() - now;
	const distance = Math.abs(difference);
	if (distance < MINUTE) return m.notifications_time_just_now();
	if (distance >= 7 * DAY) return formatDate(date, undefined, now);
	const formatter = new Intl.RelativeTimeFormat(getLocaleTag(), {
		style,
		numeric: style === 'narrow' ? 'always' : 'auto'
	});
	if (distance < HOUR) return formatter.format(Math.trunc(difference / MINUTE), 'minute');
	if (distance < DAY) return formatter.format(Math.trunc(difference / HOUR), 'hour');
	// Day labels name calendar dates. Local midnights can be 23 or 25 hours apart.
	const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
	const days = (day(date) - day(new Date(now))) / DAY;
	return Math.abs(days) >= 7 ? formatDate(date, undefined, now) : formatter.format(days, 'day');
}

/** "Dec 28", with the year only when it is not obvious. */
export function formatDate(
	value: Instant | null | undefined,
	timeZone?: string,
	now = Date.now()
): string {
	const date = toDate(value);
	return date
		? formatInstant(date, {
				month: 'short',
				day: 'numeric',
				year: yearIfUnclear(date, now),
				timeZone
			})
		: '';
}

/** "Dec 28, 9:00 AM", with the year only when it is not obvious. */
export function formatDateTime(
	value: Instant | null | undefined,
	timeZone?: string,
	now = Date.now()
): string {
	const date = toDate(value);
	return date
		? formatInstant(date, {
				month: 'short',
				day: 'numeric',
				year: yearIfUnclear(date, now),
				hour: 'numeric',
				minute: '2-digit',
				timeZone
			})
		: '';
}

/** "Mon, Dec 28", for day headings. */
export function formatWeekday(
	value: Instant | null | undefined,
	timeZone?: string,
	now = Date.now()
): string {
	const date = toDate(value);
	return date
		? formatInstant(date, {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				year: yearIfUnclear(date, now),
				timeZone
			})
		: '';
}

/** "Dec 28, 2026", for records such as tokens, invoices and members. */
export function formatRecordDate(value: Instant | null | undefined): string {
	const date = toDate(value);
	return date ? formatInstant(date, { dateStyle: 'medium' }) : '';
}

/** "Dec 28, 2026, 9:00 AM", for records such as sessions, backups and the audit log. */
export function formatRecordTime(value: Instant | null | undefined, timeZone?: string): string {
	const date = toDate(value);
	return date
		? formatInstant(date, {
				dateStyle: 'medium',
				timeStyle: 'short',
				timeZone
			})
		: '';
}

/** The full date and time, for tooltips and screen readers. */
export function formatFullTimestamp(value: string | undefined): string {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'full', timeStyle: 'short' }).format(
		date
	);
}

/** Formats an instant's clock time in the active locale without leading zeroes on 12-hour clocks. */
export function formatClockTime(value: Date | string, timeZone?: string): string {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	const options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
	if (timeZone) options.timeZone = timeZone;
	return formatInstant(date, options);
}

/** Formats a wall-clock "HH:MM" string (for example "09:00" or "17:00") in the active locale. */
export function formatWallClockTime(hhmm: string): string {
	const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
	if (!match) return hhmm;
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (hours > 23 || minutes > 59) return hhmm;
	const anchor = new Date(Date.UTC(2026, 0, 1, hours, minutes));
	return new Intl.DateTimeFormat(getLocaleTag(), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	}).format(anchor);
}

/** Formats an integer hour (0..23) for calendar axes in the active locale. */
export function formatClockHour(hour: number): string {
	if (!Number.isInteger(hour) || hour < 0 || hour > 23) return '';
	const anchor = new Date(Date.UTC(2026, 0, 1, hour, 0));
	return new Intl.DateTimeFormat(getLocaleTag(), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	}).format(anchor);
}
