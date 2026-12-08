import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { calendarReviewMarker } from './review-marker.ts';

// SAFETY: en.json is the flat message catalogue; every value in it is a string.
const english = JSON.parse(
	readFileSync(new URL('../../../messages/en.json', import.meta.url), 'utf8')
) as Record<string, string>;
const needsApproval = { label: english.workflows_awaiting_approval, prominent: true };
const clientApproved = { label: english.review_approved, prominent: false };

describe('calendarReviewMarker', () => {
	it('stays silent for workspaces that never use client review', () => {
		expect(calendarReviewMarker({ status: 'scheduled' }, false)).toBeNull();
		expect(calendarReviewMarker({ status: 'scheduled', review_state: '' }, false)).toBeNull();
		expect(calendarReviewMarker({ status: 'published' }, true)).toBeNull();
	});

	it('flags a scheduled post that was never sent once the workspace requires review', () => {
		expect(calendarReviewMarker({ status: 'scheduled' }, true)).toEqual(needsApproval);
		expect(calendarReviewMarker({ status: 'publishing', review_state: '' }, true)).toEqual(
			needsApproval
		);
	});

	it('flags any unapproved review state on a planned post', () => {
		for (const review_state of ['pending', 'changes_requested', 'needs_review']) {
			expect(calendarReviewMarker({ status: 'scheduled', review_state }, false)).toEqual(
				needsApproval
			);
		}
	});

	it('notes client approval quietly, including after publishing', () => {
		expect(calendarReviewMarker({ status: 'scheduled', review_state: 'approved' }, true)).toEqual(
			clientApproved
		);
		expect(calendarReviewMarker({ status: 'published', review_state: 'approved' }, false)).toEqual(
			clientApproved
		);
	});

	it('never flags a published post', () => {
		expect(
			calendarReviewMarker({ status: 'published', review_state: 'needs_review' }, true)
		).toBeNull();
	});
});
