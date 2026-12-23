import type { TextMention } from '@openpost/platform-text/mentions';
import { platformTextLength, type PlatformLimit } from '#lib/platform-limits.ts';
import { normalizeVariantRecord, type PostItem, type VariantPost } from './draft-utils';

type Variants = Map<string, Record<string, VariantPost>>;
type AuthoredText = Pick<PostItem, 'content' | 'mentions'>;

export interface ThreadEdit {
	posts: PostItem[];
	variants: Variants;
	/** The post to write in next, and where, as a string offset in its text. */
	index: number;
	caret: number;
}

const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).length;
const PARAGRAPH = '\n\n';

function shiftMentions(mentions: readonly TextMention[] | undefined, by: number): TextMention[] {
	return (mentions ?? []).map((span) => ({ ...span, start: span.start + by, end: span.end + by }));
}

function withMentions(content: string, spans: TextMention[]): AuthoredText {
	return { content, mentions: spans.length ? { version: 1, spans } : undefined };
}

/**
 * Moves the text after `offset` into a new post below. The first post keeps its media, poll and
 * account versions; an account with its own text keeps all of it there.
 */
export function splitPost(
	posts: PostItem[],
	variants: Variants,
	index: number,
	offset: number,
	key: string
): ThreadEdit {
	const post = posts[index];
	const head = post.content.slice(0, offset).trimEnd();
	const tail = post.content.slice(offset).trimStart();
	const headBytes = byteLength(head);
	const tailStart = byteLength(post.content.slice(0, post.content.length - tail.length));
	const spans = post.mentions?.spans ?? [];
	const keepsOwnText = (accountId: string) =>
		variants.get(accountId)?.[post.key]?.contentInherited === false;
	const links = post.trackedLinks ?? [];
	const headLinks = links.filter((link) => keepsOwnText(link.account_id) || link.end <= headBytes);
	const tailLinks = links
		.filter((link) => !keepsOwnText(link.account_id) && link.start >= tailStart)
		.map((link) => ({ ...link, start: link.start - tailStart, end: link.end - tailStart }));
	const first: PostItem = {
		...post,
		...withMentions(
			head,
			spans.filter((span) => span.end <= headBytes)
		),
		trackedLinks: headLinks.length ? headLinks : undefined
	};
	const second: PostItem = {
		key,
		...withMentions(
			tail,
			shiftMentions(
				spans.filter((span) => span.start >= tailStart),
				-tailStart
			)
		),
		mediaIds: [],
		trackedLinks: tailLinks.length ? tailLinks : undefined
	};
	const nextPosts = [...posts.slice(0, index), first, second, ...posts.slice(index + 1)];
	const nextVariants: Variants = new Map();
	for (const [accountId, record] of variants) {
		const own = keepsOwnText(accountId);
		nextVariants.set(
			accountId,
			normalizeVariantRecord(
				{
					...record,
					[key]: {
						content: own ? '' : tail,
						mentions: own ? undefined : second.mentions,
						mediaIds: [],
						contentInherited: !own,
						mediaInherited: true
					}
				},
				nextPosts
			)
		);
	}
	return { posts: nextPosts, variants: nextVariants, index: index + 1, caret: 0 };
}

/**
 * Joins a post onto the one above, for the shared text and for every account version. Returns null
 * when something in the post would not survive, such as its poll.
 */
export function mergeIntoPrevious(
	posts: PostItem[],
	variants: Variants,
	index: number,
	maximumMedia: number
): ThreadEdit | null {
	const above = posts[index - 1];
	const post = posts[index];
	if (!above || !post || post.poll) return null;
	const join = (left: AuthoredText, right: AuthoredText) => {
		const separator = left.content && right.content ? PARAGRAPH : '';
		const start = left.content.length + separator.length;
		const shift = byteLength(left.content + separator);
		return {
			start,
			shift,
			...withMentions(left.content + separator + right.content, [
				...(left.mentions?.spans ?? []),
				...shiftMentions(right.mentions?.spans, shift)
			])
		};
	};
	const joinMedia = (left: string[], right: string[]) => [...new Set([...left, ...right])];
	const shared = join(above, post);
	const mediaIds = joinMedia(above.mediaIds, post.mediaIds);
	if (mediaIds.length > maximumMedia) return null;

	const shifts = new Map<string, number>();
	const nextVariants: Variants = new Map();
	for (const [accountId, record] of variants) {
		const text = (item: PostItem) => {
			const own = record[item.key];
			return own && !own.contentInherited ? own : null;
		};
		const media = (item: PostItem) => {
			const own = record[item.key];
			return own && !own.mediaInherited ? own.mediaIds : null;
		};
		const [upper, lower] = [text(above), text(post)];
		const ownText = join(upper ?? above, lower ?? post);
		// An untouched empty version of the lower post is not a decision about the joined text.
		const keepsText = Boolean(upper || (lower && lower.content !== post.content));
		const ownMedia = joinMedia(media(above) ?? above.mediaIds, media(post) ?? post.mediaIds);
		const keepsMedia = Boolean(media(above) || media(post));
		if (keepsMedia && ownMedia.length > maximumMedia) return null;
		shifts.set(accountId, ownText.shift);
		const { [post.key]: _joined, ...rest } = record;
		nextVariants.set(accountId, {
			...rest,
			[above.key]: {
				content: keepsText ? ownText.content : shared.content,
				mentions: keepsText ? ownText.mentions : shared.mentions,
				mediaIds: keepsMedia ? ownMedia : mediaIds,
				contentInherited: !keepsText,
				mediaInherited: !keepsMedia
			}
		});
	}
	const trackedLinks = [
		...(above.trackedLinks ?? []),
		...(post.trackedLinks ?? []).map((link) => {
			const shift = shifts.get(link.account_id) ?? shared.shift;
			return { ...link, start: link.start + shift, end: link.end + shift };
		})
	];
	const joined: PostItem = {
		...above,
		content: shared.content,
		mentions: shared.mentions,
		mediaIds,
		link: above.link ?? post.link,
		trackedLinks: trackedLinks.length ? trackedLinks : undefined
	};
	const nextPosts = [...posts.slice(0, index - 1), joined, ...posts.slice(index + 1)];
	return { posts: nextPosts, variants: nextVariants, index: index - 1, caret: shared.start };
}

export const sameThread = (left: PostItem[], right: PostItem[]) =>
	left.length === right.length &&
	left.every(
		(post, index) =>
			post.key === right[index].key &&
			post.content === right[index].content &&
			post.mediaIds.join() === right[index].mediaIds.join()
	);

/**
 * Where the text stops fitting, as a string offset, or null when it fits everywhere. `counted` is
 * the text that is sent, which differs from the authored text when links are shortened.
 */
export function overflowStart(
	text: string,
	limits: PlatformLimit[],
	counted = text
): number | null {
	let start: number | null = null;
	for (const { key, limit } of limits) {
		if (platformTextLength(key, counted) <= limit) continue;
		const allowed =
			limit +
			(counted === text ? 0 : platformTextLength(key, text) - platformTextLength(key, counted));
		let fits = 0;
		let over = text.length;
		while (over - fits > 1) {
			const middle = (fits + over) >> 1;
			if (platformTextLength(key, text.slice(0, middle)) <= allowed) fits = middle;
			else over = middle;
		}
		// Never cut an emoji in half.
		if (/[\uDC00-\uDFFF]/.test(text[fits] ?? '') && fits > 0) fits -= 1;
		start = Math.min(start ?? text.length, fits);
	}
	return start;
}

/** The last place to break before `limit`: a paragraph, then a sentence, then a word. */
export function breakBefore(text: string, limit: number): number {
	const head = text.slice(0, limit);
	const floor = limit * 0.4;
	const paragraph = head.lastIndexOf('\n');
	if (paragraph > floor) return paragraph;
	const sentence = [...head.matchAll(/[.!?。！？]["')\]]*\s/g)].at(-1);
	if (sentence && sentence.index + sentence[0].length > floor)
		return sentence.index + sentence[0].length;
	const word = head.search(/\s\S*$/);
	return word > 0 ? word : limit;
}
