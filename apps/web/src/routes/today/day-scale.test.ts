import { describe, expect, it } from 'vitest';
import { dayStart, minutesAt, placeOf, rows, snap } from './day-scale.ts';

describe('the line of the day', () => {
	it('starts in the morning unless something happened earlier', () => {
		expect(dayStart([9 * 60, 14 * 60])).toBe(6 * 60);
		expect(dayStart([62, 14 * 60])).toBe(60);
		expect(dayStart([])).toBe(6 * 60);
	});

	it('reads a time from a place and a place from a time, also between uneven stops', () => {
		const stops = [
			{ minutes: 480, at: 0 },
			{ minutes: 540, at: 100 },
			{ minutes: 1080, at: 200 }
		];
		expect(placeOf(stops, 510)).toBe(50);
		expect(placeOf(stops, 810)).toBe(150);
		expect(minutesAt(stops, 150)).toBe(810);
		expect(minutesAt(stops, -40)).toBe(480);
		expect(minutesAt(stops, 900)).toBe(1080);
	});

	it('drops on a quarter hour, or on a free time close by', () => {
		expect(snap(548, [], 20)).toBe(555);
		expect(snap(548, [535], 20)).toBe(535);
		expect(snap(548, [500], 20)).toBe(555);
		expect(snap(1439, [], 20)).toBe(1425);
	});

	it('stacks only the cards that would touch', () => {
		const card = (left: number) => ({ left, width: 200 });
		expect(rows([card(0), card(100), card(210), card(320)])).toEqual([0, 1, 0, 1]);
		// A later one in the list fills the hole that is left.
		expect(rows([card(0), card(500), card(250)])).toEqual([0, 0, 0]);
	});
});
