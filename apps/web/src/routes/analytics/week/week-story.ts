import { parseDate, today, type CalendarDate } from '@internationalized/date';
import type { Week } from '@openpost/query-catalog';
import { formatDay, formatDayRange } from '#lib/calendar/calendar-format.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatCount, formatRatio, NO_VALUE } from '#lib/format-number.ts';

type DayCount = Week['sent'];
export type PanelId =
	| 'quiet'
	| 'sent'
	| 'seen'
	| 'best'
	| 'growth'
	| 'answered'
	| 'streak'
	| 'card';

/** The week's facts in telling order. What was not measured, or did not happen, has no panel. */
export function weekPanels(week: Week): PanelId[] {
	const panels: PanelId[] = [week.sent.value > 0 ? 'sent' : 'quiet'];
	if (week.seen?.value) panels.push('seen');
	if (week.best) panels.push('best');
	if (grewMost(week)) panels.push('growth');
	if (week.answered?.value) panels.push('answered');
	if (week.streak.weeks > 1) panels.push('streak');
	// An image needs one number. A quiet week can still have one.
	if (panels.some((id) => id !== 'quiet' && id !== 'best')) panels.push('card');
	return panels;
}

/** The network that gained most followers, when any gained. */
export function grewMost(week: Week) {
	const first = week.growth?.networks?.[0];
	return first && first.gained > 0 ? first : undefined;
}

export function formatSigned(value: number): string {
	if (!Number.isFinite(value)) return NO_VALUE;
	return new Intl.NumberFormat(getLocaleTag(), { signDisplay: 'exceptZero' }).format(value);
}

export function formatShare(part: number, whole: number): string {
	if (whole <= 0 || !Number.isFinite(whole)) return NO_VALUE;
	const ratio = part / whole;
	return Number.isFinite(ratio) ? formatRatio(ratio) : NO_VALUE;
}

/** What a count is compared with, in words. A small count needs no percentage. */
export function comparison(
	week: Week,
	count: Pick<DayCount, 'value' | 'previous'>,
	{ percent = false, format = formatCount } = {}
): string {
	if (week.start === week.earliest) return m.week_first();
	if (count.previous === undefined || !Number.isFinite(count.previous))
		return m.week_before_unmeasured();
	const partial = week.days < 7;
	const before = format(count.previous);
	const ratio = count.previous > 0 ? count.value / count.previous : undefined;
	// Past ten times, a percentage says less than the two numbers.
	if (!percent || ratio === undefined || !Number.isFinite(ratio) || ratio >= 10)
		return partial
			? m.week_before_same_days({ count: before })
			: m.today_week_before({ count: before });
	const change = formatRatio(ratio - 1, { signed: true });
	return partial
		? m.week_before_same_change({ change, count: before })
		: m.week_before_change({ change, count: before });
}

const dayOf = (week: Week, index: number): CalendarDate =>
	parseDate(week.start).add({ days: index });

export function weekPeriod(week: Week): string {
	return formatDayRange(parseDate(week.start), parseDate(week.end), today(week.timezone));
}

export function weekDays(week: Week, style: 'narrow' | 'short' | 'long'): string[] {
	return Array.from({ length: 7 }, (_, index) => formatDay(dayOf(week, index), { weekday: style }));
}

/** The first and last week a streak chart shows, by the day they start. */
export function streakEnds(week: Week): [string, string] {
	const start = parseDate(week.start);
	const day = (date: CalendarDate) => formatDay(date, { month: 'short', day: 'numeric' });
	return [day(start.subtract({ weeks: (week.streak.recent ?? []).length - 1 })), day(start)];
}

/** The first day of a neighbouring week, or nothing past the first post or the current week. */
export function neighbourWeek(week: Week, step: -1 | 1): string | undefined {
	const start = parseDate(week.start)
		.add({ days: 7 * step })
		.toString();
	if (step > 0) return start <= week.latest ? start : undefined;
	return week.earliest && start >= week.earliest ? start : undefined;
}

/** The image in words, from the facts the server drew. */
export function cardAltText(week: Week, facts: readonly string[], change = ''): string {
	const lead = [week.seen, week.sent, week.answered].find((count) => count && count.value > 0);
	const daily = lead?.daily ?? [];
	const best = daily.indexOf(Math.max(...daily));
	const parts: string[] = [m.week_card_alt({ period: weekPeriod(week), facts: list(facts) })];
	if (change) parts.push(`${change}.`);
	if (best >= 0)
		parts.push(
			m.week_card_alt_best_day({
				day: weekDays(week, 'long')[best] ?? '',
				count: formatCount(daily[best] ?? 0)
			})
		);
	return parts.join(' ');
}

/** A first line for the post, for the person to change. */
export function cardFirstLine(facts: readonly string[]): string {
	return m.week_card_line({ facts: list(facts) });
}

const list = (items: readonly string[]) =>
	new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(items);
