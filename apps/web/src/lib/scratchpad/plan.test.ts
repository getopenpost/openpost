import type { ScratchpadItem } from '@openpost/query-catalog';
import { describe, expect, it } from 'vitest';
import { proposeDates, splitCapture, weekDates } from './plan.ts';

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
	it('keeps the existing launch and skips references without author text', () => {
		const plan = proposeDates(
			[
				note('launch', '2026-03-27'),
				{ ...note('reference'), text: '', source_url: 'https://example.org' },
				note('attempts'),
				note('fix'),
				note('extra')
			],
			week,
			'2026-03-23'
		);
		expect(plan).toEqual([
			{ id: 'attempts', planned_date: '2026-03-23', expected_revision: 3 },
			{ id: 'fix', planned_date: '2026-03-25', expected_revision: 3 }
		]);
	});
	it('leaves scheduled days alone in a Sunday-first workspace', () => {
		const sunday = weekDates('2026-03-26', 0, 0).map(String);
		expect(sunday[0]).toBe('2026-03-22');
		const plan = proposeDates([note('first'), note('second')], sunday, '2026-03-22', [
			'2026-03-27'
		]);
		expect(plan.map((item) => item.planned_date)).toEqual(['2026-03-23', '2026-03-25']);
	});
	it('never proposes the past or shifts the calendar day across daylight saving', () => {
		expect(proposeDates([note('first'), note('second')], week, '2026-03-27')).toEqual([
			{ id: 'first', planned_date: '2026-03-27', expected_revision: 3 }
		]);
		expect(String(weekDates('2026-03-29', 1)[0])).toBe('2026-03-30');
	});
});

it('keeps a shared post link out of the author’s text', () => {
	expect(splitCapture('Try the opening\nhttps://example.com/p/12?q=2')).toEqual({
		text: 'Try the opening',
		source_url: 'https://example.com/p/12?q=2'
	});
	expect(splitCapture('https://')).toEqual({ text: 'https://' });
});
