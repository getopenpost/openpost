import type { CalendarDate } from '@internationalized/date';

export function calendarRequestRange(first: CalendarDate, last: CalendarDate, timeZone: string) {
	// A day can start after midnight when the workspace clock jumps forward.
	return {
		from: first.toDate(timeZone).toISOString(),
		before: last.add({ days: 1 }).toDate(timeZone).toISOString(),
		firstKey: first.toString(),
		lastKey: last.toString()
	};
}
