import { CalendarDate, getDayOfWeek } from '@internationalized/date';
import { workspaceClock } from '#lib/components/compose/schedule-timezone.ts';

/** The next time an hour of the week comes round, on the Workspace clock. */
export function nextOccurrence(
	weekday: number,
	hour: number,
	timezone: string,
	now = new Date()
): CalendarDate {
	const clock = workspaceClock(timezone, now);
	const ahead = (weekday - getDayOfWeek(clock.date, 'en-US') + 7) % 7;
	const passed = ahead === 0 && hour * 60 <= clock.minutes;
	return clock.date.add({ days: passed ? 7 : ahead });
}

/** The hours to draw: every hour with a post, one free hour around them, and at least twelve. */
export function hourSpan(hours: number[]): number[] {
	let first = Math.max(0, Math.min(...hours) - 1);
	let last = Math.min(23, Math.max(...hours) + 1);
	while (last - first < 11) {
		if (last < 23) last++;
		if (last - first < 11 && first > 0) first--;
	}
	return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/** Four densities, split where the page's words change: below, about, above and twice usual. */
export const usualLevel = (ofUsual: number) =>
	ofUsual < 0.8 ? 0 : ofUsual < 1.25 ? 1 : ofUsual < 2 ? 2 : 3;
