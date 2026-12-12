import type { ScratchpadItem } from '@openpost/query-catalog';
import { describe, expect, it } from 'vitest';
import {
	parseWeekPreferences,
	planCandidates,
	proposeDates,
	splitCapture,
	weekDates
} from './plan.ts';

const note = (id: string, date = ''): ScratchpadItem => ({
	id,
	planned_date: date,
	text: id,
	revision: 3,
	workspace_id: 'studio',
	created_at: '2026-03-20T12:00:00Z',
	updated_at: '2026-03-20T12:00:00Z',
	draft_text: '',
	source_url: '',
	source_author: '',
	source_excerpt: '',
	reference_ids: [],
	media_ids: [],
	voice_profile_id: ''
});

describe('weekly planning', () => {
	const week = weekDates('2026-03-29', 0).map(String);
	const plan = (
		notes: ScratchpadItem[],
		today: string,
		options: Partial<Parameters<typeof proposeDates>[0]> = {}
	) =>
		proposeDates({ candidates: planCandidates(notes, []), dates: week, today, ...options, notes });
	it('counts two scheduled posts on the same day toward a two-post goal', () => {
		expect(
			plan([note('extra')], week[0], {
				scheduled: [week[0], week[0]],
				preferences: { days: [1, 2, 3], goal: 2 }
			})
		).toEqual([]);
	});
	it('keeps the existing launch and skips references without author text', () => {
		expect(
			plan(
				[
					note('launch', '2026-03-27'),
					{ ...note('reference'), text: '', source_url: 'https://example.org' },
					note('attempts'),
					note('fix'),
					note('extra')
				],
				'2026-03-23'
			)
		).toEqual([
			{ id: 'attempts', planned_date: '2026-03-23', expected_revision: 3 },
			{ id: 'fix', planned_date: '2026-03-25', expected_revision: 3 }
		]);
	});
	it('leaves scheduled days alone in a Sunday-first workspace', () => {
		const sunday = weekDates('2026-03-26', 0, 0).map(String);
		expect(sunday[0]).toBe('2026-03-22');
		const result = proposeDates({
			notes: [],
			candidates: planCandidates([note('first'), note('second')], []),
			dates: sunday,
			today: '2026-03-22',
			scheduled: ['2026-03-27']
		});
		expect(result.map((item) => item.planned_date)).toEqual(['2026-03-23', '2026-03-25']);
	});
	it('never proposes the past or shifts the calendar day across daylight saving', () => {
		expect(plan([note('first'), note('second')], '2026-03-27')).toEqual([
			{ id: 'first', planned_date: '2026-03-27', expected_revision: 3 }
		]);
		expect(String(weekDates('2026-03-29', 1)[0])).toBe('2026-03-30');
	});
	it('plans drafts before ideas and leaves annotated inspiration out', () => {
		const candidates = planCandidates(
			[
				note('idea'),
				{ ...note('annotated'), source_url: 'https://example.org', text: 'Worth a reply' },
				{ ...note('excerpt'), source_excerpt: 'Their words', text: 'My take' },
				{ ...note('replied'), source_url: 'https://example.org', draft_text: 'My reply' },
				{ ...note('linked'), text: '', publication_id: 'post-linked' },
				note('scheduled', '2026-03-24')
			],
			[{ id: 'post-linked' }, { id: 'post-free' }]
		);
		expect(candidates).toEqual([
			{ id: 'replied', expected_revision: 3 },
			{ id: 'linked', expected_revision: 3 },
			{ id: 'post-free', draft: true },
			{ id: 'idea', expected_revision: 3 }
		]);
	});
	it('fills the chosen days up to the weekly goal, weekends included', () => {
		const result = proposeDates({
			notes: [],
			candidates: planCandidates([], [{ id: 'a' }, { id: 'b' }, { id: 'c' }]),
			dates: week,
			today: '2026-03-23',
			preferences: { days: [0, 6], goal: 2 }
		});
		expect(result).toEqual([
			{ id: 'a', planned_date: '2026-03-28', draft: true },
			{ id: 'b', planned_date: '2026-03-29', draft: true }
		]);
	});
	it('keeps only valid stored preferences', () => {
		expect(parseWeekPreferences('{"days":[6,1,1,9],"goal":4}')).toEqual({ days: [1, 6], goal: 4 });
		expect(parseWeekPreferences('{"days":[],"goal":0}')).toEqual({
			days: [1, 2, 3, 4, 5],
			goal: 3
		});
		expect(parseWeekPreferences('nope')).toEqual({ days: [1, 2, 3, 4, 5], goal: 3 });
	});
});

it('keeps a shared post link out of the author’s text', () => {
	expect(splitCapture('Try the opening\nhttps://example.com/p/12?q=2')).toEqual({
		text: 'Try the opening',
		source_url: 'https://example.com/p/12?q=2'
	});
	expect(splitCapture('https://')).toEqual({ text: 'https://' });
});
