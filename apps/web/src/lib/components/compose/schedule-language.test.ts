import { describe, expect, it } from 'vitest';
import { parseNaturalScheduleInput } from './schedule-language';

describe('relative dates with an explicit publish time', () => {
	it.each([
		['in 2 days at 11am', 'UTC', '2026-12-15', '11:00'],
		['in 1 week at 14:30', 'Asia/Tokyo', '2026-12-21', '14:30'],
		['in 2 days at noon', 'UTC', '2026-12-15', '12:00']
	])('keeps the entire offset for %s in %s', (input, zone, date, time) => {
		const actual = parseNaturalScheduleInput(input, new Date('2026-12-13T16:30:00Z'), zone);
		expect(actual?.date.toString()).toBe(date);
		expect(actual?.time).toBe(time);
	});
	it.each([
		['tom 9', '2026-12-14', '09:00'],
		['24 dec 14:30', '2026-12-24', '14:30'],
		['3rd January at 8am', '2027-01-03', '08:00']
	])('reads %s', (input, date, time) => {
		const actual = parseNaturalScheduleInput(input, new Date('2026-12-13T16:30:00Z'), 'UTC');
		expect(actual?.date.toString()).toBe(date);
		expect(actual?.time).toBe(time);
	});
	it('never treats an invalid offset as a standalone clock time', () => {
		expect(parseNaturalScheduleInput('in 2 days at 26:00')).toBeNull();
	});
});
