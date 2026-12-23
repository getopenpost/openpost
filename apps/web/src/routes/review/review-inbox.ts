import type { components } from '@openpost/api-contract';
import type { PublicationReview } from '@openpost/query-catalog';

export type ApprovalRequest = components['schemas']['PublicationReviewApprovalItem'];
export type ApprovalResult = components['schemas']['PublicationReviewApprovalResult'];

/** The batch approval endpoint accepts at most this many items per request. */
const approvalChunkSize = 50;

/** What the client answered during this visit. */
export type ReviewAnswer = { decision: 'approved' | 'changes_requested'; feedback: string };

/** Posts in the order they go out, then the ones without a date in the order they were sent. */
export function reviewsByDate(reviews: readonly PublicationReview[]) {
	const time = (review: PublicationReview) => {
		const dates = [
			review.snapshot.scheduled_at,
			...(review.snapshot.renditions ?? []).map((rendition) => rendition.schedule_override)
		].flatMap((date) => (date ? [Date.parse(date)] : []));
		return dates.length ? Math.min(...dates) : Number.MAX_SAFE_INTEGER;
	};
	return [...reviews].sort(
		(a, b) => time(a) - time(b) || Date.parse(a.created_at) - Date.parse(b.created_at)
	);
}

export type ApprovalSummary = {
	approved: Set<string>;
	/** Review IDs that leave the inbox: already decided, or no longer available. */
	removed: Set<string>;
	/** Review IDs whose post changed after it was sent; they stay and need sending again. */
	changed: Set<string>;
	alreadyDecided: number;
	unavailable: number;
	/** Items with no result because their request failed; they stay for a retry. */
	failed: number;
};

/** Approves each review at the epoch it was shown with and reports every item's outcome. */
export async function approveReviews(
	reviews: readonly { id: string; publication_id: string; epoch: number }[],
	send: (items: ApprovalRequest[]) => Promise<ApprovalResult[]>
): Promise<ApprovalSummary> {
	const summary: ApprovalSummary = {
		approved: new Set(),
		removed: new Set(),
		changed: new Set(),
		alreadyDecided: 0,
		unavailable: 0,
		failed: 0
	};
	for (let start = 0; start < reviews.length; start += approvalChunkSize) {
		const chunk = reviews.slice(start, start + approvalChunkSize);
		let results: ApprovalResult[] = [];
		try {
			results = await send(
				chunk.map((review) => ({
					publication_id: review.publication_id,
					review_id: review.id,
					expected_epoch: review.epoch
				}))
			);
		} catch {
			results = [];
		}
		const byReview = new Map(results.map((result) => [result.review_id, result.outcome]));
		for (const review of chunk) {
			const outcome = byReview.get(review.id);
			if (outcome === 'approved') summary.approved.add(review.id);
			else if (outcome === 'changed') summary.changed.add(review.id);
			else if (outcome) summary.removed.add(review.id);
			if (outcome === 'already_decided') summary.alreadyDecided += 1;
			else if (outcome === 'unavailable') summary.unavailable += 1;
			else if (!outcome) summary.failed += 1;
		}
	}
	return summary;
}
