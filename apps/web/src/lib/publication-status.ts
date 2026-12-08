import { m } from '#lib/paraglide/messages.js';

export type PublicationStatusTone = 'neutral' | 'info' | 'success' | 'destructive';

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

export function publicationStatusTone(status: string): PublicationStatusTone {
	switch (status) {
		case 'published':
			return 'success';
		case 'failed':
			return 'destructive';
		case 'publishing':
		case 'ready':
			return 'info';
		default:
			return 'neutral';
	}
}

export function publicationStatusTextClass(status: string): string {
	switch (status) {
		case 'scheduled':
			return 'text-warning-foreground';
		case 'publishing':
		case 'ready':
			return 'text-info-foreground';
		case 'published':
			return 'text-success-foreground';
		case 'failed':
			return 'text-destructive';
		default:
			return 'text-muted-foreground';
	}
}
