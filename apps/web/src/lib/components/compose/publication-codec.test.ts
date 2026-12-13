import { describe, expect, it } from 'vitest';
import {
	buildComposerPublicationPayload,
	hydrateCanonicalPublication,
	nativeDescriptionKeyForProvider,
	type HydrateCanonicalPublicationInput
} from './publication-codec';

describe('nativeDescriptionKeyForProvider', () => {
	it('scopes Facebook video_description strictly to video and reel formats', () => {
		expect(nativeDescriptionKeyForProvider('facebook', 'video')).toBe('video_description');
		expect(nativeDescriptionKeyForProvider('facebook', 'reel')).toBe('video_description');
		expect(nativeDescriptionKeyForProvider('facebook', 'post')).toBeUndefined();
		expect(nativeDescriptionKeyForProvider('facebook', 'photo')).toBeUndefined();
		expect(nativeDescriptionKeyForProvider('facebook', 'story')).toBeUndefined();
	});
});

describe('publication-codec hydration and serialization', () => {
	it('hydrates source overrides, first comments, caption mentions, and text card defaults', () => {
		const publication: HydrateCanonicalPublicationInput['publication'] = {
			id: 'pub-1',
			revision: 4,
			review_state: 'approved',
			repost_override: { mode: 'inherit' },
			social_set_id: 'set-1',
			source_url: 'https://openpost.dev',
			metadata: {},
			segments: [
				{
					id: 'seg-1',
					position: 0,
					body: 'First part',
					title: '',
					description: '',
					media: [],
					settings: {}
				},
				{
					id: 'seg-2',
					position: 1,
					body: 'Second part',
					title: '',
					description: '',
					media: [],
					settings: {}
				}
			],
			renditions: [
				{
					id: 'ren-1',
					publication_id: 'pub-1',
					social_account_id: 'ig-1',
					platform: 'instagram',
					target_key: 'instagram:ig-1',
					profile: 'image_post',
					output_profile: 'instagram.feed',
					format_locked: true,
					status: 'draft',
					error_retryable: false,
					body: 'Joined output',
					title: '',
					description: '',
					settings: {},
					media: [],
					segments: [
						{
							id: 'rseg-1',
							publication_segment_id: 'seg-1',
							position: 0,
							status: 'draft',
							error_retryable: false,
							body: 'Joined output',
							title: '',
							description: '',
							media_inherited: true,
							settings: {
								caption_mentions: {
									field: 'description',
									body: 'Hello @alice',
									mentions: { version: 1, spans: [] }
								}
							},
							source_overrides: [
								{
									publication_segment_id: 'seg-1',
									body_override: 'Custom first',
									media_inherited: true,
									media: []
								},
								{
									publication_segment_id: 'seg-2',
									media_inherited: false,
									media: [{ media_id: 'm-2', role: 'attachment' }]
								}
							],
							media: []
						},
						{
							id: 'rseg-2',
							publication_segment_id: 'seg-1',
							position: 1,
							status: 'draft',
							error_retryable: false,
							body: 'Follow-up first comment',
							title: '',
							description: '',
							media_inherited: false,
							settings: {},
							media: []
						}
					]
				}
			]
		};

		const hydrated = hydrateCanonicalPublication({
			publication,
			posts: [
				{ key: 'p1', content: 'First part', mediaIds: ['m-1'] },
				{ key: 'p2', content: 'Second part', mediaIds: [] }
			],
			existingVariants: new Map(),
			mediaAltTexts: new Map()
		});

		expect(hydrated.publicationId).toBe('pub-1');
		expect(hydrated.revision).toBe(4);
		expect(hydrated.requestedOutputProfiles).toEqual({ 'ig-1': 'instagram.feed' });
		expect(hydrated.settingsByAccount['ig-1']).toEqual({ text_card: 'off' });
		expect(hydrated.segmentSettingsByPost.p1['ig-1']?.first_comment).toBe(
			'Follow-up first comment'
		);
		expect(hydrated.captionMentionsByAccount['ig-1']).toEqual({
			field: 'description',
			body: 'Hello @alice',
			mentions: { version: 1, spans: [] }
		});
		expect(hydrated.variants.get('ig-1')).toEqual({
			p1: {
				content: 'Custom first',
				mediaIds: ['m-1'],
				mentions: undefined,
				contentInherited: false,
				mediaInherited: true
			},
			p2: {
				content: 'Second part',
				mediaIds: ['m-2'],
				mentions: undefined,
				contentInherited: true,
				mediaInherited: false
			}
		});
	});

	it('serializes joined source overrides and YouTube description from authored body', () => {
		const ytAccount = {
			id: 'yt-1',
			platform: 'youtube',
			account_username: 'openpost'
		};

		const trackedLink = {
			account_id: 'yt-1',
			link_id: 'link-1',
			url: 'https://studio.example/a',
			short_url: 'https://go.example/x1',
			start: 9,
			end: 33
		};
		const payload = buildComposerPublicationPayload({
			targetPublicationID: 'pub-2',
			mode: 'thread',
			workspaceId: 'ws-1',
			selectedAccounts: [ytAccount],
			posts: [
				{ key: 'p1', content: 'Part one', mediaIds: ['vid-1'] },
				{
					key: 'p2',
					content: 'Part two https://studio.example/a',
					mediaIds: [],
					trackedLinks: [trackedLink, { ...trackedLink, account_id: 'not-selected' }]
				}
			],
			linkUrl: '',
			socialSetId: '',
			requestedOutputProfiles: {},
			formatLockedByAccount: {},
			scheduleOverridesByAccount: {},
			settingsByAccount: { 'yt-1': {} },
			segmentSettingsByPost: {},
			mediaSettingsByAccount: {},
			captionMentionsByAccount: {},
			variants: new Map([
				[
					'yt-1',
					{
						p1: {
							content: 'Custom part one',
							mediaIds: ['vid-1'],
							contentInherited: false,
							mediaInherited: true
						},
						p2: {
							content: 'Part two',
							mediaIds: [],
							contentInherited: true,
							mediaInherited: true
						}
					}
				]
			]),
			capabilities: [],
			resolvedCapabilities: {
				'yt-1': {
					provider: 'youtube',
					profile: 'long_video',
					output_profile: 'youtube.video',
					segment_strategy: 'join',
					capability_revision: 'rev-1',
					compatible: true,
					settings: []
				}
			},
			mediaMimeTypes: new Map([['vid-1', 'video/mp4']]),
			mediaAltTexts: new Map(),
			aiAppliedStrategies: [],
			aiAttachmentRequirements: {},
			settingsForAccount: () => ({}),
			getVariantContent: (accountId, postKey) =>
				accountId === 'yt-1' && postKey === 'p1' ? 'Custom part one' : null,
			getVariantMediaIds: () => null,
			nativeDescriptionKey: () => 'description',
			joinedDescriptionKey: () => 'description',
			authoredJoinedBody: () => 'Custom part one\n\nPart two'
		});

		expect(payload.segments[0].settings?.tracked_links).toBeUndefined();
		expect(payload.segments[1]).toMatchObject({
			body: 'Part two https://studio.example/a',
			settings: { tracked_links: [trackedLink] }
		});
		expect(payload.renditions[0].description).toBe('Custom part one\n\nPart two');
		expect(payload.renditions[0].segments[0].source_overrides).toEqual([
			{
				publication_segment_id: 'legacy-segment:pub-2:0',
				body_override: 'Custom part one',
				mentions: undefined,
				media_inherited: true,
				media: [{ media_id: 'vid-1', role: 'attachment' }]
			},
			{
				publication_segment_id: 'legacy-segment:pub-2:1',
				media_inherited: true,
				media: []
			}
		]);
	});
});
