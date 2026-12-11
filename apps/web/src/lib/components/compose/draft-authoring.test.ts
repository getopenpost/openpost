import { describe, expect, it } from 'vitest';
import { buildPublicationPayload } from './modes';
import {
	encodeThreadDraft,
	decodeThreadDraft,
	getDraftPresentation,
	THREAD_DRAFT_PREFIX,
	type VariantPost
} from './draft-utils';
import { accountNeedsSegmentCopy } from './segment-overrides';

const tiktok = { id: 'tt-1', platform: 'tiktok', account_username: 'openpost' };

describe('publication composer payloads', () => {
	it('keeps first comments independent of selected source identities', () => {
		const mentions = {
			version: 1 as const,
			spans: [
				{
					start: 3,
					end: 9,
					text: '@guest',
					target: {
						provider: 'workspace' as const,
						kind: 'profile' as const,
						id: 'saved',
						profiles: [{ provider: 'x', text: '@guest_x' }]
					}
				}
			]
		};
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws',
			accounts: [{ id: 'x', platform: 'x' }],
			fields: { postText: 'Hi @guest' },
			media: [],
			segments: [
				{
					id: 'source',
					content: 'Hi @guest',
					media: [],
					mentions,
					settingsByAccount: { x: { first_comment: 'Thanks!' } }
				}
			]
		});
		expect(payload.renditions[0].segments?.[1]).toMatchObject({
			body: 'Thanks!',
			settings: { mentions: { version: 1, spans: [] } }
		});
	});
	it('preserves selected mentions and exact text in a single canonical post', () => {
		const body = ' 🚀 Hi @alice\n\n';
		const mentions = {
			version: 1 as const,
			spans: [
				{
					start: 9,
					end: 15,
					text: '@alice',
					target: {
						provider: 'bluesky' as const,
						kind: 'person' as const,
						id: 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
					}
				}
			]
		};
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws',
			accounts: [{ id: 'x', platform: 'x' }],
			fields: { postText: body },
			media: [],
			segments: [{ id: 'source', content: body, media: [], mentions }]
		});
		expect(payload.segments[0]).toMatchObject({ body, settings: { mentions } });
		expect(payload.renditions[0].segments?.[0]).toMatchObject({ body });
		expect(payload.renditions[0].segments?.[0].body_override).toBeUndefined();
	});
	it('keeps inline URLs in media posts without serializing native link settings', () => {
		const accounts = [
			{ id: 'facebook-1', platform: 'facebook', account_username: 'openpost' },
			{
				id: 'instagram-1',
				platform: 'instagram',
				account_username: 'openpost'
			},
			{ id: 'threads-1', platform: 'threads', account_username: 'openpost' },
			{ id: 'x-1', platform: 'x', account_username: 'openpost' },
			{ id: 'mastodon-1', platform: 'mastodon', account_username: 'openpost' },
			{ id: 'linkedin-1', platform: 'linkedin', account_username: 'OpenPost' }
		];
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts,
			fields: { postText: 'Release notes https://example.com' },
			media: [{ id: 'image-1', mimeType: 'image/jpeg' }],
			resolvedByAccount: Object.fromEntries(
				accounts.map((account) => [
					account.id,
					{ profile: 'image_post', outputProfile: `${account.platform}.image` }
				])
			),
			settingsByAccount: Object.fromEntries(
				accounts.map((account) => [
					account.id,
					{ url: 'https://example.com', reply_settings: 'everyone' }
				])
			)
		});

		expect(payload.renditions).toHaveLength(6);
		for (const rendition of payload.renditions) {
			expect(rendition.body).toContain('https://example.com');
			expect(rendition.settings).toEqual({ reply_settings: 'everyone' });
		}
	});

	it('clears stale native link settings after an inline URL is removed', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts: [{ id: 'x-1', platform: 'x', account_username: 'openpost' }],
			fields: { postText: 'Release notes without the old link' },
			media: [{ id: 'image-1', mimeType: 'image/jpeg' }],
			resolvedByAccount: {
				'x-1': { profile: 'image_post', outputProfile: 'x.image' }
			},
			settingsByAccount: { 'x-1': { url: 'https://example.com' } }
		});

		expect(payload.renditions[0].settings).toEqual({});
	});

	it('drops a shared link the destination format does not accept (#569)', () => {
		const accounts = [
			{ id: 'discord-1', platform: 'discord' },
			{ id: 'tiktok-1', platform: 'tiktok' },
			{ id: 'lemmy-1', platform: 'lemmy' }
		];
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts,
			fields: { postText: 'text with an url https://site.com', linkUrl: 'https://site.com' },
			media: [],
			resolvedByAccount: {
				'discord-1': {
					profile: 'image_post',
					outputProfile: 'discord.post',
					settingKeys: ['channel_id', 'embed', 'mention_policy'],
					providerSettingKeys: ['channel_id', 'embed', 'mention_policy']
				},
				'tiktok-1': {
					profile: 'carousel',
					outputProfile: 'tiktok.photo',
					settingKeys: ['privacy_level'],
					providerSettingKeys: ['privacy_level']
				},
				'lemmy-1': {
					profile: 'link_share',
					outputProfile: 'lemmy.post',
					settingKeys: ['community', 'url'],
					providerSettingKeys: ['community', 'url']
				}
			},
			settingsByAccount: {
				'discord-1': { channel_id: 'c', url: 'https://site.com' },
				'tiktok-1': { privacy_level: 'SELF_ONLY' },
				'lemmy-1': { community: '!openpost@lemmy.world' }
			}
		});

		const settings = Object.fromEntries(
			payload.renditions.map((rendition) => [rendition.social_account_id, rendition.settings])
		);
		expect(settings['discord-1']).toEqual({ channel_id: 'c' });
		expect(settings['tiktok-1']).toEqual({ privacy_level: 'SELF_ONLY' });
		expect(settings['lemmy-1']).toEqual({
			community: '!openpost@lemmy.world',
			url: 'https://site.com'
		});
	});

	it('does not inject native link or thumbnail settings into Zernio drafts before resolution', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws',
			accounts: [
				{ id: 'native', platform: 'youtube' },
				{ id: 'external', platform: 'youtube', publishing_backend: 'zernio' }
			],
			fields: { postText: 'Watch', linkUrl: 'https://example.com' },
			media: [{ id: 'video', mimeType: 'video/mp4' }],
			thumbnailMediaId: 'cover',
			settingsByAccount: { external: { privacy: 'private', notify_subscribers: false } }
		});
		expect(payload.renditions[0].settings).toEqual({
			url: 'https://example.com',
			thumbnail_media_id: 'cover'
		});
		expect(payload.renditions[1].settings).toEqual({
			privacy: 'private',
			notify_subscribers: false
		});
	});

	it('drops provider settings left over from a previous format', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts: [{ id: 'ig-1', platform: 'instagram' }],
			fields: { postText: 'Story time' },
			media: [{ id: 'image-1', mimeType: 'image/jpeg' }],
			resolvedByAccount: {
				'ig-1': {
					profile: 'story',
					outputProfile: 'instagram.story',
					settingKeys: ['share_to_feed'],
					providerSettingKeys: ['share_to_feed', 'collaborators', 'location_id']
				}
			},
			settingsByAccount: {
				'ig-1': { share_to_feed: true, location_id: '123', caption_mentions: 'kept' }
			}
		});

		expect(payload.renditions[0].settings).toEqual({
			share_to_feed: true,
			caption_mentions: 'kept'
		});
	});

	it('keeps settings while the destination format is still resolving', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts: [{ id: 'ig-1', platform: 'instagram' }],
			fields: { postText: 'Feed post' },
			media: [{ id: 'image-1', mimeType: 'image/jpeg' }],
			requestedOutputProfiles: { 'ig-1': 'instagram.feed' },
			resolvedByAccount: {
				'ig-1': {
					profile: 'story',
					outputProfile: 'instagram.story',
					settingKeys: [],
					providerSettingKeys: ['location_id']
				}
			},
			settingsByAccount: { 'ig-1': { location_id: '123' } }
		});

		expect(payload.renditions[0].settings).toEqual({ location_id: '123' });
	});

	it('preserves adopted legacy URLs independently of the shared post URL', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'workspace-1',
			accounts: [{ id: 'li-1', platform: 'linkedin' }],
			fields: { postText: 'Shared text' },
			media: [],
			segments: [
				{
					id: 'source',
					content: 'Shared text',
					media: [],
					link: { destinations: { 'li-1': { mode: 'legacy' } } },
					settingsByAccount: { 'li-1': { url: 'https://legacy.example/card' } }
				}
			]
		});
		expect(payload.renditions[0].segments?.[0].settings).toEqual({
			url: 'https://legacy.example/card'
		});
	});

	it('preserves ordered thread segments and segment-scoped settings', () => {
		const payload = buildPublicationPayload({
			mode: 'thread',
			workspaceId: 'ws-1',
			accounts: [tiktok],
			fields: {},
			media: [],
			segments: [
				{
					id: 'segment-1',
					content: 'First',
					media: [],
					settingsByAccount: { 'tt-1': { reply_control: 'everyone' } }
				},
				{ id: 'segment-2', content: 'Second', media: [] }
			],
			resolvedByAccount: {
				'tt-1': { profile: 'thread', outputProfile: 'tiktok.thread' }
			}
		});

		expect(payload.segments.map((segment) => segment.body)).toEqual(['First', 'Second']);
		expect(payload.renditions[0].segments).toEqual([
			expect.objectContaining({
				publication_segment_id: 'segment-1',
				body: 'First',
				settings: { reply_control: 'everyone' }
			}),
			expect.objectContaining({
				publication_segment_id: 'segment-2',
				body: 'Second',
				settings: {}
			})
		]);
	});

	it.each(['A destination-specific description', ''])(
		'stores first comments and destination media options with alt text %j',
		(altText) => {
			const linkedin = {
				id: 'li-1',
				platform: 'linkedin',
				account_username: 'OpenPost'
			};
			const payload = buildPublicationPayload({
				mode: 'post',
				workspaceId: 'ws-1',
				accounts: [linkedin],
				fields: { postText: 'Release notes' },
				media: [
					{
						id: 'image-1',
						mimeType: 'image/jpeg',
						altText: 'A product screen',
						settingsByAccount: {
							'li-1': {
								alt_text: altText,
								tagged_user_ids: 'person-1, person-2'
							}
						}
					}
				],
				segments: [
					{
						id: 'segment-1',
						content: 'Release notes',
						media: [
							{
								id: 'image-1',
								mimeType: 'image/jpeg',
								altText: 'A product screen',
								settingsByAccount: {
									'li-1': {
										alt_text: altText,
										tagged_user_ids: 'person-1, person-2'
									}
								}
							}
						],
						settingsByAccount: {
							'li-1': { first_comment: 'Read the full changelog.' }
						}
					}
				],
				resolvedByAccount: {
					'li-1': { profile: 'image_post', outputProfile: 'linkedin.image' }
				}
			});

			expect(payload.renditions[0].segments).toHaveLength(2);
			expect(payload.renditions[0].segments[0].media[0]).toMatchObject({
				media_id: 'image-1',
				settings: { tagged_user_ids: 'person-1, person-2' }
			});
			expect(payload.renditions[0].segments[0].media[0].alt_text).toBe(altText || undefined);
			expect(payload.renditions[0].segments[1]).toMatchObject({
				publication_segment_id: 'segment-1',
				body: 'Read the full changelog.',
				settings: {},
				media: []
			});
		}
	);

	it('joins a shared thread for a single-post destination', () => {
		const linkedin = {
			id: 'li-1',
			platform: 'linkedin',
			account_username: 'OpenPost'
		};
		const payload = buildPublicationPayload({
			mode: 'thread',
			workspaceId: 'ws-1',
			accounts: [linkedin],
			fields: {},
			media: [],
			segments: [
				{
					id: 'segment-1',
					content: 'First',
					media: [],
					settingsByAccount: { 'li-1': { first_comment: 'Thanks!' } }
				},
				{
					id: 'segment-2',
					content: 'Hi @guest',
					media: [],
					mentions: {
						version: 1,
						spans: [
							{
								start: 3,
								end: 9,
								text: '@guest',
								target: {
									provider: 'workspace',
									kind: 'profile',
									id: 'saved',
									profiles: [{ provider: 'linkedin', text: 'Guest' }]
								}
							}
						]
					}
				}
			],
			resolvedByAccount: {
				'li-1': {
					profile: 'short_text',
					outputProfile: 'linkedin.post',
					segmentStrategy: 'join'
				}
			}
		});

		expect(payload.segments).toHaveLength(2);
		expect(payload.renditions[0].segments).toHaveLength(2);
		expect(payload.renditions[0].segments[0].body).toBe('First\n\nHi @guest');
		expect(payload.renditions[0].segments[0].source_overrides).toEqual([
			{ publication_segment_id: 'segment-1', media_inherited: true },
			{ publication_segment_id: 'segment-2', media_inherited: true }
		]);
		expect(payload.renditions[0].segments[1].settings).toEqual({
			mentions: { version: 1, spans: [] }
		});
	});
});

describe('draft-utils', () => {
	describe('encodeThreadDraft', () => {
		it('encodes posts to thread draft format', () => {
			const posts = [
				{ key: 'a', content: 'Hello', mediaIds: ['m1'] },
				{ key: 'b', content: 'World', mediaIds: [] }
			];
			const encoded = encodeThreadDraft(posts);
			expect(encoded.startsWith(THREAD_DRAFT_PREFIX)).toBe(true);
			const decoded = decodeThreadDraft(encoded);
			expect(decoded).toEqual({
				posts: [
					{ key: 'a', content: 'Hello', mediaIds: ['m1'] },
					{ key: 'b', content: 'World', mediaIds: [] }
				],
				variants: {}
			});
		});

		it('preserves per-account thread variants', () => {
			const posts = [
				{ key: 'a', content: 'Hello', mediaIds: ['m1'] },
				{ key: 'b', content: 'World', mediaIds: [] }
			];
			const encoded = encodeThreadDraft(posts, {
				acc1: {
					a: { content: 'Olá', mediaIds: [] },
					b: { content: 'Mundo', mediaIds: [] }
				}
			});
			expect(decodeThreadDraft(encoded)).toEqual({
				posts: [
					{ key: 'a', content: 'Hello', mediaIds: ['m1'] },
					{ key: 'b', content: 'World', mediaIds: [] }
				],
				variants: {
					acc1: {
						a: { content: 'Olá', mediaIds: [] },
						b: { content: 'Mundo', mediaIds: [] }
					}
				}
			});
		});
	});

	describe('decodeThreadDraft', () => {
		it('supports legacy array-based variant drafts', () => {
			const decoded = decodeThreadDraft(
				THREAD_DRAFT_PREFIX +
					JSON.stringify({
						p: [
							{ c: 'Hello', m: [] },
							{ c: 'World', m: [] }
						],
						v: {
							acc1: ['Olá', 'Mundo']
						}
					})
			);
			expect(decoded).toEqual({
				posts: [
					{ key: expect.any(String), content: 'Hello', mediaIds: [] },
					{ key: expect.any(String), content: 'World', mediaIds: [] }
				],
				variants: {
					acc1: {
						'0': { content: 'Olá', mediaIds: [] },
						'1': { content: 'Mundo', mediaIds: [] }
					}
				}
			});
		});
	});

	describe('getDraftPresentation', () => {
		it('uses the dedicated thread draft for its title, count, and media state', () => {
			const threadDraft = encodeThreadDraft([
				{ key: 'a', content: 'Launch notes', mediaIds: [] },
				{ key: 'b', content: 'The follow-up', mediaIds: ['media-1'] }
			]);

			expect(
				getDraftPresentation({
					content: 'Launch notes',
					thread_draft: threadDraft,
					media_ids: []
				})
			).toEqual({
				title: 'Launch notes',
				postCount: 2,
				isThread: true,
				hasMedia: true
			});
		});
	});
});

describe('editable destination segments', () => {
	const noVariants = new Map<string, Record<string, VariantPost>>();

	describe('accountNeedsSegmentCopy', () => {
		it('reuses the shared segments for an unchanged destination', () => {
			expect(accountNeedsSegmentCopy('account-a', noVariants, {}, false, {})).toBe(false);
		});

		it('sends a copy for an AI attachment requirement', () => {
			expect(accountNeedsSegmentCopy('account-a', noVariants, { 'account-a': {} }, false, {})).toBe(
				true
			);
		});

		it('sends a copy for every destination when the post carries a poll', () => {
			expect(accountNeedsSegmentCopy('account-a', noVariants, {}, true, {})).toBe(true);
		});

		it('sends a copy when the destination customizes media settings', () => {
			expect(
				accountNeedsSegmentCopy('account-a', noVariants, {}, false, {
					'media-1': { 'account-a': { alt_text: 'A description' } }
				})
			).toBe(true);
		});
	});
});

describe('TikTok fallback output profile', () => {
	it('does not treat zero media items as a TikTok photo carousel', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts: [tiktok],
			fields: { postText: 'Draft without media yet' },
			media: []
		});

		expect(payload.renditions[0].output_profile).toBe('tiktok.post');
	});

	it('selects tiktok.photo when image media is attached', () => {
		const payload = buildPublicationPayload({
			mode: 'post',
			workspaceId: 'ws-1',
			accounts: [tiktok],
			fields: { postText: 'Photo carousel' },
			media: [{ id: 'img-1', mimeType: 'image/jpeg' }]
		});

		expect(payload.renditions[0].output_profile).toBe('tiktok.photo');
	});
});
