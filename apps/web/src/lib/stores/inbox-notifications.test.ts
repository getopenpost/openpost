import type { NotificationPage, NotificationQueryAPI } from '@openpost/query-catalog';
import { QueryClient } from '@tanstack/query-core';
import { describe, expect, it, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import {
	captureQueryMutationSession,
	registerQueryAuthorizationBoundary
} from '#lib/query/authorization-boundary.ts';
import { NotificationInboxStore } from './notifications.svelte';

function bell() {
	const listNotifications = vi.fn<NotificationQueryAPI['listNotifications']>().mockResolvedValue({
		items: [],
		unread_count: 2
	});
	const store = new NotificationInboxStore(new QueryClient(), {
		listNotifications,
		getNotificationPreferences: vi.fn(),
		getQueueReminderSettings: vi.fn()
	});
	return { store, listNotifications };
}

describe('notifications after an Inbox read or reply', () => {
	it('replaces an in-flight initial bell response with the committed count', async () => {
		const { store, listNotifications } = bell();
		const earlier = Promise.withResolvers<NotificationPage>();
		listNotifications.mockReturnValueOnce(earlier.promise);
		const loading = store.ensureLoaded('a');
		const view = { workspaceID: 'a', session: captureQueryMutationSession() };
		const refresh = store.reconcileInboxRead(view);
		earlier.resolve({ items: [], unread_count: 5 });
		await Promise.all([loading, refresh]);
		expect(store.snapshot('a').unreadCount).toBe(2);
	});

	it('checks personal message alerts even when a teammate already read the conversation', async () => {
		const { store, listNotifications } = bell();
		const alert = {
			id: 'incoming',
			workspace_id: 'a',
			user_id: 'user',
			type: 'new_message',
			title: 'Message',
			body: '',
			created_at: '2026-01-01T10:00:00Z',
			href: '/inbox/messages',
			payload_json: JSON.stringify({ conversation_id: 'conversation' })
		};
		const failure = {
			...alert,
			id: 'failure',
			type: 'reply_failed',
			payload_json: '{"conversation_id":"other"}'
		};
		listNotifications.mockResolvedValueOnce({ items: [alert, failure], unread_count: 2 });
		await store.ensureLoaded('a');
		expect(store.mayHaveUnreadMessage('a', 'conversation')).toBe(true);
		expect(store.mayHaveUnreadMessage('a', 'other')).toBe(false);

		const read = { ...alert, read_at: '2026-01-01T10:01:00Z' };
		listNotifications.mockResolvedValueOnce({ items: [read, failure], unread_count: 1 });
		await store.reconcileInboxRead({ workspaceID: 'a', session: captureQueryMutationSession() });
		expect(store.snapshot('a')).toMatchObject({ items: [read, failure], unreadCount: 1 });
		expect(store.mayHaveUnreadMessage('a', 'conversation')).toBe(false);
	});

	it('reads only the notices about the writing on screen, a series with all its posts', async () => {
		const { store, listNotifications } = bell();
		const notice = (id: string, payload: Record<string, string>, fields = {}) => ({
			id,
			workspace_id: 'a',
			user_id: 'user',
			type: 'ai_work_finished',
			title: 'Your posts are ready',
			body: '',
			created_at: '2026-01-01T10:00:00Z',
			href: '/ideas',
			payload_json: JSON.stringify(payload),
			...fields
		});
		listNotifications.mockResolvedValue({
			items: [
				notice('plan', { work_id: 'series' }),
				notice('post', { work_id: 'child', series_id: 'series' }),
				notice('other', { work_id: 'another' }),
				notice('before', { work_id: 'series' }, { read_at: '2026-01-01T10:01:00Z' })
			],
			unread_count: 3
		});
		const post = vi.spyOn(client, 'POST').mockResolvedValue({
			data: undefined,
			response: new Response()
		});
		await store.readAIWork('a', 'series');
		expect(post.mock.calls).toEqual([
			[
				'/notifications/read',
				{ body: { workspace_id: 'a', ids: ['plan', 'post'], all: undefined } }
			]
		]);
		expect(store.snapshot('a').unreadCount).toBe(1);
		post.mockRestore();
	});

	it('ignores malformed and wrong-type notification payloads when checking messages or AI work', async () => {
		const { store, listNotifications } = bell();
		const base = {
			workspace_id: 'a',
			user_id: 'user',
			title: 'Notice',
			body: '',
			created_at: '2026-01-01T10:00:00Z',
			href: '/inbox'
		};
		listNotifications.mockResolvedValue({
			items: [
				{ ...base, id: 'msg-bad-json', type: 'new_message', payload_json: '{bad' },
				{ ...base, id: 'msg-array', type: 'new_message', payload_json: '["conv-1"]' },
				{ ...base, id: 'msg-null', type: 'new_message', payload_json: 'null' },
				{ ...base, id: 'msg-num', type: 'new_message', payload_json: '{"conversation_id":123}' },
				{ ...base, id: 'ai-bad-json', type: 'ai_work_finished', payload_json: '{bad' },
				{
					...base,
					id: 'ai-bad-series',
					type: 'ai_work_finished',
					payload_json: JSON.stringify({ work_id: 'series', series_id: null })
				},
				{
					...base,
					id: 'ai-num-work',
					type: 'ai_work_finished',
					payload_json: JSON.stringify({ work_id: 123, series_id: 'series' })
				}
			],
			unread_count: 7
		});
		const post = vi.spyOn(client, 'POST').mockResolvedValue({
			data: undefined,
			response: new Response()
		});
		try {
			await store.ensureLoaded('a');
			expect(store.mayHaveUnreadMessage('a', 'conv-1')).toBe(false);
			await store.readAIWork('a', 'series');
			expect(post).not.toHaveBeenCalled();
		} finally {
			post.mockRestore();
		}
	});

	it('leaves the active Workspace subscribed when an older Workspace finishes', async () => {
		const { store, listNotifications } = bell();
		await store.ensureLoaded('a');
		const view = { workspaceID: 'a', session: captureQueryMutationSession() };
		await store.ensureLoaded('b');
		await store.reconcileInboxRead(view);
		expect(listNotifications).toHaveBeenCalledTimes(2);
		await store.reconcileInboxRead({ ...view, workspaceID: 'b' });
		expect(listNotifications.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'b']);
	});

	it('ignores a previous session after a new actor signs in to the same Workspace', async () => {
		const { store, listNotifications } = bell();
		const view = { workspaceID: 'a', session: captureQueryMutationSession() };
		const restore = registerQueryAuthorizationBoundary(undefined);
		try {
			await store.ensureLoaded('a');
			await store.reconcileInboxRead(view);
			expect(listNotifications).toHaveBeenCalledTimes(1);
		} finally {
			restore();
		}
	});
});
