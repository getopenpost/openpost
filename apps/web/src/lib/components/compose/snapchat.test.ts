import { expect, it } from 'vitest';
import { buildPublicationPayload } from './modes';

it('clears shared text only for the Story and keeps explicit empty overrides', () => {
	const { renditions } = buildPublicationPayload({
		mode: 'post',
		workspaceId: 'workspace',
		accounts: [
			{ id: 'public-profile', platform: 'snapchat' },
			{ id: 'feed', platform: 'x' }
		],
		fields: { postText: 'Opening night' },
		media: [],
		segments: [
			{
				id: 'intro',
				content: 'Opening night',
				media: [{ id: 'portrait', mimeType: 'image/jpeg' }]
			}
		],
		segmentOverridesByAccount: {
			'public-profile': { intro: { body: '', title: '', description: '', url: '' } }
		}
	});

	expect(renditions[0].segments[0]).toMatchObject({
		body: '',
		body_override: '',
		title_override: '',
		description_override: '',
		url_override: ''
	});
	expect(renditions[1].segments[0].body).toBe('Opening night');
	expect(renditions[1].segments[0]).not.toHaveProperty('body_override');
});

it.each([false, true])('saves an image-only Snapchat Story (resolved = %s)', (resolved) => {
	const { renditions } = buildPublicationPayload({
		mode: 'post',
		workspaceId: 'workspace',
		accounts: [{ id: 'public-profile', platform: 'snapchat' }],
		fields: { postText: '' },
		media: [{ id: 'portrait', mimeType: 'image/jpeg' }],
		resolvedByAccount: resolved
			? { 'public-profile': { profile: 'story', outputProfile: 'snapchat.story' } }
			: undefined
	});

	const media = [{ media_id: 'portrait', role: 'attachment' }];
	const story = { body: '', title: '', description: '', media };
	expect(renditions).toMatchObject([
		{ ...story, profile: 'story', output_profile: 'snapchat.story', segments: [story] }
	]);
});
