import { describe, expect, it } from 'vitest';
import {
	BATCH_REVIEW_LIMIT,
	batchReviewBlockingPost,
	batchReviewSendable,
	canSendForReview,
	reviewPostLabel
} from './batch-review';

describe('batch client review', () => {
	it('offers only drafts that are not already waiting on a client', () => {
		expect(canSendForReview({ status: 'draft' })).toBe(true);
		expect(canSendForReview({ status: 'draft', review_state: 'changes_requested' })).toBe(true);
		expect(canSendForReview({ status: 'draft', review_state: 'pending' })).toBe(false);
		expect(canSendForReview({ status: 'scheduled' })).toBe(false);
		expect(canSendForReview({ status: 'published' })).toBe(false);
	});

	it('allows one to twenty posts per send', () => {
		expect(BATCH_REVIEW_LIMIT).toBe(20);
		expect(batchReviewSendable(0)).toBe(false);
		expect(batchReviewSendable(1)).toBe(true);
		expect(batchReviewSendable(20)).toBe(true);
		expect(batchReviewSendable(21)).toBe(false);
	});

	it('finds the post that blocked the batch from a revision conflict body', () => {
		const body = {
			status: 409,
			detail: 'This draft changed.',
			conflict: { aggregate_type: 'publication', aggregate_id: 'pub-2' }
		};
		expect(batchReviewBlockingPost(body, ['pub-1', 'pub-2'])).toBe('pub-2');
	});

	it('finds the post that blocked the batch from a prefixed conflict detail', () => {
		const body = {
			status: 409,
			detail: 'post pub-1: cancel the schedule before sending'
		};
		expect(batchReviewBlockingPost(body, ['pub-1', 'pub-2'])).toBe('pub-1');
	});

	it('ignores conflicts that name a post outside the selection', () => {
		expect(batchReviewBlockingPost({ detail: 'post other: no' }, ['pub-1'])).toBe('');
		expect(batchReviewBlockingPost({ detail: 'something else' }, ['pub-1'])).toBe('');
		expect(batchReviewBlockingPost(undefined, ['pub-1'])).toBe('');
	});

	it('labels a post by title, then by its first non-empty line', () => {
		expect(reviewPostLabel('Launch', 'Body')).toBe('Launch');
		expect(reviewPostLabel('  ', '\n  First line\nSecond')).toBe('First line');
		expect(reviewPostLabel('', '')).toBe('');
	});
});
