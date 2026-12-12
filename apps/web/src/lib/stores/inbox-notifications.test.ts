import type { NotificationPage, NotificationQueryAPI } from '@openpost/query-catalog';
import { QueryClient } from '@tanstack/query-core';
import { describe, expect, it, vi } from 'vitest';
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
