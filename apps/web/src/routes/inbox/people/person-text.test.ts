import type { Person } from '@openpost/query-catalog';
import { describe, expect, it } from 'vitest';
import { contact, facts, hasHistory } from './person-text.ts';

const now = new Date(2026, 9, 20, 12).getTime();
const day = (year: number, month: number, date: number) =>
	new Date(year, month - 1, date, 9).toISOString();
const person = (fields: Partial<Person>): Person => ({
	id: 'p',
	platform: 'instagram',
	name: 'Teresa',
	handle: 'teresa',
	first_time: false,
	comments: 0,
	mentions: 0,
	reviews: 0,
	...fields
});

describe('the line about a person', () => {
	it('says how often, since when and when they were last answered', () => {
		expect(
			facts(
				person({
					comments: 9,
					first_at: day(2026, 8, 4),
					last_answered_at: day(2026, 10, 3)
				}),
				now
			)
		).toBe('9 comments since August · you last answered Oct 3');
	});

	it('says only that it is the first time', () => {
		expect(facts(person({ comments: 2, first_time: true, first_at: day(2026, 10, 20) }), now)).toBe(
			'First time here'
		);
	});

	it('stays away for one old comment, which is the one that is open', () => {
		const once = person({ comments: 1, first_at: day(2026, 3, 1) });
		expect(facts(once, now)).toBe('');
		expect(hasHistory(once)).toBe(false);
	});

	it('counts what is known and leaves out messages it could not read', () => {
		expect(contact(person({ comments: 1, messages: 4, first_at: day(2025, 12, 31) }), now)).toBe(
			'1 comment, 4 messages since December 2025'
		);
		expect(contact(person({ comments: 3 }), now)).toBe('3 comments');
	});

	it('names the day within this month, and yesterday across midnight', () => {
		expect(
			facts(
				person({
					comments: 2,
					first_at: day(2026, 10, 1),
					last_answered_at: new Date(2026, 9, 19, 23, 59).toISOString()
				}),
				now
			)
		).toBe('2 comments since Oct 1 · you last answered yesterday');
	});
});
