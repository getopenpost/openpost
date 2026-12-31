import { m } from '#lib/paraglide/messages.js';

export function publicationStatusLabel(status: string): string {
	switch (status) {
		case 'scheduled':
			return m.activity_status_scheduled();
		case 'published':
			return m.activity_status_published();
		case 'failed':
			return m.activity_status_failed();
		case 'publishing':
			return m.activity_status_publishing();
		case 'ready':
			return m.common_pending();
		default:
			return m.activity_status_draft();
	}
}
