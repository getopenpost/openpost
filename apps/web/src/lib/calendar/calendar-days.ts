import type { CalendarDate } from '@internationalized/date';

export interface CalendarDay {
	date: CalendarDate;
	key: string;
	outsideMonth: boolean;
	today: boolean;
	past: boolean;
}

const MAX_WEEKS = 6;

/** Sunday is 0, as in the workspace's `week_start`. */
export function dayOfWeek(date: CalendarDate): number {
	return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

export function startOfWeek(date: CalendarDate, weekStart: number): CalendarDate {
	return date.subtract({ days: (dayOfWeek(date) - weekStart + 7) % 7 });
}

export function weekDays(date: CalendarDate, weekStart: number, today: CalendarDate) {
	return daysFrom(startOfWeek(date, weekStart), 1, today, null);
}

/** Seven days from any day, for a plan that starts today. */
export function rollingDays(first: CalendarDate, today: CalendarDate) {
	return daysFrom(first, 1, today, null);
}

/**
 * Only the weeks the month touches. When today sits in the last of them the next week follows, so
 * the end of a month still shows what is coming.
 */
export function monthDays(month: CalendarDate, weekStart: number, today: CalendarDate) {
	const firstOfMonth = month.set({ day: 1 });
	const first = startOfWeek(firstOfMonth, weekStart);
	const last = firstOfMonth.add({ months: 1 }).subtract({ days: 1 });
	let weeks = Math.floor(last.compare(first) / 7) + 1;
	const inMonth = today.year === month.year && today.month === month.month;
	if (inMonth && Math.floor(today.compare(first) / 7) === weeks - 1 && weeks < MAX_WEEKS) weeks++;
	return daysFrom(first, weeks, today, month);
}

function daysFrom(
	first: CalendarDate,
	weeks: number,
	today: CalendarDate,
	month: CalendarDate | null
): CalendarDay[] {
	return Array.from({ length: weeks * 7 }, (_, index) => {
		const date = first.add({ days: index });
		const distance = date.compare(today);
		return {
			date,
			key: date.toString(),
			outsideMonth: month !== null && date.month !== month.month,
			today: distance === 0,
			past: distance < 0
		};
	});
}
