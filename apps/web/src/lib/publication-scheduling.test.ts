import { describe, expect, it, vi } from 'vitest';
import {
	publicationActivityOccurrence,
	publicationCalendarDayKey,
	publicationCalendarOccurrence,
	publicationTentativeOccurrence
} from './publication-calendar';
import { CalendarDate } from '@internationalized/date';
import {
	isFutureSchedule,
	isSchedulableInstant,
	parseScheduleDateParam,
	workspaceClock,
	workspaceScheduleFromISO,
	workspaceScheduleMoveToDate,
	workspaceScheduleToISO
} from './components/compose/schedule-timezone';
import type { paths } from '@openpost/api-contract';
import createClient from 'openapi-fetch';
import { createSchedulingQueryAPI } from './query/scheduling';

describe('publication occurrence selection', () => {
	it('places a dated draft tentatively without giving it a schedule', () => {
		const draft = { status: 'draft', scheduled_at: '2026-12-20T09:00:00Z' };
		expect(publicationTentativeOccurrence(draft)).toBe('2026-12-20T09:00:00Z');
		expect(publicationCalendarOccurrence(draft)).toBeNull();
		expect(publicationTentativeOccurrence({ status: 'draft', scheduled_at: '' })).toBeNull();
		expect(
			publicationTentativeOccurrence({
				status: 'scheduled',
				scheduled_at: '2026-12-20T09:00:00Z'
			})
		).toBeNull();
	});

	it('shows the authored schedule for a scheduled post with a jittered dispatch time', () => {
		const publication = {
			status: 'scheduled',
			scheduled_at: '2026-10-18T10:00:00Z',
			actual_run_at: '2026-10-18T10:07:00Z',
			updated_at: '2026-10-18T09:00:00Z',
			created_at: '2026-10-18T08:00:00Z'
		};
		expect(publicationCalendarOccurrence(publication)).toBe('2026-10-18T10:00:00Z');
		expect(publicationActivityOccurrence(publication)).toBe('2026-10-18T10:00:00Z');
	});

	it('shows the queued time, not the previous run, for a retried post without an authored schedule', () => {
		const retried = {
			status: 'scheduled',
			actual_run_at: '2026-07-20T08:00:00Z',
			updated_at: '2026-10-18T08:53:08Z',
			created_at: '2026-07-20T07:00:00Z'
		};
		expect(publicationCalendarOccurrence(retried)).toBeNull();
		expect(publicationActivityOccurrence(retried)).toBe('2026-10-18T08:53:08Z');
	});

	describe.each([
		{
			status: 'draft',
			publication: {
				status: 'draft',
				scheduled_at: '2026-10-18T10:00:00Z',
				created_at: '2026-10-18T08:00:00Z'
			},
			occurrence: null,
			activity: '2026-10-18T10:00:00Z'
		},
		{
			status: 'ready without a schedule',
			publication: { status: 'ready', created_at: '2026-10-18T08:00:00Z' },
			occurrence: null,
			activity: '2026-10-18T08:00:00Z'
		},
		{
			status: 'ready with a schedule',
			publication: {
				status: 'ready',
				scheduled_at: '2026-10-18T10:00:00Z',
				created_at: '2026-10-18T08:00:00Z'
			},
			occurrence: null,
			activity: '2026-10-18T10:00:00Z'
		},
		{
			status: 'scheduled',
			publication: {
				status: 'scheduled',
				scheduled_at: '2026-10-18T10:00:00Z',
				created_at: '2026-10-18T08:00:00Z'
			},
			occurrence: '2026-10-18T10:00:00Z',
			activity: '2026-10-18T10:00:00Z'
		},
		{
			status: 'publishing',
			publication: {
				status: 'publishing',
				scheduled_at: '2026-10-18T10:00:00Z',
				created_at: '2026-10-18T08:00:00Z'
			},
			occurrence: '2026-10-18T10:00:00Z',
			activity: '2026-10-18T10:00:00Z'
		},
		{
			status: 'published',
			publication: {
				status: 'published',
				scheduled_at: '2026-10-18T10:00:00Z',
				actual_run_at: '2026-10-18T10:07:00Z',
				created_at: '2026-10-18T08:00:00Z'
			},
			occurrence: '2026-10-18T10:07:00Z',
			activity: '2026-10-18T10:07:00Z'
		},
		{
			status: 'failed with a schedule',
			publication: {
				status: 'failed',
				scheduled_at: '2026-10-18T10:00:00Z',
				actual_run_at: '2026-10-18T10:07:00Z',
				created_at: '2026-10-18T08:00:00Z'
			},
			occurrence: '2026-10-18T10:00:00Z',
			activity: '2026-10-18T10:07:00Z'
		}
	])('status $status', ({ publication, occurrence, activity }) => {
		it('maps the calendar occurrence', () => {
			expect(publicationCalendarOccurrence(publication)).toBe(occurrence);
		});

		it('maps the activity occurrence', () => {
			expect(publicationActivityOccurrence(publication)).toBe(activity);
		});
	});
});

describe('publicationCalendarDayKey', () => {
	it('places a scheduled post on its authored day', () => {
		expect(
			publicationCalendarDayKey(
				{
					status: 'scheduled',
					scheduled_at: '2026-10-18T10:00:00Z',
					actual_run_at: '2026-10-18T10:07:00Z',
					created_at: '2026-10-18T08:00:00Z'
				},
				'UTC'
			)
		).toBe('2026-10-18');
	});

	it('places a published post on its recorded run day', () => {
		expect(
			publicationCalendarDayKey(
				{
					status: 'published',
					scheduled_at: '2026-10-18T10:00:00Z',
					actual_run_at: '2026-10-19T00:07:00Z',
					created_at: '2026-10-18T08:00:00Z'
				},
				'UTC'
			)
		).toBe('2026-10-19');
	});
});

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

describe('loading a scheduling range', () => {
	function transportWith(fetcher: typeof fetch) {
		return createClient<paths>({
			baseUrl: 'https://openpost.test/api/v1',
			fetch: fetcher
		});
	}

	describe('content and scheduling web query adapters', () => {
		it('paginates a scheduling range under one abort signal', async () => {
			const requests: Request[] = [];
			const fetcher = vi.fn<typeof fetch>(async (input, init) => {
				const request = input instanceof Request ? input : new Request(input, init);
				requests.push(request);
				const offset = new URL(request.url).searchParams.get('offset');
				return new Response(JSON.stringify([{ id: `publication-${offset}` }]), {
					headers: {
						'Content-Type': 'application/json',
						'X-Has-More': offset === '0' ? 'true' : 'false',
						'X-Next-Offset': '200'
					}
				});
			});
			const api = createSchedulingQueryAPI(transportWith(fetcher));
			const controller = new AbortController();

			const result = await api.listPublications(
				'workspace-1',
				{
					status: '',
					contentProfile: '',
					platform: '',
					search: '',
					createdFrom: '',
					createdBefore: '',
					calendarFrom: '2026-09-01T00:00:00Z',
					calendarBefore: '2026-10-01T00:00:00Z',
					limit: 200,
					allPages: true
				},
				controller.signal
			);

			expect(result.map((publication) => publication.id)).toEqual([
				'publication-0',
				'publication-200'
			]);
			expect(requests).toHaveLength(2);
			expect(requests.every((request) => !request.signal.aborted)).toBe(true);
			controller.abort();
			expect(requests.every((request) => request.signal.aborted)).toBe(true);
			expect(Object.fromEntries(new URL(requests[0]!.url).searchParams)).toMatchObject({
				workspace_id: 'workspace-1',
				calendar_from: '2026-09-01T00:00:00Z',
				calendar_before: '2026-10-01T00:00:00Z',
				limit: '200',
				offset: '0'
			});
		});

		it('keeps bounded publication lists to one request even when another page exists', async () => {
			const fetcher = vi.fn(
				async () =>
					new Response(JSON.stringify([{ id: 'publication-1' }]), {
						headers: {
							'Content-Type': 'application/json',
							'X-Has-More': 'true',
							'X-Next-Offset': '50'
						}
					})
			);
			const api = createSchedulingQueryAPI(transportWith(fetcher));

			const result = await api.listPublications(
				'workspace-1',
				{
					status: 'draft',
					contentProfile: '',
					platform: '',
					search: '',
					createdFrom: '',
					createdBefore: '',
					calendarFrom: '',
					calendarBefore: '',
					limit: 50,
					allPages: false
				},
				new AbortController().signal
			);

			expect(result.map((publication) => publication.id)).toEqual(['publication-1']);
			expect(fetcher).toHaveBeenCalledTimes(1);
		});
	});
});
