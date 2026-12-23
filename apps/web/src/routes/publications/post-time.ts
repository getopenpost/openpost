import type { CalendarDate } from '@internationalized/date';
import { formatDay } from '#lib/calendar/calendar-format.ts';
import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatClockTime } from '#lib/relative-time.ts';

/** "Today", "Tomorrow" or "Yesterday"; other days are named by their date alone. */
export function dayName(distance: number): string {
	if (distance === 0) return m.common_today();
	if (distance === 1) return m.common_tomorrow();
	return distance === -1 ? m.notifications_group_yesterday() : '';
}

export function dayDate(date: CalendarDate, now: number): string {
	const sameYear = date.year === new Date(now).getUTCFullYear();
	return formatDay(date, {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: sameYear ? undefined : 'numeric'
	});
}

/** "in 6 hours", "in 2 days". Rounds down so it never promises more time than there is. */
export function timeUntil(at: string, now: number): string {
	const minutes = Math.max(1, Math.floor((Date.parse(at) - now) / 60_000));
	const relative = new Intl.RelativeTimeFormat(getLocaleTag());
	if (minutes < 60) return relative.format(minutes, 'minute');
	if (minutes < 48 * 60) return relative.format(Math.floor(minutes / 60), 'hour');
	return relative.format(Math.floor(minutes / (24 * 60)), 'day');
}

/** The clock time today, with its date on any other day. */
export function momentLabel(at: string, timeZone: string, now: number): string {
	if (
		workspaceDateKeyFromISO(at, timeZone) ===
		workspaceDateKeyFromISO(new Date(now).toISOString(), timeZone)
	) {
		return formatClockTime(at, timeZone);
	}
	return new Date(at).toLocaleString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		timeZone
	});
}

export function listNames(names: string[]): string {
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(names);
}

export function headlineLabel(metric: { kind: string; value: number }): string {
	const count = new Intl.NumberFormat(getLocaleTag()).format(metric.value);
	const one = metric.value === 1;
	if (metric.kind === 'views') return one ? m.posts_view_one({ count }) : m.posts_views({ count });
	return one ? m.posts_engagement_one({ count }) : m.posts_engagements({ count });
}
