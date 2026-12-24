import { describe, expect, it } from 'vitest';
import type { components } from '#lib/api/types.js';
import { settingSummary } from './setting-summary.ts';

type SettingDefinition = components['schemas']['SettingDefinition'];

function setting(key: string, more: Partial<SettingDefinition> = {}): SettingDefinition {
	return {
		key,
		message_key: '',
		label: key,
		group: 'content',
		control: 'toggle',
		type: 'boolean',
		scope: 'destination',
		required: false,
		...more
	};
}

const text = (rows: ReturnType<typeof settingSummary>) =>
	rows.map(({ label, value }) => `${label}: ${value}`);

describe('settingSummary', () => {
	it('leaves out what a Threads post never changed', () => {
		expect(
			settingSummary(
				[
					setting('reply_control', { type: 'select', control: 'select', options: ['everyone'] }),
					setting('ghost_post'),
					setting('reply_approvals'),
					setting('spoiler')
				],
				{ reply_control: '', ghost_post: false, reply_approvals: false, spoiler: false }
			)
		).toEqual([]);
	});

	it('names what was chosen in words people read', () => {
		expect(
			text(
				settingSummary(
					[
						setting('reply_control', {
							label: 'Who can reply',
							type: 'select',
							control: 'select',
							options: ['everyone', 'followers_only']
						}),
						setting('ghost_post', { label: 'Ghost post' }),
						setting('tags', { type: 'tags', control: 'tags' })
					],
					{ reply_control: 'followers_only', ghost_post: true, tags: ['bun', 'speed'] }
				)
			)
		).toEqual(['Who can reply: Followers only', 'Ghost post: Yes', 'tags: bun, speed']);
	});

	it('says No when that is the choice', () => {
		const definitions = [
			setting('embeddable', { default: true }),
			setting('self_declared_made_for_kids', { control: 'optional_boolean' })
		];
		expect(
			text(settingSummary(definitions, { embeddable: false, self_declared_made_for_kids: false }))
		).toEqual(['embeddable: No', 'self_declared_made_for_kids: No']);
		expect(settingSummary(definitions, { embeddable: true })).toEqual([]);
	});

	it('never prints an ID, a record or a setting it cannot name', () => {
		const picker = { type: 'select', control: 'remote_picker' };
		expect(
			text(
				settingSummary(
					[
						setting('location_id', { ...picker, label: 'Location' }),
						setting('category_id', { ...picker, required: true }),
						setting('community', { ...picker, label: 'Community', required: true }),
						setting('embed', { label: 'Embed', type: 'json', control: 'structured_editor' }),
						setting('user_tags', { label: 'Tagged people', type: 'json', control: 'media_tags' })
					],
					{
						location_id: '1498283748',
						category_id: '22',
						community: 'selfhosted@lemmy.world',
						embed: '{"title":"Hi"}',
						user_tags: [{ username: 'tejoclay', x: 0.4, y: 0.6 }],
						mentions: { version: 1 }
					}
				)
			)
		).toEqual([
			'Location: Added',
			'Community: selfhosted@lemmy.world',
			'Embed: Added',
			'Tagged people: Added'
		]);
	});

	it('keeps a first comment even where the network does not list that setting', () => {
		expect(settingSummary([], { first_comment: 'Link in here', first_comment_id: '9' })).toEqual([
			{ key: 'first_comment', label: 'First comment', value: 'Link in here' }
		]);
	});

	it('leaves the poll, the quote and the cover to the preview', () => {
		expect(
			settingSummary(
				[
					setting('poll_options', { type: 'textarea', control: 'poll' }),
					setting('quote_url', { type: 'url', control: 'quote_url' }),
					setting('cover_timestamp_ms', { type: 'number', control: 'cover_frame' })
				],
				{ poll_options: 'Yes\nNo', quote_url: 'https://x.com/a/status/1', cover_timestamp_ms: 1200 }
			)
		).toEqual([]);
	});
});
