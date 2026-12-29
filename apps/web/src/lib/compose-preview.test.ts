import { describe, expect, it } from 'vitest';
import type { SocialAccount } from '#lib/api/client.ts';
import {
	buildComposerPreview,
	previewCardURLs,
	utf8MentionsToPreviewRanges,
	withLinkMetadata
} from './compose-preview';

const account = {
	id: 'account-1',
	platform: 'mastodon:https://social.example',
	account_username: '@openpost',
	account_avatar_url: 'https://example.com/avatar.png',
	account_id: 'provider-account-1',
	grant_destination_count: 1,
	instance_url: 'https://social.example',
	is_active: true,
	messages_enabled: false,
	messaging_supported: false,
	shared_grant: false,
	slug: 'openpost',
	thread_replies_supported: true
} satisfies SocialAccount;

describe('composer preview mapping', () => {
	it('keeps an explicit feed format when the post contains video', () => {
		const model = buildComposerPreview({
			account: { ...account, platform: 'facebook' },
			mode: 'post',
			outputProfile: 'facebook.post',
			segments: [
				{
					id: 'one',
					text: 'Feed video',
					media: [{ id: 'clip', mimeType: 'video/mp4' }]
				}
			]
		});
		expect(model.format).toBe('post');
	});

	it('preserves a cleared first-segment attachment override', () => {
		const model = buildComposerPreview({
			account,
			mode: 'post',
			segments: [{ id: 'one', text: 'Text only', media: [] }],
			media: [{ id: 'shared-image', mimeType: 'image/jpeg' }]
		});
		expect(model.media).toEqual([]);
	});

	it('joins destination segments when the publishing contract joins them', () => {
		const model = buildComposerPreview({
			account: { ...account, platform: 'linkedin' },
			mode: 'thread',
			outputProfile: 'linkedin.post',
			segmentStrategy: 'join',
			segments: [
				{ id: 'one', text: 'First paragraph' },
				{ id: 'two', text: 'Second paragraph' }
			]
		});
		expect(model.segments.map((segment) => segment.text)).toEqual([
			'First paragraph\n\nSecond paragraph'
		]);
	});

	it('shows every post of a preserved thread, not only the first', () => {
		const model = buildComposerPreview({
			account: { ...account, platform: 'x' },
			mode: 'thread',
			outputProfile: 'x',
			segmentStrategy: 'preserve',
			segments: [
				{ id: 'one', text: 'First post' },
				{ id: 'two', text: 'Second post' },
				{ id: 'three', text: 'Third post' }
			]
		});
		expect(model.format).toBe('thread');
		expect(model.segments.map((segment) => segment.text)).toEqual([
			'First post',
			'Second post',
			'Third post'
		]);
	});

	it('preserves commas in poll answers on each thread segment', () => {
		const model = buildComposerPreview({
			account,
			mode: 'thread',
			segments: [
				{
					id: 'one',
					text: 'First',
					settings: { poll_options: 'Yes, sometimes\nNever' }
				},
				{
					id: 'two',
					text: 'Second',
					settings: { poll_options: 'Red, green\nBlue' }
				}
			]
		});
		expect(model.segments?.[0].poll?.options).toEqual(['Yes, sometimes', 'Never']);
		expect(model.segments?.[1].poll?.options).toEqual(['Red, green', 'Blue']);
	});
});

describe('account link previews', () => {
	it.each(['bluesky', 'linkedin', 'facebook', 'x'])(
		'uses the URL in %s account text before the shared fallback',
		(platform) => {
			const model = buildComposerPreview({
				account: { ...account, platform },
				mode: 'post',
				segments: [{ id: 'one', text: 'A separate update https://account.example/new' }],
				linkUrl: 'https://shared.example/old'
			});
			expect(model.card?.domain).toBe('account.example');
			expect(model.segments[0].card?.domain).toBe('account.example');
		}
	);
});

describe('selected media presentation', () => {
	it.each([
		['youtube', 'youtube.video', 'thumbnail_media_id'],
		['facebook', 'facebook.reel', 'thumbnail_media_id'],
		['facebook', 'facebook.video', 'thumbnail_media_id'],
		['instagram', 'instagram.reel', 'cover_media_id']
	])(
		'uses the authored %s account cover instead of the default video poster',
		(platform, outputProfile, key) => {
			const model = buildComposerPreview({
				account: { ...account, platform },
				mode: 'post',
				outputProfile,
				destinationSettings: { [key]: 'authored-cover' },
				segments: [
					{
						id: 'source',
						text: 'Caption',
						media: [
							{
								id: 'video',
								mimeType: 'video/mp4',
								poster: 'https://default.example/poster.jpg'
							}
						]
					}
				]
			});
			expect(model.media[0].poster).toContain('authored-cover');
		}
	);
	it('deduplicates joined media in source order while keeping the first authored item', () => {
		const model = buildComposerPreview({
			account: { ...account, platform: 'linkedin' },
			mode: 'thread',
			outputProfile: 'linkedin.multi_image',
			segmentStrategy: 'join',
			segments: [
				{
					id: 'first',
					text: 'First',
					media: [{ id: 'same', mimeType: 'image/jpeg', altText: 'First alt' }]
				},
				{
					id: 'second',
					text: 'Second',
					media: [
						{ id: 'same', mimeType: 'image/jpeg', altText: 'Second alt' },
						{ id: 'other', mimeType: 'image/jpeg' }
					]
				}
			]
		});
		expect(model.media.map((item) => [item.id, item.alt])).toEqual([
			['same', 'First alt'],
			['other', undefined]
		]);
	});
});

it('projects an account-specific cover frame and Mastodon focal point without changing media order', () => {
	const reel = buildComposerPreview({
		account: { ...account, platform: 'instagram' },
		mode: 'post',
		outputProfile: 'instagram.reel',
		destinationSettings: { thumbnail_timestamp_ms: 1250 },
		segments: [
			{
				id: 'one',
				text: 'Reel',
				media: [
					{
						id: 'clip',
						mimeType: 'video/mp4',
						poster: 'https://default.example/poster'
					}
				]
			}
		]
	});
	expect(reel.media[0]).toMatchObject({
		id: 'clip',
		previewFrameSeconds: 1.25
	});
	expect(reel.media[0].poster).toBeUndefined();
	const feed = buildComposerPreview({
		account,
		mode: 'post',
		segments: [
			{
				id: 'one',
				text: 'Photos',
				media: [
					{
						id: 'left',
						mimeType: 'image/jpeg',
						settings: { focal_point: '-1,1' }
					},
					{ id: 'center', mimeType: 'image/jpeg' }
				]
			}
		]
	});
	expect(feed.media.map((item) => item.id)).toEqual(['left', 'center']);
	expect(feed.media[0].focalPoint).toEqual({ x: -1, y: 1 });
	expect(feed.media[1].focalPoint).toBeUndefined();
});

describe('link card metadata', () => {
	const page = {
		title: 'OpenPost',
		description: 'The all-in-one content team',
		image_url: 'https://openpo.st/og.png',
		site_name: 'OpenPost'
	};
	function preview(platform: string, settings = {}) {
		return buildComposerPreview({
			account: { ...account, platform },
			mode: 'post',
			segments: [
				{
					id: 'one',
					text: 'Launch day https://openpo.st',
					url: 'https://openpo.st',
					settings
				}
			]
		});
	}

	it('fills the card from the linked page as the network scrapes it', () => {
		const model = preview('linkedin');
		expect(previewCardURLs(model)).toEqual(['https://openpo.st']);
		const card = withLinkMetadata(model, new Map([['https://openpo.st', page]])).card;
		expect(card).toMatchObject({
			title: 'OpenPost',
			description: 'The all-in-one content team',
			imageUrl: 'https://openpo.st/og.png',
			domain: 'openpo.st'
		});
	});

	it('keeps a title set on the variant', () => {
		const model = preview('linkedin', { article_title: 'Our launch' });
		expect(withLinkMetadata(model, new Map([['https://openpo.st', page]])).card?.title).toBe(
			'Our launch'
		);
	});

	it('fills Bluesky cards, which OpenPost completes from the page', () => {
		const model = preview('bluesky', { link_url: 'https://openpo.st' });
		expect(previewCardURLs(model)).toEqual(['https://openpo.st']);
		expect(withLinkMetadata(model, new Map([['https://openpo.st', page]])).card?.imageUrl).toBe(
			'https://openpo.st/og.png'
		);
	});
});

describe('preview mention ranges', () => {
	it('converts UTF-8 mention byte spans around emoji and preserves them when joining segments', () => {
		const body = '🚀 Hey @Release Crew';
		const startByte = new TextEncoder().encode('🚀 Hey ').length;
		const endByte = startByte + new TextEncoder().encode('@Release Crew').length;
		const model = buildComposerPreview({
			account: { ...account, platform: 'discord' },
			mode: 'thread',
			segmentStrategy: 'join',
			segments: [
				{ id: 'one', text: '  First part  ' },
				{
					id: 'two',
					text: body,
					mentions: utf8MentionsToPreviewRanges(body, [
						{
							start: startByte,
							end: endByte,
							text: '@Release Crew',
							target: { provider: 'discord', kind: 'role', id: '123' }
						}
					])
				}
			]
		});
		expect(model.segments).toHaveLength(1);
		const joined = model.segments[0];
		expect(joined.text).toBe('First part\n\n🚀 Hey @Release Crew');
		expect(joined.mentions).toEqual([
			{
				start: joined.text.indexOf('@Release Crew'),
				end: joined.text.indexOf('@Release Crew') + '@Release Crew'.length
			}
		]);
	});
});

it('keeps mention ranges on their selected label when appending a link trims the text', () => {
	const model = buildComposerPreview({
		account,
		mode: 'post',
		segments: [
			{
				id: 'one',
				text: '  🚀 @alice  ',
				mentions: [{ start: 5, end: 11 }],
				settings: { url: 'https://example.com' }
			}
		]
	});
	const [segment] = model.segments;
	expect(segment.text).toBe('🚀 @alice\nhttps://example.com');
	expect(segment.mentions).toEqual([{ start: 3, end: 9 }]);
});

it('counts embedded byte order marks as authored characters when mapping selected mentions', () => {
	const target = { provider: 'discord', kind: 'role', id: '123' } as const;
	expect(
		utf8MentionsToPreviewRanges('\uFEFF@Dev \uFEFF@Ops', [
			{ start: 3, end: 7, text: '@Dev', target },
			{ start: 11, end: 15, text: '@Ops', target }
		])
	).toEqual([
		{ start: 1, end: 5 },
		{ start: 7, end: 11 }
	]);
});

it('resolves first-segment media only once and reuses the result for the overall preview', () => {
	let calls = 0;
	const model = buildComposerPreview({
		account,
		mode: 'post',
		segments: [{ id: 'one', text: 'Hi', media: [{ id: 'image' }] }],
		mediaURL: () => 'blob:preview-' + ++calls
	});
	expect(model.media[0].src).toBe(model.segments[0].media?.[0].src);
	expect(calls).toBe(1);
});
