import type { components } from '#lib/api/types.js';
import { deliveryRecoveryAction } from '#lib/delivery-presentation.ts';

type Publication = components['schemas']['PublicationResponse'];
type Destination = NonNullable<Publication['renditions']>[number];

/** What a person can do about one failed destination. */
export type FailureFix = 'wait' | 'retry' | 'edit' | 'reconnect' | 'review';

/** The post may be there already, so nothing may send it again. */
const MAY_BE_LIVE = [
	'ambiguous',
	'manual_resolution',
	'submitted',
	'processing',
	'awaiting_user',
	'provider_scheduled',
	'live'
];

/**
 * The server refuses a manual retry while its own is still to come, so a waiting
 * destination offers no button. An edit sends a corrected copy, so it is only offered
 * where the network refused the post: not where it may be live, nor halfway a thread.
 */
export function failureFix(destination: Destination, now: number): FailureFix {
	if (failureRetryAt(destination, now)) return 'wait';
	const recovery = deliveryRecoveryAction(destination.delivery, destination.status);
	if (recovery === 'manual_resolution' || recovery === 'reconcile') return 'review';
	if (MAY_BE_LIVE.includes(destination.delivery?.state ?? '')) return 'review';
	if (destination.segments?.some((segment) => segment.status === 'published')) {
		return recovery === 'retry' ? 'retry' : 'review';
	}
	if (destination.error_action === 'reconnect') return 'reconnect';
	if (destination.error_action === 'edit' || destination.delivery?.error_kind === 'validation') {
		return 'edit';
	}
	return recovery === 'retry' ? 'retry' : 'edit';
}

/**
 * The network has the post but did not answer clearly, or waits for the person there.
 * OpenPost keeps looking and never sends it again. Ordinary processing has no error.
 */
export function awaitsConfirmation(destination: Destination): boolean {
	const { delivery } = destination;
	return (
		destination.status !== 'failed' &&
		(delivery?.state === 'awaiting_user' ||
			(delivery?.state === 'processing' && Boolean(delivery.error_kind)))
	);
}

/** Whether a failed destination needs a look, or a fix, on the network itself. */
export function opensNetwork(destination: Destination, now: number): boolean {
	const fix = failureFix(destination, now);
	return fix === 'review' || (fix !== 'wait' && destination.error_action === 'open_provider');
}

/** When OpenPost tries again on its own, or '' when it will not. */
export function failureRetryAt(destination: Destination, now: number): string {
	const at = destination.error_retryable ? destination.error_retry_at : '';
	return at && Date.parse(at) > now ? at : '';
}

/**
 * The destinations a corrected copy of a failed post may send to: the ones that need an
 * edit, or every one the network refused when none does. Never one where it is live.
 */
export function destinationsToCorrect(
	publication: Pick<Publication, 'renditions'>,
	now = Date.now()
): Destination[] {
	const refused = (publication.renditions ?? []).filter(
		(destination) =>
			destination.status === 'failed' &&
			!destination.segments?.some((segment) => segment.status === 'published')
	);
	const having = (...fixes: FailureFix[]) =>
		refused.filter((destination) => fixes.includes(failureFix(destination, now)));
	const edits = having('edit');
	return edits.length ? edits : having('retry', 'reconnect');
}
