import { describe, expect, it } from 'vitest';
import { calendarItem, type Publication } from './calendar-item.ts';

const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
const refused = { id: 'x', status: 'failed', social_account_id: 'a' };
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
