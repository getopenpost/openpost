import { CalendarDate } from '@internationalized/date';
import { expect, it } from 'vitest';
import { nextSlotChoice } from './schedule-slots';

const thursday = new CalendarDate(2026, 12, 24);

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
