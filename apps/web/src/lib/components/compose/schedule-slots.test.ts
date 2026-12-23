import { CalendarDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import { freePostingTimes, nextSlotChoice, postingTimesForDay } from './schedule-slots';

const thursday = new CalendarDate(2026, 12, 24);
const slot = (day: number, hour: number, minute = 0, active = true) => ({
	is_active: active,
	local_day_of_week: day,
	local_hour: hour,
	local_minute: minute
});

describe('postingTimesForDay', () => {
	it('lists the active times of that weekday in clock order', () => {
		const schedules = [slot(4, 17, 30), slot(4, 9), slot(5, 10), slot(4, 13, 0, false)];
		expect(postingTimesForDay(schedules, thursday)).toEqual(['09:00', '17:30']);
	});

	it('offers the suggested times only when the workspace has no schedule at all', () => {
		expect(postingTimesForDay([], thursday)).toEqual(['08:00', '12:00', '18:00']);
		expect(postingTimesForDay([slot(5, 10)], thursday)).toEqual([]);
	});
});

describe('freePostingTimes', () => {
	const times = ['08:00', '12:00', '18:00'];
	const options = { timezone: 'America/New_York', randomDelayMinutes: 0 };

	it('drops passed and taken times in the workspace timezone', () => {
		const occupied = [{ at: '2026-12-24T17:00:00Z', randomDelayMinutes: 0 }];
		const now = Date.parse('2026-12-24T13:30:00Z');
		expect(freePostingTimes(times, thursday, occupied, { ...options, now })).toEqual(['18:00']);
	});

	it('keeps clear of both random delays', () => {
		const occupied = [{ at: '2026-12-24T17:20:00Z', randomDelayMinutes: 15 }];
		const now = Date.parse('2026-12-23T00:00:00Z');
		const settings = { ...options, randomDelayMinutes: 10, now };
		expect(freePostingTimes(times, thursday, occupied, settings)).toEqual(['08:00', '18:00']);
	});
});

it('reads the next slot as workspace wall-clock time and rolls a passed one forward', () => {
	const response = { slot_time: '2026-12-24T08:00:00-05:00', message: '' };
	const before = Date.parse('2026-12-24T12:00:00Z');
	const after = Date.parse('2026-12-24T14:00:00Z');
	expect(nextSlotChoice(response, 'America/New_York', before)).toEqual({
		date: thursday,
		time: '08:00'
	});
	expect(nextSlotChoice(response, 'America/New_York', after)?.date.toString()).toBe('2026-12-25');
	expect(nextSlotChoice({ slot_time: '', message: '' }, 'UTC', before)).toBeUndefined();
});
