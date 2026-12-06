import { describe, expect, test } from 'vitest';
import { applyPublicationBuildResult } from './apply';
import type { PublicationBuildResult } from './client';
import type { PostItem, VariantPost } from '#lib/components/compose/draft-utils.ts';
import { composerBuildFingerprint } from './composer-state';

describe('applying Builder output', () => {
	function result(destinations: PublicationBuildResult['destinations']): PublicationBuildResult {
		return {
			canonical_text: 'Shared thesis',
			direction: {
				thesis: 'Shared thesis',
				outcome: 'conversation',
				audience: 'builders',
				angle: 'show the tradeoff',
				route: 'artifact_led',
				media: { treatment: 'none', role: 'none', brief: 'No media.' }
			},
			destinations
		};
	}

	test('keeps existing attachments and applies native account versions', () => {
		const applied = applyPublicationBuildResult(
			result([
				{
					account_id: 'linkedin-1',
					platform: 'linkedin',
					objective: 'authority',
					archetype: 'artifact_led',
					output_profile: 'linkedin.post',
					preview: 'LinkedIn copy',
					segments: [{ body: 'LinkedIn copy' }],
					media: { treatment: 'use_source', role: 'proof', brief: 'Use the screenshot.' }
				}
			]),
			{ key: 'source', content: 'Rough idea', mediaIds: ['media-1'] }
		);

		expect(applied.posts).toEqual([
			{ key: 'source', content: 'Shared thesis', mediaIds: ['media-1'] }
		]);
		expect(applied.variants['linkedin-1']['source']).toMatchObject({
			content: 'LinkedIn copy',
			mediaIds: ['media-1'],
			mediaInherited: true
		});
		expect(applied.requestedOutputProfiles).toEqual({ 'linkedin-1': 'linkedin.post' });
	});

	describe('thread-shaped native versions', () => {
		test('creates enough canonical review rows for the longest rendition', () => {
			const applied = applyPublicationBuildResult(
				result([
					{
						account_id: 'x-1',
						platform: 'x',
						objective: 'conversation',
						archetype: 'technical_opinion',
						output_profile: 'x.thread',
						preview: 'One',
						segments: [{ body: 'One' }, { body: 'Two' }],
						media: { treatment: 'none', role: 'none', brief: 'No media.' }
					},
					{
						account_id: 'linkedin-1',
						platform: 'linkedin',
						objective: 'authority',
						archetype: 'lesson',
						output_profile: 'linkedin.post',
						preview: 'One post',
						segments: [{ body: 'One post' }],
						media: { treatment: 'none', role: 'none', brief: 'No media.' }
					}
				]),
				{ key: 'source', content: 'Rough idea', mediaIds: [] }
			);

			expect(applied.posts.map((post) => post.content)).toEqual(['One', 'Two']);
			expect(Object.values(applied.variants['x-1']).map((post) => post.content)).toEqual([
				'One',
				'Two'
			]);
			expect(Object.values(applied.variants['linkedin-1']).map((post) => post.content)).toEqual([
				'One post',
				''
			]);
		});
	});
});

describe('detecting changes to the draft', () => {
	function fingerprint(
		posts: PostItem[],
		variants: ReadonlyMap<string, Record<string, VariantPost>> = new Map()
	) {
		return composerBuildFingerprint({
			posts,
			variants,
			linkUrl: 'https://openpost.app',
			accountIds: ['account-b', 'account-a'],
			requestedOutputProfiles: { 'account-b': 'x.thread', 'account-a': 'linkedin.post' },
			formatLockedByAccount: { 'account-b': true, 'account-a': true }
		});
	}

	describe('composer build fingerprint', () => {
		test('stays stable when persisted segments receive different keys', () => {
			const before = fingerprint(
				[{ key: 'temporary-key', content: 'A durable idea', mediaIds: ['media-1'] }],
				new Map([
					[
						'account-a',
						{
							'temporary-key': {
								content: 'A native version',
								mediaIds: ['media-1'],
								contentInherited: false,
								mediaInherited: true
							}
						}
					]
				])
			);
			const after = fingerprint(
				[{ key: 'server-segment-id', content: 'A durable idea', mediaIds: ['media-1'] }],
				new Map([
					[
						'account-a',
						{
							'server-segment-id': {
								content: 'A native version',
								mediaIds: ['media-1'],
								contentInherited: false,
								mediaInherited: true
							}
						}
					]
				])
			);

			expect(after).toBe(before);
		});

		test('changes when a destination edit or output format changes', () => {
			const posts = [{ key: 'source', content: 'A durable idea', mediaIds: [] }];
			const before = fingerprint(posts);
			const afterEdit = fingerprint(
				posts,
				new Map([
					[
						'account-a',
						{
							source: {
								content: 'A user edit',
								mediaIds: [],
								contentInherited: false,
								mediaInherited: true
							}
						}
					]
				])
			);
			const afterFormat = composerBuildFingerprint({
				posts,
				variants: new Map(),
				linkUrl: 'https://openpost.app',
				accountIds: ['account-a', 'account-b'],
				requestedOutputProfiles: { 'account-a': 'linkedin.post', 'account-b': 'x.post' },
				formatLockedByAccount: { 'account-a': true, 'account-b': true }
			});

			expect(afterEdit).not.toBe(before);
			expect(afterFormat).not.toBe(before);
		});
	});
});
