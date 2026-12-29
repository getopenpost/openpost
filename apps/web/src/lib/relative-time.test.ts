import { expect, it } from 'vitest';
import {
	formatClockHour,
	formatDateTime,
	formatRelativeTime,
	formatWallClockTime
} from './relative-time';

it('does not silently wrap a malformed wall clock or invalid axis hour', () => {
	expect(formatWallClockTime('24:30')).toBe('24:30');
	expect(formatWallClockTime('09:72')).toBe('09:72');
	expect(formatClockHour(NaN)).toBe('');
	expect(formatClockHour(-1)).toBe('');
});

it('leaves invalid instants and unsupported workspace time zones blank', () => {
	expect(formatRelativeTime('2026-07-26', NaN)).toBe('');
	expect(formatDateTime('2026-07-26', 'Unknown/Zone')).toBe('');
});

it('uses calendar days across a short weekend instead of calling two days ago yesterday', () => {
	const saturday = new Date(2026, 2, 28, 18);
	const monday = new Date(2026, 2, 30, 9);
	expect(formatRelativeTime(saturday, monday.getTime())).toBe('2 days ago');
	expect(formatRelativeTime(monday, saturday.getTime())).toBe('in 2 days');
});
