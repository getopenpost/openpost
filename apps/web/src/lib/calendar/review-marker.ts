import { m } from '#lib/paraglide/messages.js';

export interface CalendarReviewMarker {
	label: string;
	/** Prominent markers appear on every calendar surface; quiet ones only in details. */
	prominent: boolean;
}

/**
 * Review label for a calendar post.
 *
 * The server admits a post to the queue only with a current approval, or with
 * no review at all when its workspace does not require one. A planned post
 * therefore lacks approval mainly when it was scheduled before an admin turned
 * on `require_client_review`: its `review_state` stays empty and publishing is
 * refused. Unapproved states are flagged too, in case one reaches the calendar.
 */
export function calendarReviewMarker(
	publication: { status: string; review_state?: string | null },
	workspaceRequiresReview: boolean
): CalendarReviewMarker | null {
	const state = publication.review_state || '';
	if (state === 'approved') return { label: m.review_approved(), prominent: false };
	const planned = publication.status === 'scheduled' || publication.status === 'publishing';
	if (planned && (state !== '' || workspaceRequiresReview)) {
		return { label: m.workflows_awaiting_approval(), prominent: true };
	}
	return null;
}
