import { describe, expect, it } from 'vitest';
import type { Notification } from '#lib/stores/notifications.svelte.ts';
import { groupNotificationsByDay } from './notification-groups.ts';
import { presentNotification } from './notification-presentation.ts';

type Subject = NonNullable<Notification['subject']>;

const noon = new Date(2026, 11, 23, 12);
// SAFETY: presenting and grouping read only the fields set here.
const notification = (type: string, subject?: Subject, fields: Partial<Notification> = {}) =>
	({
		id: crypto.randomUUID(),
		type,
		title: 'Stored title',
		body: 'Stored body',
		href: '',
		payload_json: '{}',
		created_at: noon.toISOString(),
		subject,
		...fields
	}) as Notification;

// Names and quotes carry invisible direction marks; people read the words.
const read = (...args: Parameters<typeof presentNotification>) => {
	const { title, body } = presentNotification(...args);
	return [title, body].map((text) => text.replace(/[\u2068\u2069]/g, ''));
};

const reply = (person: string, fields: Partial<Notification> = {}) =>
	notification(
		'new_engagement',
		{
			kind: 'comment',
			post_id: 'post',
			post_text: 'Kiln opening day',
			person,
			excerpt: 'Lovely'
		},
		fields
	);

describe('presentNotification', () => {
	it('names the networks that failed, the post and the reason', () => {
		const failed = (platform: string, reason: string) =>
			({ platform, status: 'failed', reason }) as const;
		const post = { post_text: 'Winter market', post_status: 'failed' };
		expect(
			read(
				notification('publish_failed', {
					...post,
					destinations: [
						{ platform: 'bluesky', status: 'published' },
						failed('x', 'Duplicate post.')
					]
				})
			)
		).toEqual(['X did not publish “Winter market”', 'Duplicate post.']);
		expect(
			read(
				notification('publish_failed', {
					...post,
					destinations: [failed('x', 'Duplicate post.'), failed('linkedin', 'Too long.')]
				})
			)
		).toEqual([
			'X and LinkedIn did not publish “Winter market”',
			'X: Duplicate post. LinkedIn: Too long.'
		]);
	});

	it('says so when a failed post has published since', () => {
		const subject = { post_text: 'Winter market', post_status: 'published' };
		expect(read(notification('publish_failed', subject))[1]).toBe(
			'It failed at first and has published since.'
		);
	});

	it('keeps the stored text when there is nothing to name', () => {
		expect(read(notification('publish_failed'))).toEqual(['Stored title', 'Stored body']);
		expect(read(notification('new_message', {}))).toEqual(['Stored title', 'Stored body']);
	});

	it('never calls a reply failed when the network did not confirm it', () => {
		const sent = (kind: string, state: string) =>
			read(
				notification(
					'reply_failed',
					{ kind, person: 'Ana', excerpt: 'Thanks' },
					{ payload_json: JSON.stringify({ state }) }
				)
			);
		const check = 'The network did not confirm it. Check there before you send it again.';
		expect(sent('comment', 'unconfirmed')).toEqual([
			'Your response to Ana may have gone through',
			check
		]);
		expect(sent('message', 'unconfirmed')).toEqual([
			'Your message to Ana may have been sent',
			check
		]);
		expect(sent('comment', 'failed')).toEqual([
			'Your response to Ana did not go through',
			'Thanks'
		]);
	});

	it('shortens a long post so what happened stays in view', () => {
		const [title] = read(
			notification(
				'post_review',
				{ post_text: 'word '.repeat(24).trim() },
				{ payload_json: '{"state":"approved"}' }
			)
		);
		expect(title).toMatch(/^“word .*…” is approved$/);
		expect(title.length).toBeLessThan(70);
	});
});

describe('shared rows', () => {
	const rows = (...items: Notification[]) =>
		groupNotificationsByDay(items, noon)
			.flatMap((day) => day.items)
			.map((stack) => [read(stack.newest, stack.all)[0], stack.all.length]);

	it('counts the people who replied to one post, not their replies', () => {
		expect(rows(reply('Clara'), reply('Rui'), reply('Clara'), reply('Inês'))).toEqual([
			['Clara and 2 others replied to “Kiln opening day”', 4]
		]);
		expect(rows(reply('Clara'), reply('Rui'))[0][0]).toBe(
			'Clara and Rui replied to “Kiln opening day”'
		);
		expect(rows(reply('Clara'), reply('Clara'))[0][0]).toBe('Clara replied to “Kiln opening day”');
	});

	it('keeps read, older and unrelated notifications in their own rows', () => {
		const read_at = noon.toISOString();
		const yesterday = new Date(2026, 11, 22, 12).toISOString();
		expect(
			rows(reply('Clara'), reply('Rui', { read_at }), reply('Inês', { created_at: yesterday }))
		).toHaveLength(3);
		const message = (href: string) =>
			notification('new_message', { kind: 'message', person: 'Helena' }, { href });
		expect(rows(message('/a'), message('/a'), message('/b'))).toEqual([
			['Helena sent you 2 messages', 2],
			['Helena sent you a message', 1]
		]);
	});
});
