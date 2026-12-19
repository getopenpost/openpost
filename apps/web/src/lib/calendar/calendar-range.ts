import { CalendarDate } from '@internationalized/date';

export function calendarDate(date: Date) {
	return new CalendarDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function calendarRequestRange(first: Date, last: Date, timeZone: string) {
	const start = calendarDate(first);
	const end = calendarDate(last);
	// A day can start after midnight when the workspace clock jumps forward.
	return {
		from: start.toDate(timeZone).toISOString(),
		before: end.add({ days: 1 }).toDate(timeZone).toISOString(),
		firstKey: start.toString(),
		lastKey: end.toString()
	};
}
