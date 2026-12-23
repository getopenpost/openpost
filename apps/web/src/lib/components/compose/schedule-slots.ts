import { CalendarDate } from '@internationalized/date';
import type { NextPostingSlot } from '@openpost/query-catalog';
import { workspaceClock, workspaceScheduleToISO } from './schedule-timezone';

export interface ScheduleChoice {
	date: CalendarDate;
	time: string;
}

interface PostingHours {
	slot_start_hour: number;
	slot_end_hour: number;
	slot_interval_minutes: number;
}

/** Every step of the workspace's posting hours that is still ahead on a date. */
export function pickerTimes(day: CalendarDate, hours: PostingHours, timezone: string): string[] {
	const step = hours.slot_interval_minutes;
	if (!Number.isInteger(step) || step < 1) return [];
	const clock = workspaceClock(timezone);
	const today = day.compare(clock.date) === 0;
	const times: string[] = [];
	for (let at = hours.slot_start_hour * 60; at <= hours.slot_end_hour * 60; at += step) {
		if (at >= 24 * 60 || (today && at <= clock.minutes)) continue;
		const time = `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
		if (workspaceScheduleToISO(day, time, timezone)) times.push(time);
	}
	return times;
}

/** Reads the next-slot response, whose clock time is already in the workspace's timezone. */
export function nextSlotChoice(
	slot: NextPostingSlot | undefined,
	timezone: string,
	now = Date.now()
): ScheduleChoice | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(slot?.slot_time ?? '');
	if (!match) return undefined;
	const date = new CalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
	const iso = workspaceScheduleToISO(date, match[4], timezone);
	if (!iso) return undefined;
	return { date: Date.parse(iso) <= now ? date.add({ days: 1 }) : date, time: match[4] };
}
