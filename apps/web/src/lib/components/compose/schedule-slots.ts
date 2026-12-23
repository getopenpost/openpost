import { CalendarDate, type DateValue } from '@internationalized/date';
import type { NextPostingSlot, PostingSchedule } from '@openpost/query-catalog';
import { isSchedulableInstant, workspaceScheduleToISO } from './schedule-timezone';

export interface ScheduleChoice {
	date: CalendarDate;
	time: string;
}

export interface OccupiedTime {
	/** The authored instant of a scheduled post. */
	at: string;
	randomDelayMinutes: number;
}

// The times the server offers a workspace without a posting schedule. Keep them equal to
// `suggestedPostingTimes` in apps/server/internal/api/handlers/posting_schedules.go.
const suggestedPostingTimes = ['08:00', '12:00', '18:00'];

function pad(value: number) {
	return value.toString().padStart(2, '0');
}

/** The posting times of one day, in the workspace's wall-clock time. */
export function postingTimesForDay(
	schedules: readonly Pick<
		PostingSchedule,
		'is_active' | 'local_day_of_week' | 'local_hour' | 'local_minute'
	>[],
	date: DateValue
): string[] {
	const active = schedules.filter((schedule) => schedule.is_active);
	if (active.length === 0) return suggestedPostingTimes;
	const dayOfWeek = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
	const times = active
		.filter((schedule) => schedule.local_day_of_week === dayOfWeek)
		.map((schedule) => `${pad(schedule.local_hour)}:${pad(schedule.local_minute)}`);
	return [...new Set(times)].sort();
}

/** Drops times that have passed, do not exist that day, or already hold a scheduled post. */
export function freePostingTimes(
	times: readonly string[],
	date: DateValue,
	occupied: readonly OccupiedTime[],
	{
		timezone,
		randomDelayMinutes,
		now = Date.now()
	}: { timezone: string; randomDelayMinutes: number; now?: number }
): string[] {
	return times.filter((time) => {
		const iso = workspaceScheduleToISO(date, time, timezone);
		if (!iso || !isSchedulableInstant(iso, randomDelayMinutes, now)) return false;
		const instant = Date.parse(iso);
		return !occupied.some((post) => {
			const distance = Math.abs(Date.parse(post.at) - instant);
			const window = (post.randomDelayMinutes + randomDelayMinutes) * 60_000;
			return distance < 60_000 || distance < window;
		});
	});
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
