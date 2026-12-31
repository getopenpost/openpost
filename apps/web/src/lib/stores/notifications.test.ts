import { openPostQueryDefaults, type NotificationQueryAPI } from '@openpost/query-catalog';
import { QueryClient } from '@tanstack/svelte-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import type { Notification } from './notifications.svelte';
import { NotificationInboxStore } from './notifications.svelte';

const mocks = { list: vi.fn(), post: vi.fn() };

const queryAPI: NotificationQueryAPI = {
	async getQueueReminderSettings() {
		throw new Error('not used by notification inbox tests');
	},
	async listNotifications(workspaceID, limit, cursor, signal) {
		const result = await mocks.list('/notifications', {
			params: {
				query: {
					workspace_id: workspaceID,
					limit,
					cursor: cursor || undefined
				}
			},
			signal
		});
		if (result.error || !result.data) throw new Error(result.error?.detail ?? 'load failed');
		return result.data;
	},
	async getNotificationPreferences() {
		throw new Error('not used by notification inbox tests');
	}
};

function createStore() {
	return new NotificationInboxStore(
		new QueryClient({ defaultOptions: openPostQueryDefaults }),
		queryAPI
	);
}

function notification(index: number, workspaceID = 'workspace-a'): Notification {
	return {
		id: `notification-${index.toString().padStart(3, '0')}`,
		user_id: 'user-1',
		workspace_id: workspaceID,
		type: index % 2 === 0 ? 'post_published' : 'publish_failed',
		title: `Notification ${index}`,
		body: `Body ${index}`,
		href: '/publications',
		payload_json: '{}',
		read_at: '',
		created_at: new Date(Date.UTC(2026, 7, 9, 12, 0, 0) - index * 60_000).toISOString()
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

describe('notification inbox store', () => {
	let postSpy: { mockRestore(): void };

	beforeEach(() => {
		mocks.list.mockReset();
		mocks.post.mockReset();
		postSpy = vi.spyOn(client, 'POST').mockImplementation(mocks.post);
	});

	afterEach(() => {
		postSpy.mockRestore();
		vi.unstubAllGlobals();
	});

	it('stops polling when cleared, even before the shell unmounts', async () => {
		vi.useFakeTimers();
		// Polling only runs in a browser. The fake timers live on the global object.
		vi.stubGlobal('window', globalThis);
		let stop: (() => void) | undefined;
		try {
			const store = createStore();
			mocks.list.mockResolvedValue({
				data: { items: [notification(1)], unread_count: 1, next_cursor: '' },
				error: null
			});
			stop = store.startAutoRefresh('workspace-a', 100);
			await vi.advanceTimersByTimeAsync(100);
			expect(mocks.list).toHaveBeenCalledTimes(1);
			store.clear();
			await vi.advanceTimersByTimeAsync(250);
			expect(mocks.list).toHaveBeenCalledTimes(1);
			expect(store.snapshot('workspace-a').initialized).toBe(false);
		} finally {
			stop?.();
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it.each(['markRead', 'deleteNotifications'] as const)(
		'fences %s while a previous read is being cancelled',
		async (method) => {
			const cache = new QueryClient({ defaultOptions: openPostQueryDefaults });
			const store = new NotificationInboxStore(cache, queryAPI);
			const pending = Promise.withResolvers<void>();
			const cancelling = vi.spyOn(cache, 'cancelQueries').mockReturnValueOnce(pending.promise);
			mocks.post.mockResolvedValueOnce({ error: null });
			mocks.list.mockResolvedValue({
				data: { items: [notification(1)], unread_count: 1, next_cursor: '' },
				error: null
			});
			await store.ensureLoaded('workspace-a');
			const mutation = store[method]('workspace-a', { all: true });
			await vi.waitFor(() => expect(cancelling).toHaveBeenCalled());
			store.clear();
			await store.ensureLoaded('workspace-a');
			pending.resolve();
			expect(await mutation).toEqual({ ok: false });
			expect(store.snapshot('workspace-a').unreadCount).toBe(1);
			expect(store.snapshot('workspace-a').items).toHaveLength(1);
			store.clear();
		}
	);

	it('keeps one reactive cache per workspace for the bell and feed to share', async () => {
		mocks.list.mockImplementation(async (_path, request) => {
			const workspaceID = request.params.query.workspace_id;
			return {
				data: {
					items: [notification(workspaceID === 'workspace-a' ? 1 : 2, workspaceID)],
					unread_count: workspaceID === 'workspace-a' ? 1 : 7,
					next_cursor: ''
				},
				error: null
			};
		});
		const store = createStore();

		await Promise.all([store.ensureLoaded('workspace-a'), store.ensureLoaded('workspace-a')]);
		await store.ensureLoaded('workspace-b');
		await store.ensureLoaded('workspace-a');

		expect(mocks.list).toHaveBeenCalledTimes(2);
		expect(store.snapshot('workspace-a').unreadCount).toBe(1);
		expect(store.snapshot('workspace-a').items[0]?.workspace_id).toBe('workspace-a');
		expect(store.snapshot('workspace-b').unreadCount).toBe(7);
		expect(store.snapshot('workspace-b').items[0]?.workspace_id).toBe('workspace-b');
	});

	it('keeps unread truth on a failed open and decrements only once after retry', async () => {
		mocks.list.mockResolvedValue({
			data: { items: [notification(1)], unread_count: 1, next_cursor: '' },
			error: null
		});
		mocks.post
			.mockResolvedValueOnce({ error: { detail: 'Forced failure' } })
			.mockResolvedValueOnce({ error: null })
			.mockResolvedValueOnce({ error: null });
		const store = createStore();
		await store.ensureLoaded('workspace-a');

		const failed = await store.markRead('workspace-a', {
			ids: ['notification-001']
		});
		expect(failed).toEqual({ ok: false, detail: 'Forced failure' });
		expect(store.snapshot('workspace-a').unreadCount).toBe(1);
		expect(store.snapshot('workspace-a').items[0]?.read_at).toBe('');

		expect(await store.markRead('workspace-a', { ids: ['notification-001'] })).toEqual({
			ok: true
		});
		expect(store.snapshot('workspace-a').unreadCount).toBe(0);
		expect(store.snapshot('workspace-a').items[0]?.read_at).not.toBe('');

		await store.markRead('workspace-a', { ids: ['notification-001'] });
		expect(store.snapshot('workspace-a').unreadCount).toBe(0);
	});

	it('invalidates sibling workspace caches after an account-wide bulk mutation', async () => {
		let accountWidePresent = true;
		mocks.list.mockImplementation(async (_path, request) => {
			const workspaceID = request.params.query.workspace_id;
			const items = [notification(workspaceID === 'workspace-a' ? 1 : 2, workspaceID)];
			if (accountWidePresent) items.push(notification(3, ''));
			return {
				data: { items, unread_count: items.length, next_cursor: '' },
				error: null
			};
		});
		mocks.post.mockImplementation(async () => {
			accountWidePresent = false;
			return { error: null };
		});
		const store = createStore();
		await store.ensureLoaded('workspace-a');
		await store.ensureLoaded('workspace-b');

		expect(store.snapshot('workspace-b').items).toHaveLength(2);
		expect(await store.deleteNotifications('workspace-a', { all: true })).toEqual({ ok: true });
		expect(store.snapshot('workspace-a').items).toEqual([]);
		expect(store.snapshot('workspace-b').initialized).toBe(false);

		await store.ensureLoaded('workspace-b');
		expect(store.snapshot('workspace-b').items.map((item) => item.workspace_id)).toEqual([
			'workspace-b'
		]);
		expect(mocks.list).toHaveBeenCalledTimes(3);
	});

	it('retries the same failed cursor and reaches more than one hundred items without duplicates', async () => {
		const items = Array.from({ length: 125 }, (_, index) => notification(index));
		let cursorFailure = true;
		mocks.list.mockImplementation(async (_path, request) => {
			const cursor = request.params.query.cursor ?? '0';
			if (cursor === '30' && cursorFailure) {
				cursorFailure = false;
				return { error: { detail: 'Cursor unavailable' } };
			}
			const offset = Number(cursor);
			const pageItems = items.slice(offset, offset + 30);
			const nextOffset = offset + pageItems.length;
			return {
				data: {
					items: pageItems,
					unread_count: items.length,
					next_cursor: nextOffset < items.length ? String(nextOffset) : ''
				},
				error: null
			};
		});
		const store = createStore();
		await store.ensureLoaded('workspace-a');

		const failed = await store.loadMore('workspace-a');
		expect(failed).toEqual({ ok: false, detail: 'Cursor unavailable' });
		expect(store.snapshot('workspace-a').items).toHaveLength(30);
		expect(store.snapshot('workspace-a').nextCursor).toBe('30');

		while (store.snapshot('workspace-a').nextCursor) {
			expect((await store.loadMore('workspace-a')).ok).toBe(true);
		}
		const loaded = store.snapshot('workspace-a').items;
		expect(loaded).toHaveLength(125);
		expect(new Set(loaded.map((item) => item.id)).size).toBe(125);
		expect(
			mocks.list.mock.calls.filter(([, request]) => request.params.query.cursor === '30')
		).toHaveLength(2);
	});

	it('keeps cached notifications visible through a background error and clears it on success', async () => {
		const item = notification(1);
		mocks.list
			.mockResolvedValueOnce({
				data: { items: [item], unread_count: 1, next_cursor: '' },
				error: null
			})
			.mockResolvedValueOnce({ error: { detail: 'Background refresh failed' } })
			.mockResolvedValueOnce({
				data: { items: [item], unread_count: 1, next_cursor: '' },
				error: null
			});
		const store = createStore();
		await store.ensureLoaded('workspace-a');

		expect(await store.refresh('workspace-a', { background: true })).toEqual({
			ok: false,
			detail: 'Background refresh failed'
		});
		expect(store.snapshot('workspace-a')).toMatchObject({
			items: [item],
			initialized: true,
			error: 'Background refresh failed'
		});

		expect(await store.refresh('workspace-a', { background: true })).toEqual({
			ok: true
		});
		expect(store.snapshot('workspace-a')).toMatchObject({
			items: [item],
			error: ''
		});
	});

	it('does not let an in-flight request repopulate a cache cleared for another account', async () => {
		const oldAccount = deferred<{
			data: {
				items: Notification[];
				unread_count: number;
				next_cursor: string;
			};
			error: null;
		}>();
		const newAccount = deferred<{
			data: {
				items: Notification[];
				unread_count: number;
				next_cursor: string;
			};
			error: null;
		}>();
		mocks.list.mockReturnValueOnce(oldAccount.promise).mockReturnValueOnce(newAccount.promise);
		const store = createStore();

		const oldLoad = store.ensureLoaded('workspace-a');
		store.clear();
		const newLoad = store.ensureLoaded('workspace-a');
		expect(mocks.list).toHaveBeenCalledTimes(2);

		newAccount.resolve({
			data: { items: [notification(2)], unread_count: 1, next_cursor: '' },
			error: null
		});
		await newLoad;
		oldAccount.resolve({
			data: { items: [notification(1)], unread_count: 1, next_cursor: '' },
			error: null
		});
		await oldLoad;

		expect(store.snapshot('workspace-a').items.map((item) => item.id)).toEqual([
			notification(2).id
		]);
		expect(store.snapshot('workspace-a').loading).toBe(false);
	});

	it('ignores a mutation response that completes after the account cache is cleared', async () => {
		mocks.list.mockResolvedValue({
			data: { items: [notification(1)], unread_count: 1, next_cursor: '' },
			error: null
		});
		const mutation = deferred<{ error: null }>();
		mocks.post.mockReturnValueOnce(mutation.promise);
		const store = createStore();
		await store.ensureLoaded('workspace-a');

		const markingRead = store.markRead('workspace-a', {
			ids: [notification(1).id]
		});
		store.clear();
		mutation.resolve({ error: null });
		expect(await markingRead).toEqual({ ok: false });

		expect(store.snapshot('workspace-a').initialized).toBe(false);
		expect(store.snapshot('workspace-a').items).toEqual([]);
	});
});
