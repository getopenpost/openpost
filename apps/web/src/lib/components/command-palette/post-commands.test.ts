import { describe, expect, it } from 'vitest';
import {
	mostRecentlyUpdated,
	postLabel,
	postMatchesSearch,
	postPaletteItem,
	type PalettePost
} from './post-commands';

function post(overrides: Partial<PalettePost> = {}): PalettePost {
	return {
		id: 'pub 1',
		status: 'draft',
		title: '',
		source_text: 'Launch day is here\nSecond line',
		segments: [],
		created_at: '2026-11-01T10:00:00Z',
		updated_at: '2026-11-02T10:00:00Z',
		...overrides
	};
}

const options = {
	untitled: 'Untitled post',
	statusLabel: (status: string) => status.toUpperCase(),
	formatDate: (value: string) => value.slice(0, 10),
	open: () => undefined
};

describe('post search guard', () => {
	it('keeps posts whose text, thread or title contains the search, ignoring case', () => {
		expect(postMatchesSearch(post(), 'LAUNCH')).toBe(true);
		expect(
			postMatchesSearch(
				// SAFETY: the search guard reads only each segment's body.
				post({ source_text: '', segments: [{ body: 'A launch thread' }] as never }),
				'launch'
			)
		).toBe(true);
		expect(postMatchesSearch(post({ source_text: 'Product defaults' }), 'launch')).toBe(false);
	});
});

describe('post palette items', () => {
	it('labels with the first non-empty line, truncated', () => {
		expect(postLabel(post({ source_text: '\n\n  First  \nSecond' }), 'Untitled')).toBe('First');
		expect(postLabel(post({ source_text: 'x'.repeat(100) }), 'Untitled', 10)).toBe(
			`${'x'.repeat(10)}…`
		);
	});

	it('falls back to the first segment, the title, then the untitled label', () => {
		// SAFETY: postLabel reads only each segment's body.
		const segments = [{ body: ' ' }, { body: 'Thread opener' }] as PalettePost['segments'];
		expect(postLabel(post({ source_text: '', segments }), 'Untitled')).toBe('Thread opener');
		expect(postLabel(post({ source_text: '', title: 'Title' }), 'Untitled')).toBe('Title');
		expect(postLabel(post({ source_text: ' ', title: '' }), 'Untitled')).toBe('Untitled');
	});

	it('shows status and date as context, prefers the schedule, and opens the post page', () => {
		const opened: string[] = [];
		const item = postPaletteItem(post({ scheduled_at: '2026-12-24T09:00:00Z' }), {
			...options,
			open: (href) => void opened.push(href)
		});
		expect(item).toMatchObject({
			id: 'post:pub 1',
			label: 'Launch day is here',
			context: 'DRAFT · 2026-12-24'
		});
		item.run();
		expect(opened).toEqual(['/publications/pub%201']);
	});

	it('keeps server matches visible by carrying the search text as a keyword', () => {
		expect(postPaletteItem(post(), { ...options, query: 'launch' }).keywords).toEqual(['launch']);
		expect(postPaletteItem(post(), options).keywords).toBeUndefined();
	});

	it('lists the most recently updated posts once each', () => {
		const posts = [
			post({ id: 'old', updated_at: '2026-01-01T00:00:00Z' }),
			post({ id: 'new', updated_at: '2026-11-20T00:00:00Z' }),
			post({ id: 'new', updated_at: '2026-11-20T00:00:00Z' }),
			post({ id: 'mid', updated_at: '2026-06-01T00:00:00Z' })
		];
		expect(mostRecentlyUpdated(posts, 2).map((candidate) => candidate.id)).toEqual(['new', 'mid']);
	});
});
