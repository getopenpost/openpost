import { describe, expect, it } from 'vitest';
import type { components } from '#lib/api/types.js';
import { destinationsToCorrect, failureFix } from './failure-fix';

type Destination = NonNullable<components['schemas']['PublicationResponse']['renditions']>[number];

const now = Date.parse('2026-12-23T10:00:00Z');
const destination = (id: string, state: string, overrides: Partial<Destination> = {}) =>
	// SAFETY: a fixture with every field the code under test reads.
	({
		id,
		status: state === 'live' ? 'published' : 'failed',
		error_action: 'edit',
		delivery: { state },
		...overrides
	}) as Destination;
const ids = (...renditions: Destination[]) =>
	destinationsToCorrect({ renditions }, now).map(({ id }) => id);

describe('correcting a partly failed post', () => {
	it('never includes a network where the post is live', () => {
		expect(ids(destination('linkedin', 'live'), destination('x', 'rejected'))).toEqual(['x']);
	});

	it.each(['ambiguous', 'submitted', 'processing', 'awaiting_user', 'provider_scheduled'])(
		'never includes a network where a %s post may be live',
		(state) => {
			const unsure = destination('x', state, { error_action: 'retry' });
			expect(failureFix(unsure, now)).toBe('review');
			expect(ids(unsure)).toEqual([]);
		}
	);

	it('never sends the start of a half-published thread again', () => {
		const half = destination('x', 'rejected', {
			// SAFETY: only the status of each part is read.
			segments: [{ status: 'published' }, { status: 'failed' }] as Destination['segments']
		});
		expect(ids(half)).toEqual([]);
	});

	it('takes only the network that needs an edit, or every refused one when none does', () => {
		const retry = destination('threads', 'rejected', {
			error_action: undefined,
			// SAFETY: only the state and recovery of a delivery are read.
			delivery: { state: 'rejected', recovery_action: 'retry' } as Destination['delivery']
		});
		expect(ids(destination('x', 'rejected'), retry)).toEqual(['x']);
		expect(ids(retry)).toEqual(['threads']);
	});
});
