import { getLocaleTag } from '$lib/i18n';
import { m } from '$lib/paraglide/messages';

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
