import type { components } from '#lib/api/types.js';
import type { CommandPaletteItem } from './palette-store.svelte';
import { normalize } from './palette-score';

export type PalettePost = Pick<
	components['schemas']['PublicationResponse'],
	| 'id'
	| 'status'
	| 'title'
	| 'source_text'
	| 'segments'
	| 'scheduled_at'
	| 'created_at'
	| 'updated_at'
> & { revision?: number };

const postLabelLimit = 80;

/** First non-empty line of the post text, shortened to fit one palette row. */
export function postLabel(post: PalettePost, untitled: string, limit = postLabelLimit): string {
	const text =
		post.source_text.trim() ||
		(post.segments ?? []).find((segment) => segment.body.trim())?.body.trim() ||
		post.title.trim();
	const line =
		text
			.split(/\r?\n/)
			.find((candidate) => candidate.trim())
			?.trim() ?? '';
	if (!line) return untitled;
	return line.length > limit ? `${line.slice(0, limit).trimEnd()}…` : line;
}

/** True when the post contains every word of the search, in any order, as the server matches it. */
export function postMatchesSearch(post: PalettePost, search: string): boolean {
	const text = normalize(
		[post.source_text, post.title, ...(post.segments ?? []).map((segment) => segment.body)].join(
			' '
		)
	);
	return normalize(search)
		.split(/\s+/)
		.every((word) => text.includes(word));
}

export interface PostItemOptions {
	untitled: string;
	statusLabel: (status: string) => string;
	formatDate: (value: string) => string;
	open: (href: string) => void;
	/** Runs instead of opening the post, such as planning a draft. */
	choose?: (post: PalettePost) => void;
	enterLabel?: string;
	/** The text the server matched on; keeps the palette filter from hiding the row. */
	query?: string;
}

export function postPaletteItem(post: PalettePost, options: PostItemOptions): CommandPaletteItem {
	const date = post.scheduled_at || post.updated_at || post.created_at;
	const label = postLabel(post, options.untitled);
	return {
		id: `post:${post.id}`,
		label,
		icon: 'publications',
		keywords: options.query ? [options.query] : undefined,
		context: [options.statusLabel(post.status), date ? options.formatDate(date) : '']
			.filter(Boolean)
			.join(' · '),
		enterLabel: options.enterLabel,
		run: () =>
			options.choose
				? options.choose(post)
				: options.open(`/publications/${encodeURIComponent(post.id)}`)
	};
}

/** Newest update first, then at most `limit`. */
export function mostRecentlyUpdated<
	T extends Pick<PalettePost, 'id' | 'updated_at' | 'created_at'>
>(posts: readonly T[], limit: number): T[] {
	const seen = new Set<string>();
	return posts
		.filter((post) => !seen.has(post.id) && seen.add(post.id))
		.sort(
			(a, b) => Date.parse(b.updated_at || b.created_at) - Date.parse(a.updated_at || a.created_at)
		)
		.slice(0, limit);
}
