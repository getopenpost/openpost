import { describe, expect, it } from 'vitest';
import type { components } from '#lib/api/types.js';
import { awaitsConfirmation, destinationsToCorrect, failureFix, opensNetwork } from './failure-fix';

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

describe('sending someone to the network', () => {
	it.each(['ambiguous', 'manual_resolution', 'submitted'])(
		'opens it for a %s post instead of offering to send it again',
		(state) => {
			const unsure = destination('instagram', state, { error_action: 'open_provider' });
			expect(opensNetwork(unsure, now)).toBe(true);
			expect(failureFix(unsure, now)).toBe('review');
		}
	);

	it('opens it beside the retry when the fix is made there', () => {
		const permission = destination('discord', 'rejected', {
			error_action: 'open_provider',
			// SAFETY: only the state and recovery of a delivery are read.
			delivery: { state: 'rejected', recovery_action: 'retry' } as Destination['delivery']
		});
		expect(opensNetwork(permission, now)).toBe(true);
		expect(failureFix(permission, now)).toBe('retry');
	});

	it('leaves it out for a fix made in OpenPost, and while OpenPost waits to try again', () => {
		expect(opensNetwork(destination('x', 'rejected'), now)).toBe(false);
		const waiting = destination('x', 'rejected', {
			error_action: 'open_provider',
			error_retryable: true,
			error_retry_at: '2026-12-23T11:00:00Z'
		});
		expect(opensNetwork(waiting, now)).toBe(false);
	});

	it('tells an unclear answer from ordinary processing', () => {
		const sent = (delivery: Partial<NonNullable<Destination['delivery']>>) =>
			destination('instagram', '', {
				status: 'publishing',
				// SAFETY: only the state and error of a delivery are read.
				delivery: delivery as Destination['delivery']
			});
		expect(awaitsConfirmation(sent({ state: 'processing', error_kind: 'provider_unknown' }))).toBe(
			true
		);
		expect(awaitsConfirmation(sent({ state: 'awaiting_user' }))).toBe(true);
		expect(awaitsConfirmation(sent({ state: 'processing' }))).toBe(false);
	});
});
