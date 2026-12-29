import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { getLocalTimeZone } from '@internationalized/date';
import { formatDateTime, formatFullTimestamp } from '#lib/relative-time.ts';
import { getTimezoneLabel } from '#lib/settings/settings-data.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { z } from 'zod';

export type LinkPage = components['schemas']['ReviewLinkPage'];
export type LinkItem = components['schemas']['ReviewLinkItem'];
export type LinkAnswer = 'approved' | 'changes_requested';
export type LinkOutcome = components['schemas']['ReviewLinkDecisionResult']['outcome'];

const linkKey = 'openpost:review-link';
const nameKey = 'openpost:review-name';

/** The link is the only credential: nothing signed in, cached or referred goes with it. */
const guest = { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' } as const;

const tabSchema = z.object({
	token: z.string().regex(/^[a-f0-9]{64}$/),
	notes: z.record(z.string(), z.string())
});
export type LinkTab = z.infer<typeof tabSchema>;

/** The link this tab was opened with, or the one it held before a reload. */
export function takeLink(): LinkTab | undefined {
	const token = window.openPostReviewLink;
	delete window.openPostReviewLink;
	let held: LinkTab | undefined;
	try {
		held = tabSchema.parse(JSON.parse(sessionStorage.getItem(linkKey) ?? ''));
	} catch {
		// Nothing readable is kept in this tab.
	}
	if (!token || held?.token === token) return held;
	const tab = { token, notes: {} };
	keepLink(tab);
	return tab;
}

export function keepLink(tab: LinkTab) {
	try {
		sessionStorage.setItem(linkKey, JSON.stringify(tab));
	} catch {
		// The page works without it; a reload then needs the link again.
	}
}

export function forgetLink() {
	try {
		sessionStorage.removeItem(linkKey);
	} catch {
		// Storage is blocked, so nothing was kept.
	}
}

export function rememberedName() {
	try {
		return localStorage.getItem(nameKey) ?? '';
	} catch {
		return '';
	}
}

export function rememberName(name: string) {
	try {
		localStorage.setItem(nameKey, name);
	} catch {
		// The name is asked for again next time.
	}
}

export async function openLink(token: string): Promise<LinkPage> {
	const { data, response } = await client.POST('/review-links/open', { ...guest, body: { token } });
	if (data) return data;
	throw new UserFacingError(
		response.status === 429 ? m.approve_too_many() : m.approve_load_failed()
	);
}

/** Resolves to the outcome of each review, or to nothing when the link has ended. */
export async function answerLink(
	token: string,
	name: string,
	decision: LinkAnswer,
	feedback: string,
	items: readonly LinkItem[]
): Promise<Map<string, LinkOutcome> | undefined> {
	const { data, response } = await client.POST('/review-links/decide', {
		...guest,
		body: {
			token,
			name,
			decision,
			feedback,
			items: items.map((item) => ({ review_id: item.review_id, epoch: item.epoch }))
		}
	});
	if (data) return new Map(data.results.map((result) => [result.review_id, result.outcome]));
	if (response.status === 410) return undefined;
	throw new UserFacingError(response.status === 429 ? m.approve_too_many() : m.approve_failed());
}

/** One version of one post. A new version has a new key, so it counts as not seen. */
export function versionKey(item: LinkItem) {
	return `${item.review_id}:${item.epoch}`;
}

/** The reader's own clock, with its zone in words, so nobody has to ask whose 10:00 it is. */
export function outgoingTime(value: string | undefined, zone: 'long' | 'short' = 'long') {
	const date = zone === 'short' ? formatDateTime(value) : formatFullTimestamp(value);
	if (!date) return m.review_timing_later();
	return zone === 'short'
		? date
		: `${date} · ${getTimezoneLabel(getLocalTimeZone(), getLocaleTag())}`;
}

export function postLabel(item: LinkItem) {
	const rendition = item.post?.renditions?.[0];
	const text =
		rendition?.segments?.find((segment) => segment.body.trim())?.body ?? rendition?.body ?? '';
	return (
		rendition?.title?.trim() ||
		text
			.split('\n')
			.map((line) => line.trim())
			.find(Boolean) ||
		''
	);
}
