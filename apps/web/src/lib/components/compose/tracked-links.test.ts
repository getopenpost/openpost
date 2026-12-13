import { describe, expect, it } from 'vitest';
import type { TextMention } from '@openpost/platform-text/mentions';
import { composerURLs, firstComposerURL } from './composer-links';
import { decodeThreadDraft, encodeThreadDraft, getDraftSnapshot } from './draft-utils';
import {
	linkEligibility,
	linkRanges,
	projectTrackedLinks,
	readTrackedLinks,
	remapTrackedLinks,
	trackedLinksForSave,
	type ComposerTrackedLink
} from './tracked-links';

const URL_A = 'https://studio.example/a';
const SHORT = 'https://go.example/x1';

function link(start: number, changes: Partial<ComposerTrackedLink> = {}): ComposerTrackedLink {
	return {
		account_id: 'one',
		link_id: 'link-1',
		url: URL_A,
		short_url: SHORT,
		start,
		end: start + 24,
		...changes
	};
}

describe('URL occurrences', () => {
	it('finds each copy and leaves punctuation outside', () => {
		const text = `(${URL_A}), then ${URL_A}.`;
		expect(composerURLs(text)).toEqual([
			{ url: URL_A, start: 1, end: 25 },
			{ url: URL_A, start: 33, end: 57 }
		]);
		expect(firstComposerURL(text)).toBe(URL_A);
		expect(firstComposerURL('no links')).toBe('');
	});

	it('leaves Arabic and CJK sentence punctuation outside but keeps it inside a URL', () => {
		const urls = (text: string) => composerURLs(text).map(({ url }) => url);
		expect(
			urls('مرحبا https://مثال.com/ص؟ و https://b.com، https://c.com؛ https://d.com۔')
		).toEqual(['https://مثال.com/ص', 'https://b.com', 'https://c.com', 'https://d.com']);
		expect(
			urls(
				'見て https://a.com/x。 https://b.com/y、 https://c.com！ https://d.com？ https://e.com，'
			)
		).toEqual([
			'https://a.com/x',
			'https://b.com/y',
			'https://c.com',
			'https://d.com',
			'https://e.com'
		]);
		expect(urls('https://a.com/ص؟x=1، https://b.com/a。b')).toEqual([
			'https://a.com/ص؟x=1',
			'https://b.com/a。b'
		]);
	});

	it('counts UTF-8 bytes before the URL', () => {
		// The emoji is 4 bytes, each Arabic letter 2, and the spaces 1.
		expect(linkRanges(`🚀 سلام ${URL_A}`)).toEqual([{ url: URL_A, start: 14, end: 38 }]);
	});
});

describe('projection', () => {
	it('replaces only the assigned copy and moves later mentions', () => {
		const body = `🚀 ${URL_A} @ada ${URL_A}`;
		const mention: TextMention = {
			start: 30,
			end: 34,
			text: '@ada',
			target: { provider: 'bluesky', kind: 'person', id: 'did:plc:ada' }
		};
		const projected = projectTrackedLinks({ body, mentions: [mention] }, [link(5)], 'one');
		expect(projected.body).toBe(`🚀 ${SHORT} @ada ${URL_A}`);
		// The short URL is 21 bytes, 3 fewer than the original.
		expect(projected.mentions).toEqual([{ ...mention, start: 27, end: 31 }]);
	});

	it('leaves other accounts and stale ranges alone', () => {
		expect(projectTrackedLinks({ body: URL_A }, [link(0)], 'two').body).toBe(URL_A);
		expect(projectTrackedLinks({ body: `${URL_A}bc` }, [link(0)], 'one').body).toBe(`${URL_A}bc`);
	});
});

describe('edits', () => {
	const follow = () => true;
	it('follows text added before the URL', () => {
		expect(remapTrackedLinks(URL_A, `é ${URL_A}`, [link(0)], follow)).toEqual([link(3)]);
	});
	it('drops the assignment when the URL itself changes', () => {
		expect(remapTrackedLinks(URL_A, `${URL_A}/more`, [link(0)], follow)).toBeUndefined();
		expect(remapTrackedLinks(URL_A, '', [link(0)], follow)).toBeUndefined();
	});
	it('keeps the second copy when the first is removed', () => {
		const before = `First ${URL_A} then ${URL_A}`;
		const second = link(36, { link_id: 'link-2' });
		expect(remapTrackedLinks(before, `First then ${URL_A}`, [link(6), second], follow)).toEqual([
			{ ...second, start: 11, end: 35 }
		]);
	});
	it('does not move an account that has its own text', () => {
		const links = [link(0), link(0, { account_id: 'two' })];
		expect(remapTrackedLinks(URL_A, `Hi ${URL_A}`, links, (id) => id === 'one')).toEqual([
			link(3),
			link(0, { account_id: 'two' })
		]);
	});
});

describe('saving', () => {
	it('keeps assignments through a local draft and reads settings strictly', () => {
		const post = { key: 'p', content: URL_A, mediaIds: [], trackedLinks: [link(0)] };
		const encoded = encodeThreadDraft([post]);
		const decoded = decodeThreadDraft(encoded);
		expect(decoded?.posts[0].trackedLinks).toEqual([link(0)]);
		expect(getDraftSnapshot([post])).not.toBe(
			getDraftSnapshot([{ ...post, trackedLinks: undefined }])
		);
		expect(readTrackedLinks({ tracked_links: [{ account_id: 'one' }] })).toBeUndefined();
	});
	it('writes selected accounts whose own text still has the URL', () => {
		const links = [link(0), link(0, { account_id: 'two' }), link(0, { account_id: 'gone' })];
		expect(
			trackedLinksForSave(links, ['one', 'two'], (id) => (id === 'two' ? 'Rewritten' : URL_A))
		).toEqual([link(0)]);
	});
});

it('separates links that are suggested, allowed on request, managed and refused', () => {
	const hosts = ['go.example'];
	const cases = {
		[URL_A]: 'ready',
		'https://studio.example/?utm_source=x': 'ready',
		'https://bit.ly/abc': 'quiet',
		'https://files.example/a?X-Amz-Signature=abc': 'quiet',
		'https://discord.gg/abc': 'quiet',
		[SHORT]: 'managed',
		'https://user:pass@studio.example/': 'blocked',
		'http://localhost:3000/': 'blocked',
		'http://192.168.1.4/': 'blocked'
	};
	for (const [url, expected] of Object.entries(cases))
		expect([url, linkEligibility(url, hosts)]).toEqual([url, expected]);
});
