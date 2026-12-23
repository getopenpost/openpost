import { composerURLs } from '../composer-links';
import type { PostTextValue, TextMention } from '@openpost/platform-text/mentions';
import type { PostTextHunk, PostTextRange } from '@openpost/ui/post-editor-change';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const byteLength = (text: string) => encoder.encode(text).length;

/** The range without blank edges, or null when nothing else is in it. */
export function trimRange(text: string, { start, end }: PostTextRange): PostTextRange | null {
	const part = text.slice(start, end);
	const inner = part.trim();
	if (!inner) return null;
	const lead = part.indexOf(inner);
	return { start: start + lead, end: start + lead + inner.length };
}

/** The block of lines around the caret, up to the blank lines that separate it. */
export function paragraphAt(text: string, caret: number): PostTextRange | null {
	const breaks = /\n[^\S\n]*(?:\n[^\S\n]*)+/g;
	let start = 0;
	for (const { 0: gap, index } of text.matchAll(breaks)) {
		if (caret <= index) return trimRange(text, { start, end: index });
		start = index + gap.length;
		if (caret < start) return null;
	}
	return trimRange(text, { start, end: text.length });
}

/** The selected mentions inside a range, with string offsets. */
export function mentionsIn(
	{ body, mentions = [] }: PostTextValue,
	{ start, end }: PostTextRange
): (PostTextRange & { mention: TextMention })[] {
	if (!mentions.length) return [];
	const bytes = encoder.encode(body);
	return mentions.flatMap((mention) => {
		const from = decoder.decode(bytes.subarray(0, mention.start)).length;
		const to = from + mention.text.length;
		return from >= start && to <= end ? [{ start: from, end: to, mention }] : [];
	});
}

function occurrences(text: string, label: string): number[] {
	const found: number[] = [];
	for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + label.length))
		found.push(at);
	return found;
}

/**
 * The new words with the identities the old ones carried. The second "@ana" stays the second one,
 * so a mention that was only text never takes over someone else's identity.
 */
export function carryMentions(
	value: PostTextValue,
	range: PostTextRange,
	replacement: string
): PostTextValue {
	if (value.mentions === undefined) return { body: replacement };
	const before = value.body.slice(range.start, range.end);
	const taken = new Set<number>();
	const spans = mentionsIn(value, range).flatMap(({ start, mention }) => {
		const places = occurrences(replacement, mention.text);
		const ordinal = occurrences(before, mention.text).indexOf(start - range.start);
		const at = places[Math.min(Math.max(ordinal, 0), places.length - 1)];
		if (at === undefined || taken.has(at)) return [];
		taken.add(at);
		const from = byteLength(replacement.slice(0, at));
		return [{ ...mention, start: from, end: from + byteLength(mention.text) }];
	});
	return { body: replacement, mentions: spans.sort((a, b) => a.start - b.start) };
}

/** Words, spaces and punctuation. Links and mentions stay whole, and so do joined emoji. */
function words(text: string, whole: readonly string[]): string[] {
	const parts: string[] = [];
	const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
	const split = (piece: string) => {
		for (const { segment } of segmenter.segment(piece)) parts.push(segment);
	};
	const kept = [
		...composerURLs(text).map(({ start, end }) => ({ start, end })),
		...whole.flatMap((label) =>
			occurrences(text, label).map((start) => ({ start, end: start + label.length }))
		)
	].sort((a, b) => a.start - b.start || b.end - a.end);
	let at = 0;
	for (const { start, end } of kept) {
		if (start < at) continue;
		split(text.slice(at, start));
		parts.push(text.slice(start, end));
		at = end;
	}
	split(text.slice(at));
	return parts;
}

/** The range with the words, links and mentions it cuts into made whole. */
export function wholeWords(
	text: string,
	{ start, end }: PostTextRange,
	mentions: readonly string[] = []
): PostTextRange {
	const grown = { start, end };
	let at = 0;
	for (const word of words(text, mentions)) {
		const next = at + word.length;
		if (word.trim()) {
			if (at < start && start < next) grown.start = at;
			if (at < end && end < next) grown.end = next;
		}
		at = next;
	}
	return grown;
}

/** Above this many comparisons the texts are shown whole. */
const MAX_COMPARISONS = 4_000_000;

/**
 * What changes between two texts, as few and as readable pieces as possible. Words that stay
 * are not struck and written again, unless so little stays that the pieces would be confetti.
 */
export function changeHunks(
	before: string,
	after: string,
	mentions: readonly string[] = []
): PostTextHunk[] {
	if (before === after) return [];
	const everything = [{ start: 0, end: before.length, insert: after }];
	const old = words(before, mentions);
	const next = words(after, mentions);
	let head = 0;
	while (head < old.length && head < next.length && old[head] === next[head]) head += 1;
	let tail = 0;
	while (
		tail < old.length - head &&
		tail < next.length - head &&
		old[old.length - 1 - tail] === next[next.length - 1 - tail]
	)
		tail += 1;
	const a = old.slice(head, old.length - tail);
	const b = next.slice(head, next.length - tail);
	if (a.length * b.length > MAX_COMPARISONS) return everything;

	const width = b.length + 1;
	const common = new Uint16Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i -= 1)
		for (let j = b.length - 1; j >= 0; j -= 1)
			common[i * width + j] =
				a[i] === b[j]
					? common[(i + 1) * width + j + 1] + 1
					: Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);

	const hunks: PostTextHunk[] = [];
	let open: PostTextHunk | undefined;
	/** Kept text since the last change. */
	let gap = '';
	let kept = [...old.slice(0, head), ...old.slice(old.length - tail)].join('').trim().length;
	let at = old.slice(0, head).join('').length;
	const change = () => {
		// A short word between two changes reads better as part of them.
		if (open && gap.trim().length <= 3 && !gap.includes('\n')) {
			open.insert += gap;
			open.end = at;
			kept -= gap.trim().length;
		} else {
			open = { start: at, end: at, insert: '' };
			hunks.push(open);
		}
		gap = '';
		return open;
	};
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			gap += a[i];
			kept += a[i].trim().length;
			at += a[i].length;
			i += 1;
			j += 1;
		} else if (
			i < a.length &&
			(j === b.length || common[(i + 1) * width + j] >= common[i * width + j + 1])
		) {
			const hunk = change();
			at += a[i].length;
			hunk.end = at;
			i += 1;
		} else {
			change().insert += b[j];
			j += 1;
		}
	}
	const longest = Math.max(before.trim().length, after.trim().length);
	return kept / longest < 0.35 ? everything : hunks;
}
