export type BatchReviewPost = { id: string; revision: number; label: string };

/** The server accepts one to this many posts per batch review request. */
export const BATCH_REVIEW_LIMIT = 20;

/**
 * Mirrors the single-post review control: only drafts can be sent, and a draft
 * already waiting on a client is not sent again.
 */
export function canSendForReview(publication: { status: string; review_state?: string }) {
	return publication.status === 'draft' && publication.review_state !== 'pending';
}

export function batchReviewSendable(count: number) {
	return count > 0 && count <= BATCH_REVIEW_LIMIT;
}

/** The parts of a rejected batch review response that name the post behind the rejection. */
export type BatchReviewProblem = { detail?: string; conflict?: { aggregate_id?: string } };
export type BatchReviewAnswer = { error?: BatchReviewProblem; status: number };

/**
 * Returns the selected post that blocked an all-or-nothing batch, read from a
 * revision conflict or a `post <id>: ...` detail, or '' when unknown.
 */
export function batchReviewBlockingPost(
	problem: BatchReviewProblem | undefined,
	ids: readonly string[]
) {
	const candidate =
		problem?.conflict?.aggregate_id ?? /^post (\S+): /.exec(problem?.detail ?? '')?.[1] ?? '';
	return ids.includes(candidate) ? candidate : '';
}

export function reviewPostLabel(title: string | undefined, content: string) {
	return (
		title?.trim() ||
		content
			.split('\n')
			.map((line) => line.trim())
			.find(Boolean) ||
		''
	);
}
