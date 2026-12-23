import type { CalendarDate } from '@internationalized/date';
import { formatDay } from '#lib/calendar/calendar-format.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatCount } from '#lib/format-number.ts';

export { momentLabel, timeUntil } from '#lib/moment-label.ts';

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

export function listNames(names: string[]): string {
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(names);
}

export function headlineLabel(metric: { kind: string; value: number }): string {
	const count = formatCount(metric.value);
	const one = metric.value === 1;
	if (metric.kind === 'views') return one ? m.posts_view_one({ count }) : m.posts_views({ count });
	return one ? m.posts_engagement_one({ count }) : m.posts_engagements({ count });
}
