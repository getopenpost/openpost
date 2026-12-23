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
	if (!date) return '';
	const difference = date.getTime() - now;
	const distance = Math.abs(difference);
	if (distance < MINUTE) return m.notifications_time_just_now();
	if (distance >= 7 * DAY) return formatDate(date, undefined, now);
	const [size, unit] =
		distance < HOUR
			? ([MINUTE, 'minute'] as const)
			: distance < DAY
				? ([HOUR, 'hour'] as const)
				: ([DAY, 'day'] as const);
	return new Intl.RelativeTimeFormat(getLocaleTag(), {
		style,
		numeric: style === 'narrow' ? 'always' : 'auto'
	}).format(Math.trunc(difference / size), unit);
}

/** "Dec 28", with the year only when it is not obvious. */
export function formatDate(
	value: Instant | null | undefined,
	timeZone?: string,
	now = Date.now()
): string {
	const date = toDate(value);
	return date
		? new Intl.DateTimeFormat(getLocaleTag(), {
				month: 'short',
				day: 'numeric',
				year: yearIfUnclear(date, now),
				timeZone
			}).format(date)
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
		? new Intl.DateTimeFormat(getLocaleTag(), {
				month: 'short',
				day: 'numeric',
				year: yearIfUnclear(date, now),
				hour: 'numeric',
				minute: '2-digit',
				timeZone
			}).format(date)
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
		? new Intl.DateTimeFormat(getLocaleTag(), {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				year: yearIfUnclear(date, now),
				timeZone
			}).format(date)
		: '';
}

/** "Dec 28, 2026", for records such as tokens, invoices and members. */
export function formatRecordDate(value: Instant | null | undefined): string {
	const date = toDate(value);
	return date ? new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'medium' }).format(date) : '';
}

/** "Dec 28, 2026, 9:00 AM", for records such as sessions, backups and the audit log. */
export function formatRecordTime(value: Instant | null | undefined, timeZone?: string): string {
	const date = toDate(value);
	return date
		? new Intl.DateTimeFormat(getLocaleTag(), {
				dateStyle: 'medium',
				timeStyle: 'short',
				timeZone
			}).format(date)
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
	return new Intl.DateTimeFormat(getLocaleTag(), options).format(date);
}

/** Formats a wall-clock "HH:MM" string (for example "09:00" or "17:00") in the active locale. */
export function formatWallClockTime(hhmm: string): string {
	const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
	if (!match) return hhmm;
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return hhmm;
	const anchor = new Date(Date.UTC(2026, 0, 1, hours, minutes));
	return new Intl.DateTimeFormat(getLocaleTag(), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	}).format(anchor);
}

/** Formats an integer hour (0..23) for calendar axes in the active locale. */
export function formatClockHour(hour: number): string {
	const anchor = new Date(Date.UTC(2026, 0, 1, hour, 0));
	return new Intl.DateTimeFormat(getLocaleTag(), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	}).format(anchor);
}
