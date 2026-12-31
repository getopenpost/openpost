import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	counterPlatforms,
	marketingRouteManifest,
	previewTools
} from '@openpost/social-images/marketing';
import { toolArticles } from '../_articles';
import {
	COUNTER_PLATFORMS,
	THREAD_PLATFORMS,
	buildPostingPlan,
	describeLookupFailure,
	formatLinkedInText,
	parseSocialHandle,
	platformTextCount,
	splitSmartThread,
	wordCount
} from './tool-utils';

describe('posting planner', () => {
	const options = {
		audienceTimezone: 'UTC',
		localTimezone: 'UTC',
		days: [1],
		windowStart: '09:00',
		windowEnd: '09:01'
	};

	it('requires a valid count and enough distinct minutes to schedule every post', () => {
		expect(buildPostingPlan({ ...options, postsPerWeek: 3 })).toEqual([]);
		expect(buildPostingPlan({ ...options, postsPerWeek: 1.5 })).toEqual([]);
		expect(
			buildPostingPlan({ ...options, postsPerWeek: 2 }).map((slot) => slot.audienceTime)
		).toEqual(['09:00', '09:01']);
	});
});

describe('public text tools', () => {
	it('uses the publishing count rules for platform text', () => {
		expect(platformTextCount('é', 'threads')).toBe(1);
		expect(platformTextCount('日本語', 'threads')).toBe(3);
		expect(platformTextCount('❤️', 'threads')).toBe(6);
		expect(platformTextCount('example.com', 'x')).toBe(23);
		expect(platformTextCount('https://example.com.', 'x')).toBe(24);
		expect(platformTextCount('👨‍👩‍👧‍👦', 'bluesky')).toBe(1);
		expect(platformTextCount('👨‍👩‍👧‍👦', 'mastodon')).toBe(1);
	});

	it('splits Threads text without exceeding the platform limit', () => {
		const limit = COUNTER_PLATFORMS.find((item) => item.key === 'threads')!.limit;
		const parts = splitSmartThread('é'.repeat(1200), 'threads', limit, true);
		expect(parts.map((part) => part.content.length)).toEqual([495, 495, 210]);
		expect(parts.map((part) => part.content).join('')).toBe('é'.repeat(1200));
		expect(parts.every((part) => Array.from(part.text).length <= 500)).toBe(true);
	});

	it('keeps a link with a query string whole when it spaces a LinkedIn post', () => {
		const link = 'https://example.com/post?id=42&ref=li';
		const format = (value: string, sentencesPerParagraph: number) =>
			formatLinkedInText(value, { sentencesPerParagraph, normalizeBullets: true });
		expect(format(`Read it at ${link} today.`, 1)).toBe(`Read it at ${link} today.`);
		expect(format(`Did you see ${link}? It is short. Reply here!`, 1)).toBe(
			`Did you see ${link}?\n\nIt is short.\n\nReply here!`
		);
		expect(format('今日は晴れ。明日は雨。', 1)).toBe('今日は晴れ。\n\n明日は雨。');
	});

	it('keeps a link with a query string whole when it splits a thread', () => {
		const link = 'https://example.com/post?id=42&ref=li';
		const text = `${'Some words come first. '.repeat(11)}Read it at ${link} today. ${'More words follow. '.repeat(12)}`;
		const parts = splitSmartThread(text, 'bluesky', 300, false);
		expect(parts.length).toBeGreaterThan(1);
		expect(parts.filter((part) => part.content.includes(link))).toHaveLength(1);
		expect(parts.map((part) => part.content).join(' ')).toBe(text.trim());
	});

	it('counts a link as one word', () => {
		expect(wordCount('https://example.com/a?b=1')).toBe(1);
		expect(wordCount('Read (https://example.com/a?b=1), then openpo.st/tools/a-b now.')).toBe(5);
		expect(wordCount("It's 3.5 and/or more")).toBe(5);
	});

	it('reads a handle from a pasted profile link', () => {
		expect(parseSocialHandle('https://bsky.app/profile/alice.bsky.social')).toMatchObject({
			type: 'bluesky',
			normalized: 'alice.bsky.social'
		});
		expect(parseSocialHandle('https://mastodon.social/@alice?x=1')).toMatchObject({
			type: 'mastodon',
			normalized: '@alice@mastodon.social'
		});
		expect(parseSocialHandle('https://mastodon.social/@bob@example.org')).toMatchObject({
			normalized: '@bob@example.org'
		});
		expect(parseSocialHandle('https://example.com/about').valid).toBe(false);
	});

	it('calls an account missing only when its server says so', () => {
		const mastodon = parseSocialHandle('@nobody@mastodon.social');
		const bluesky = parseSocialHandle('nobody.bsky.social');
		const status = (handle: typeof mastodon, code: number) =>
			describeLookupFailure(handle, { reason: 'status', status: code }).status;
		expect(status(mastodon, 404)).toBe('missing');
		expect(status(mastodon, 410)).toBe('missing');
		expect(status(mastodon, 401)).toBe('unconfirmed');
		expect(status(mastodon, 503)).toBe('unconfirmed');
		expect(status(bluesky, 400)).toBe('missing');
		expect(status(bluesky, 429)).toBe('unconfirmed');
		const unreachable = describeLookupFailure(mastodon, { reason: 'unreachable' });
		expect(unreachable.status).toBe('unconfirmed');
		expect(unreachable.message).toContain('may still exist');
	});

	it('advertises the number of platforms the counter renders', () => {
		const entry = marketingRouteManifest.find(
			(route) => route.path === '/tools/multi-platform-character-counter'
		);
		expect(entry).toBeDefined();
		const match = /\b(\d+) social networks\b/u.exec(entry!.description);
		expect(match?.[1]).toBe(String(COUNTER_PLATFORMS.length));
		expect(COUNTER_PLATFORMS.map((platform) => platform.key)).toEqual(
			counterPlatforms.map((platform) => platform.key)
		);
		for (const platform of COUNTER_PLATFORMS) {
			expect(Number.isFinite(platform.limit)).toBe(true);
			expect(platform.name.length).toBeGreaterThan(0);
			expect(platform.note.length).toBeGreaterThan(0);
		}
	});

	it('marks preview-only catalogue entries with a no-publishing guide section', () => {
		const marked = previewTools.filter((tool) => tool.previewOnly);
		expect(marked.map((tool) => tool.slug)).toContain('reddit-post-preview');
		for (const tool of previewTools) {
			const article = toolArticles[tool.slug];
			expect(article).toBeDefined();
			const guideText: string[] = article.sections.flatMap(
				(section: { title: string; paragraphs: readonly string[] }) => [
					section.title,
					...section.paragraphs
				]
			);
			const platformName = tool.name.replace(' post preview', '');
			if (tool.previewOnly) {
				expect(
					guideText.some(
						(text: string) =>
							text.includes(`does not publish to ${platformName}`) && text.includes('native layout')
					)
				).toBe(true);
			} else {
				expect(guideText.some((text: string) => text.includes('does not publish to'))).toBe(false);
			}
		}
	});
});

describe('thread splitter', () => {
	// The same cases on every run. OPENPOST_PBT_SEED=<n> explores others.
	const settings = {
		seed: Number(process.env.OPENPOST_PBT_SEED) || 0x5eed1234,
		numRuns: 100
	};
	const word = fc.oneof(
		fc.stringMatching(/^[a-z]{1,9}[.,!?]?$/),
		fc.integer({ min: 1, max: 90 }).map((length) => 'a'.repeat(length)),
		fc.constantFrom('日本語', 'مرحبا', 'שלום', 'e\u0301te\u0301', 'Node.js', 'openpo.st', '1/2'),
		fc.constantFrom('🚀', '👩‍👩‍👧‍👦', '🇵🇹', '❤️', 'क्षक्ष', '\u200d'),
		fc.constantFrom('https://a.co', '@alice@mas.to', `https://example.com/${'b'.repeat(30)}?q=1`),
		fc
			.tuple(
				fc.stringMatching(/^[a-z]{1,40}$/),
				fc.constantFrom('https://a.co', '@bob@example.social')
			)
			.map((glued) => glued.join('('))
	);
	const text = fc
		.array(fc.tuple(word, fc.constantFrom(' ', '  ', '\n', '\n\n', '\r\n', '\t')), {
			minLength: 1,
			maxLength: 14
		})
		.map((pairs) => pairs.flat().join(''));
	const platform = fc.constantFrom(...THREAD_PLATFORMS.map((item) => item.key));
	const suffix = (index: number, total: number, numbering: boolean) =>
		numbering ? `\n\n${index}/${total}` : '';
	const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
	const words = (value: string) => value.normalize('NFC').split(/\s+/u).filter(Boolean);

	it('fits, numbers and keeps every word for any text, platform and limit', async () => {
		await fc.assert(
			fc.property(
				text,
				platform,
				fc.integer({ min: 6, max: 90 }),
				fc.boolean(),
				(value, key, limit, numbering) => {
					const parts = splitSmartThread(value, key, limit, numbering);
					const room =
						limit - platformTextCount(suffix(parts.length, parts.length, numbering), key);
					const heaviest = Math.max(
						...Array.from(characters.segment(value.normalize('NFC')), ({ segment }) =>
							platformTextCount(segment, key)
						)
					);

					parts.forEach((part, index) => {
						expect(part.text).toBe(part.content + suffix(index + 1, parts.length, numbering));
						expect(part.count).toBe(platformTextCount(part.text, key));
						expect(part.content.trim()).not.toBe('');
						// A limit too small for one character and its number cannot be met.
						if (heaviest <= room) expect(part.count).toBeLessThanOrEqual(limit);
					});

					const written = parts.flatMap((part) => words(part.content));
					expect(written.join('')).toBe(words(value).join(''));
					for (const kept of words(value)) {
						if (platformTextCount(kept, key) <= room) expect(written).toContain(kept);
					}
				}
			),
			settings
		);
	});

	it('counts the part number inside a limit as small as 20', () => {
		const parts = splitSmartThread('a'.repeat(60), 'x', 20, true);
		expect(Math.max(...parts.map((part) => part.count))).toBeLessThanOrEqual(20);
	});

	it.each(['x', 'mastodon'] as const)('moves a link inside a long %s word whole', (key) => {
		const link = `https://example.com/${'b'.repeat(40)}`;
		const parts = splitSmartThread(`${'a'.repeat(490)}(${link}`, key, 500, false);
		expect(parts.at(-1)!.content).toBe(link);
		expect(parts.every((part) => part.count <= 500)).toBe(true);
	});

	// Node allows fewer function arguments than Bun, about 120,000.
	it('splits a word of 150,000 characters before a link', () => {
		const parts = splitSmartThread(`${'a'.repeat(150_000)}(https://a.co`, 'bluesky', 300, false);
		expect(parts).toHaveLength(501);
		expect(parts.at(-1)!.content).toBe('(https://a.co');
	});

	it('keeps the space after a word too long for one part', () => {
		const parts = splitSmartThread(`${'a'.repeat(30)} next`, 'bluesky', 25, false);
		expect(parts.map((part) => part.content)).toEqual(['a'.repeat(25), 'aaaaa next']);
	});
});
