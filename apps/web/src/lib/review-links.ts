import type { ReviewLink } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

export const reviewLinkDays = [7, 14, 30] as const;
export type SentPost = { id: string; expected_revision: number };

/**
 * Links are open to every workspace that does not require a client's approval. Where it
 * does, an admin decides whether an approval through a link counts.
 */
export function reviewLinksAllowed(settings: {
	require_client_review: boolean;
	allow_review_links: boolean;
}) {
	return !settings.require_client_review || settings.allow_review_links;
}

/** The token stays in the fragment, which browsers never send to a server. */
export function reviewLinkURL(token: string) {
	return `${window.location.origin}/approve#link=${token}`;
}

export function reviewLinkDay(value: string | Date) {
	const date = new Date(value);
	return date.toLocaleDateString(getLocaleTag(), {
		day: 'numeric',
		month: 'long',
		year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
	});
}

export function reviewLinkExpiry(days: number) {
	return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

export function reviewLinkPromise(until: string | Date, posts: number) {
	const date = reviewLinkDay(until);
	return posts === 1 ? m.review_link_promise_one({ date }) : m.review_link_promise({ date });
}

/** Sends posts through a new link and returns its address, which is shown only now. */
export async function createReviewLink(
	workspaceId: string,
	posts: SentPost[],
	note: string,
	days: number
) {
	const result = await client.POST('/review-links', {
		body: { workspace_id: workspaceId, note, publications: posts, days },
		cache: 'no-store'
	});
	return {
		error: result.error,
		status: result.response.status,
		url: result.data ? reviewLinkURL(result.data.token) : ''
	};
}

export async function resendReviewLink(
	workspaceId: string,
	linkId: string,
	posts: SentPost[],
	note: string
) {
	const result = await client.POST('/review-links/{id}/posts', {
		params: { path: { id: linkId } },
		body: { workspace_id: workspaceId, note, publications: posts }
	});
	return { error: result.error, status: result.response.status };
}

export async function stopReviewLink(workspaceId: string, linkId: string) {
	const result = await client.POST('/review-links/{id}/stop', {
		params: { path: { id: linkId } },
		body: { workspace_id: workspaceId }
	});
	if (result.error) throw new Error(result.error.detail || m.review_failed());
}

export function reviewLinkState(link: ReviewLink) {
	switch (link.status) {
		case 'open':
			return m.review_link_until({ date: reviewLinkDay(link.expires_at) });
		case 'finished':
			return m.review_link_finished();
		case 'stopped':
			return m.review_link_stopped();
		case 'expired':
			return m.settings_invitation_status_expired();
		default:
			return m.review_link_ended();
	}
}
