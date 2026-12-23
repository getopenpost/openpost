import type { components } from '#lib/api/types.js';

export type Destination = NonNullable<
	components['schemas']['PublicationResponse']['renditions']
>[number];

/** Where one destination stands, in the words a person would use. */
export type SendState = 'draft' | 'queued' | 'sending' | 'live' | 'failed';

export function destinationUrl(destination: Destination): string {
	if (destination.remote_unavailable_at) return '';
	return destination.delivery?.external_url || destination.external_url || '';
}

export function destinationState(destination: Destination): SendState {
	switch (destination.delivery?.state || destination.status) {
		case 'live':
		case 'published':
		case 'success':
			return 'live';
		case 'failed':
		case 'rejected':
		case 'ambiguous':
		case 'manual_resolution':
			return 'failed';
		case 'publishing':
		case 'submitted':
		case 'processing':
		case 'awaiting_user':
			return 'sending';
		case 'queued':
		case 'scheduled':
		case 'provider_scheduled':
			return 'queued';
		default:
			return 'draft';
	}
}
