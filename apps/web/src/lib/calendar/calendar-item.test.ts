import { describe, expect, it } from 'vitest';
import { asSentences, calendarItem, platformLabel, type Publication } from './calendar-item.ts';

const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
const refused = { id: 'x', status: 'failed', social_account_id: 'a', platform: 'x' };
const waiting = { ...refused, id: 'y', error_retryable: true, error_retry_at: tomorrow };

function stateOf(...renditions: Partial<NonNullable<Publication['renditions']>[number]>[]) {
	// SAFETY: the calendar reads only the fields set here.
	const publication = {
		id: 'p',
		workspace_id: 'w',
		status: 'failed',
		scheduled_at: '2026-12-22T10:00:00Z',
		source_text: 'Kiln repair moved to January.',
		renditions
	} as Publication;
	return calendarItem(publication, {
		timeZone: 'Europe/Lisbon',
		accounts: [],
		canEdit: true,
		requiresReview: false
	})?.state;
}

describe('a failed post on the calendar', () => {
	it('asks for nothing while OpenPost sends it again by itself', () => {
		expect(stateOf(waiting)).toBe('retrying');
	});

	it('stays failed when any network needs a person', () => {
		expect(stateOf(waiting, refused)).toBe('failed');
		expect(stateOf({ ...waiting, error_retry_at: '2026-12-20T10:00:00Z' })).toBe('failed');
	});
});

describe('what the calendar says about a post', () => {
	it('names every network the way people write it', () => {
		expect(['discord', 'gmb', 'x'].map(platformLabel)).toEqual(['Discord', 'Google Business', 'X']);
	});

	it('ends each sentence once', () => {
		expect(asSentences(['9:00 AM', '', 'Remove it from the post.', 'Threads'])).toBe(
			'9:00 AM. Remove it from the post. Threads'
		);
	});
});
