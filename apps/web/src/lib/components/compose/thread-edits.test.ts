import { expect, it } from 'vitest';
import type { PostItem, VariantPost } from './draft-utils';
import { breakBefore, mergeIntoPrevious, overflowStart, splitPost } from './thread-edits';

const person = { provider: 'bluesky', kind: 'person', id: 'did:plc:ana' } as const;
// "é" is two bytes, so every span after it proves byte offsets rather than string offsets.
const post: PostItem = {
	key: 'one',
	content: 'Café is open.\n\nAsk @ana at https://a.pt/x',
	mentions: { version: 1, spans: [{ start: 20, end: 24, text: '@ana', target: person }] },
	trackedLinks: [
		{
			account_id: 'x',
			link_id: 'l',
			url: 'https://a.pt/x',
			short_url: 'https://s.pt/1',
			start: 28,
			end: 42
		}
	],
	mediaIds: ['m1']
};

it('splits at the caret and moves mentions and tracked links with their text', () => {
	const result = splitPost([post], new Map(), 0, 14, 'two');
	expect(result.posts.map((item) => item.content)).toEqual([
		'Café is open.',
		'Ask @ana at https://a.pt/x'
	]);
	expect(result.posts[0].mentions).toBeUndefined();
	expect(result.posts[1].mentions?.spans[0]).toMatchObject({ start: 4, end: 8, text: '@ana' });
	expect(result.posts[1].trackedLinks?.[0]).toMatchObject({ start: 12, end: 26 });
	expect(result.posts.map((item) => item.mediaIds)).toEqual([['m1'], []]);
	expect(result).toMatchObject({ index: 1, caret: 0 });
});

it('joining a split post restores the text, mentions, links and media', () => {
	const split = splitPost([post], new Map(), 0, 14, 'two');
	const joined = mergeIntoPrevious(split.posts, split.variants, 1, 20);
	expect(joined?.posts).toEqual([
		expect.objectContaining({
			key: 'one',
			content: post.content,
			mentions: post.mentions,
			trackedLinks: post.trackedLinks,
			mediaIds: ['m1']
		})
	]);
	expect(joined?.caret).toBe(15);
});

it("keeps an account's own text whole when the shared post splits, and joins it back", () => {
	const own: VariantPost = {
		content: 'Only on X',
		mediaIds: ['m1'],
		contentInherited: false,
		mediaInherited: true
	};
	const split = splitPost([post], new Map([['x', { one: own }]]), 0, 14, 'two');
	expect(split.variants.get('x')).toMatchObject({
		one: { content: 'Only on X', contentInherited: false },
		two: { content: '', contentInherited: false }
	});
	const joined = mergeIntoPrevious(split.posts, split.variants, 1, 20);
	expect(joined?.variants.get('x')).toEqual({
		one: expect.objectContaining({
			content: 'Only on X',
			contentInherited: false,
			mediaInherited: true
		})
	});
});

it("joins an account's own lower text instead of dropping it", () => {
	const posts: PostItem[] = [
		{ key: 'a', content: 'Up', mediaIds: [] },
		{ key: 'b', content: 'Down', mediaIds: [] }
	];
	const variants = new Map([
		[
			'x',
			{
				a: { content: 'Up', mediaIds: [], contentInherited: true, mediaInherited: true },
				b: { content: 'Down on X', mediaIds: [], contentInherited: false, mediaInherited: true }
			}
		]
	]);
	expect(mergeIntoPrevious(posts, variants, 1, 20)?.variants.get('x')).toEqual({
		a: expect.objectContaining({ content: 'Up\n\nDown on X', contentInherited: false })
	});
});

it('refuses to join when a poll or too many attachments would be lost', () => {
	const above: PostItem = { key: 'a', content: 'Up', mediaIds: ['1', '2'] };
	expect(
		mergeIntoPrevious([above, { key: 'b', content: 'x', mediaIds: ['3'] }], new Map(), 1, 2)
	).toBeNull();
	const poll = { question: '', options: [], duration_seconds: 86400, destinations: {} };
	expect(
		mergeIntoPrevious([above, { key: 'b', content: 'x', mediaIds: [], poll }], new Map(), 1, 20)
	).toBeNull();
});

it('finds where text stops fitting the tightest network', () => {
	const limits = [
		{ platform: 'Threads', key: 'threads', limit: 500 },
		{ platform: 'Bluesky', key: 'bluesky', limit: 300 }
	];
	expect(overflowStart('a'.repeat(300), limits)).toBeNull();
	expect(overflowStart('a'.repeat(320), limits)).toBe(300);
	// Sent 40 characters shorter than written, so 40 more fit.
	expect(overflowStart('a'.repeat(345), limits, 'a'.repeat(305))).toBe(340);
});

it('breaks at a paragraph, then a sentence, then a word', () => {
	expect(breakBefore('First part here\nsecond part goes on', 20)).toBe(15);
	expect(breakBefore('One is done. Two goes on and on', 20)).toBe(13);
	expect(breakBefore('several words without a stop', 20)).toBe(13);
	expect(breakBefore('x'.repeat(30), 20)).toBe(20);
});
