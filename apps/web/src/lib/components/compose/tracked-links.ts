import { z } from 'zod';
import type { PostTextValue, TextMention } from '@openpost/platform-text/mentions';
import { composerURLs } from './composer-links';

/**
 * One account's tracked URL. `start` and `end` are UTF-8 byte offsets in the
 * text that account publishes, before any URL is replaced. The authored text
 * always keeps `url`; only outgoing text uses `short_url`.
 */
export const trackedLinkSchema = z
	.object({
		account_id: z.string().min(1),
		link_id: z.string().min(1),
		url: z.string().min(1),
		short_url: z.string().min(1),
		start: z.number().int().nonnegative(),
		end: z.number().int().positive()
	})
	.refine((link) => link.end > link.start);
export type ComposerTrackedLink = z.infer<typeof trackedLinkSchema>;

export interface LinkRange {
	url: string;
	start: number;
	end: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const byteLength = (value: string) => encoder.encode(value).length;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Reads the canonical API/draft JSON boundary.
export function readTrackedLinks(settings: unknown): ComposerTrackedLink[] | undefined {
	const parsed = z.object({ tracked_links: z.array(trackedLinkSchema) }).safeParse(settings);
	return parsed.success && parsed.data.tracked_links.length ? parsed.data.tracked_links : undefined;
}

/** URL occurrences with the byte offsets that assignments persist. */
export function linkRanges(body: string): LinkRange[] {
	return composerURLs(body).map(({ url, start, end }) => {
		const from = byteLength(body.slice(0, start));
		return { url, start: from, end: from + byteLength(body.slice(start, end)) };
	});
}

const sameRange = (left: LinkRange, right: LinkRange) =>
	left.start === right.start && left.end === right.end && left.url === right.url;

/**
 * Follows one URL through an edit. A URL the edit touched is lost, unless it is
 * the only copy on both sides, which covers text replaced as a whole.
 */
export function remapLinkRange<T extends LinkRange>(
	before: string,
	after: string,
	range: T
): T | undefined {
	if (before === after) return range;
	const old = encoder.encode(before);
	const next = encoder.encode(after);
	const shortest = Math.min(old.length, next.length);
	let prefix = 0;
	while (prefix < shortest && old[prefix] === next[prefix]) prefix += 1;
	let suffix = 0;
	while (
		suffix < shortest - prefix &&
		old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
	)
		suffix += 1;
	const candidates = linkRanges(after);
	const shift =
		range.end <= prefix
			? 0
			: range.start >= old.length - suffix
				? next.length - old.length
				: undefined;
	if (shift !== undefined) {
		const moved = { ...range, start: range.start + shift, end: range.end + shift };
		if (candidates.some((candidate) => sameRange(candidate, moved))) return moved;
	}
	const copies = candidates.filter((candidate) => candidate.url === range.url);
	if (copies.length !== 1 || linkRanges(before).filter(({ url }) => url === range.url).length !== 1)
		return undefined;
	return { ...range, start: copies[0].start, end: copies[0].end };
}

/** Moves the assignments that follow this text. Other accounts keep theirs. */
export function remapTrackedLinks(
	before: string,
	after: string,
	links: ComposerTrackedLink[] | undefined,
	follows: (accountId: string) => boolean
): ComposerTrackedLink[] | undefined {
	if (!links || before === after) return links;
	const next = links.flatMap((link) =>
		follows(link.account_id) ? (remapLinkRange(before, after, link) ?? []) : link
	);
	return next.length ? next : undefined;
}

/** The account's assignments that still match its text exactly, in text order. */
export function validTrackedLinks(
	body: string,
	links: ComposerTrackedLink[] | undefined,
	accountId: string
): ComposerTrackedLink[] {
	const own = links?.filter((link) => link.account_id === accountId);
	if (!own?.length) return [];
	return linkRanges(body).flatMap((range) => own.find((link) => sameRange(range, link)) ?? []);
}

/** What saving writes: selected accounts only, and nothing that no longer matches. */
export function trackedLinksForSave(
	links: ComposerTrackedLink[] | undefined,
	accountIds: string[],
	bodyFor: (accountId: string) => string
): ComposerTrackedLink[] | undefined {
	if (!links) return undefined;
	const next = accountIds.flatMap((id) => validTrackedLinks(bodyFor(id), links, id));
	return next.length ? next : undefined;
}

export const overlapsMention = (range: LinkRange, mentions: readonly TextMention[] | undefined) =>
	Boolean(mentions?.some((mention) => mention.start < range.end && mention.end > range.start));

/** The text an account sends: tracked URLs replaced once, mentions moved along. */
export function projectTrackedLinks(
	value: PostTextValue,
	links: ComposerTrackedLink[] | undefined,
	accountId: string
): PostTextValue {
	const applied = validTrackedLinks(value.body, links, accountId).filter(
		(link) => !overlapsMention(link, value.mentions)
	);
	if (!applied.length) return value;
	const bytes = encoder.encode(value.body);
	let body = '';
	let position = 0;
	for (const link of applied) {
		body += decoder.decode(bytes.subarray(position, link.start)) + link.short_url;
		position = link.end;
	}
	body += decoder.decode(bytes.subarray(position));
	if (!value.mentions) return { body };
	const shiftAt = (offset: number) =>
		applied
			.filter((link) => link.end <= offset)
			.reduce((total, link) => total + byteLength(link.short_url) - (link.end - link.start), 0);
	return {
		body,
		mentions: value.mentions.map((mention) => {
			const shift = shiftAt(mention.start);
			return { ...mention, start: mention.start + shift, end: mention.end + shift };
		})
	};
}

const SECRET_PARAMETER =
	/^(x-amz-.+|x-goog-.+|signature|sig|hmac|token|.*[-_]token|key-pair-id|policy|api[-_]?key|key|auth|code|password|secret|jwt|session|invite)$/i;
const PRIVATE_HOST =
	/^(localhost|.*\.(localhost|local|internal|lan|home|corp|test)|0\..*|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*)$/i;
const INVITE_HOSTS = new Set(['discord.gg', 'chat.whatsapp.com', 't.me']);
const SHORTENERS = new Set([
	'bit.ly',
	'buff.ly',
	'cutt.ly',
	'dub.sh',
	'goo.gl',
	'is.gd',
	'lnkd.in',
	'ow.ly',
	'rb.gy',
	'rebrand.ly',
	'short.io',
	't.co',
	't.ly',
	'tinyurl.com'
]);

export type LinkEligibility = 'ready' | 'quiet' | 'managed' | 'blocked';

/**
 * `quiet` links can be tracked on request but are never suggested, because they
 * may carry a secret or already be shortened elsewhere. Nothing is looked up.
 */
export function linkEligibility(url: string, managedHosts: readonly string[]): LinkEligibility {
	const parsed = URL.canParse(url) ? new URL(url) : undefined;
	if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) return 'blocked';
	const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
	if (managedHosts.includes(host)) return 'managed';
	if (parsed.username || parsed.password || !host.includes('.') || PRIVATE_HOST.test(host))
		return 'blocked';
	const bare = host.replace(/^www\./, '');
	if (
		SHORTENERS.has(bare) ||
		INVITE_HOSTS.has(bare) ||
		/\/(invite|reset|unsubscribe)(\/|$)/i.test(parsed.pathname) ||
		[...parsed.searchParams.keys()].some((name) => SECRET_PARAMETER.test(name))
	)
		return 'quiet';
	return 'ready';
}

/** The site a link leads to, without the path or query that could be private. */
export function linkSite(url: string): string {
	return URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : '';
}
