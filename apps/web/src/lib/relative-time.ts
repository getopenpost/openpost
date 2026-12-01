import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * One timestamp style for activity lists (Inbox, Notifications, the bell):
 * relative within a day ("5 minutes ago"), then an absolute date and time.
 * Pair it with `formatFullTimestamp` for the `title` and accessible label.
 */
export function formatActivityTime(value: string | undefined, now = Date.now()): string {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	const difference = date.getTime() - now;
	const distance = Math.abs(difference);
	if (distance < 45_000) return m.notifications_time_just_now();
	const locale = getLocaleTag();
	if (distance < HOUR) {
		return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
			Math.round(difference / MINUTE),
			'minute'
		);
	}
	if (distance < DAY) {
		return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
			Math.round(difference / HOUR),
			'hour'
		);
	}
	const sameYear = date.getFullYear() === new Date(now).getFullYear();
	return new Intl.DateTimeFormat(locale, {
		month: 'short',
		day: 'numeric',
		year: sameYear ? undefined : 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	}).format(date);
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
