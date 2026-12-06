import { CalendarDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import {
	isFutureSchedule,
	isSchedulableInstant,
	parseScheduleDateParam,
	workspaceClock,
	workspaceScheduleFromISO,
	workspaceScheduleMoveToDate,
	workspaceScheduleToISO
} from './schedule-timezone';

describe('workspaceScheduleToISO', () => {
	it('uses the workspace timezone instead of the device timezone', () => {
		expect(workspaceScheduleToISO(new CalendarDate(2026, 7, 20), '09:00', 'Europe/Lisbon')).toBe(
			'2026-07-20T08:00:00.000Z'
		);
		expect(workspaceScheduleToISO(new CalendarDate(2026, 1, 15), '09:00', 'America/New_York')).toBe(
			'2026-01-15T14:00:00.000Z'
		);
	});

	it('handles daylight-saving gaps and repeated times consistently', () => {
		expect(
			workspaceScheduleToISO(new CalendarDate(2026, 3, 8), '02:30', 'America/New_York')
		).toBeUndefined();
		expect(workspaceScheduleToISO(new CalendarDate(2026, 11, 1), '01:30', 'America/New_York')).toBe(
			'2026-11-01T05:30:00.000Z'
		);
	});

	it('handles legacy IANA timezone aliases consistently', () => {
		expect(workspaceScheduleToISO(new CalendarDate(2026, 7, 20), '12:00', 'Europe/Kiev')).toBe(
			'2026-07-20T09:00:00.000Z'
		);
		expect(workspaceScheduleFromISO('2026-07-20T09:00:00.000Z', 'Europe/Kiev')).toEqual({
			date: new CalendarDate(2026, 7, 20),
			time: '12:00'
		});
		expect(workspaceScheduleToISO(new CalendarDate(2026, 7, 20), '14:30', 'Asia/Calcutta')).toBe(
			'2026-07-20T09:00:00.000Z'
		);
		expect(workspaceScheduleFromISO('2026-07-20T09:00:00.000Z', 'Asia/Calcutta')).toEqual({
			date: new CalendarDate(2026, 7, 20),
			time: '14:30'
		});
		expect(
			workspaceScheduleMoveToDate(
				'2026-07-20T09:00:00.000Z',
				new CalendarDate(2026, 7, 22),
				'Asia/Calcutta'
			)
		).toBe('2026-07-22T09:00:00.000Z');
	});

	it('fails safely when persisted workspace timezone data is invalid', () => {
		expect(
			workspaceScheduleToISO(new CalendarDate(2026, 7, 20), '09:00', 'Bad/Zone')
		).toBeUndefined();
		expect(workspaceScheduleFromISO('2026-07-20T08:00:00.000Z', 'Bad/Zone')).toBeUndefined();
		expect(workspaceClock('Bad/Zone', new Date('2026-07-20T08:00:00.000Z'))).toEqual({
			date: new CalendarDate(2026, 7, 20),
			minutes: 8 * 60
		});
	});

	it('restores an API instant as workspace-local editor fields', () => {
		expect(workspaceScheduleFromISO('2026-07-20T08:00:00.000Z', 'Europe/Lisbon')).toEqual({
			date: new CalendarDate(2026, 7, 20),
			time: '09:00'
		});
		expect(workspaceScheduleFromISO('2026-07-20T08:00:00.000Z', 'America/New_York')).toEqual({
			date: new CalendarDate(2026, 7, 20),
			time: '04:00'
		});
	});

	it('moves an instant by workspace-local date and preserves its wall time', () => {
		expect(
			workspaceScheduleMoveToDate(
				'2026-07-20T22:15:27.400Z',
				new CalendarDate(2026, 7, 22),
				'Europe/Lisbon'
			)
		).toBe('2026-07-22T22:15:27.400Z');
	});

	it('rejects a moved wall time that is no longer in the future', () => {
		const moved = workspaceScheduleMoveToDate(
			'2026-07-21T08:00:00.000Z',
			new CalendarDate(2026, 7, 20),
			'UTC'
		);

		expect(moved).toBe('2026-07-20T08:00:00.000Z');
		expect(isFutureSchedule(moved!, Date.parse('2026-07-20T12:00:00.000Z'))).toBe(false);
	});
});

describe('isSchedulableInstant', () => {
	it('rejects a slot the random delay could run before now', () => {
		const now = Date.parse('2026-12-06T09:50:00.000Z');
		const slot = '2026-12-06T10:00:00.000Z';

		expect(isSchedulableInstant(slot, 0, now)).toBe(true);
		expect(isSchedulableInstant(slot, 5, now)).toBe(true);
		expect(isSchedulableInstant(slot, 10, now)).toBe(false);
		expect(isSchedulableInstant(slot, 15, now)).toBe(false);
	});
});

describe('parseScheduleDateParam', () => {
	it('parses valid dates', () => {
		expect(parseScheduleDateParam('2026-07-20')).toEqual(new CalendarDate(2026, 7, 20));
	});

	it('rejects invalid input', () => {
		expect(parseScheduleDateParam(null)).toBeUndefined();
		expect(parseScheduleDateParam('tomorrow')).toBeUndefined();
		expect(parseScheduleDateParam('2026-02-30')).toBeUndefined();
	});
});
