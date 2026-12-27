import { queryGET } from './transport.ts';
import { m } from '#lib/paraglide/messages.js';
import { captureQueryAuthorizationIdentity } from '#lib/query/authorization-boundary.ts';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
export type Person = components['schemas']['OwnerInboxPerson'];
export type Thread = components['schemas']['OwnerInboxThread'];
export type Change = components['schemas']['InboxChange'];
export type Filter = 'all' | 'reminders' | 'customers' | Exclude<Person['status'], 'none'>;
export type Priority = Person['priority'];

// Keep operator data out of inactive caches, including the list of recipients.
const live = {
	gcTime: 0,
	staleTime: 0,
	refetchInterval: 15_000,
	retry: false
} as const;

export function listOptions(q: string, status: Filter, priority: Priority | '', offset: number) {
	const query = {
		q: q || undefined,
		status,
		priority: priority || undefined,
		offset
	};
	return {
		...live,
		queryKey: ['owner', 'inbox', captureQueryAuthorizationIdentity(), 'list', query],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await queryGET({
				signal,
				fallback: m.owner_inbox_load_failed(),
				request: (signal) => client.GET('/admin/owner/inbox', { params: { query }, signal })
			});
			return data;
		}
	};
}

type Cursor = { before?: number; before_note?: number };

export function threadOptions(userId: string) {
	const initialPageParam: Cursor = {};
	return {
		...live,
		queryKey: ['owner', 'inbox', captureQueryAuthorizationIdentity(), 'thread', userId],
		initialPageParam,
		queryFn: async ({ pageParam, signal }: { pageParam: Cursor; signal: AbortSignal }) => {
			const { data } = await queryGET({
				signal,
				fallback: m.owner_inbox_load_failed(),
				request: (signal) =>
					client.GET('/admin/owner/inbox/{user_id}', {
						params: { path: { user_id: userId }, query: pageParam },
						signal
					})
			});
			if (data.person.user_id !== userId) throw new Error('Inbox recipient mismatch');
			return data;
		},
		getNextPageParam: (page: Thread): Cursor | undefined => {
			if (!page.has_older && !page.has_older_notes) return;
			// IDs start at one. Once a stream ends, keep it empty on subsequent pages.
			return {
				before: page.has_older ? Number(page.messages[0].id) : 1,
				before_note: page.has_older_notes ? Number(page.notes[0].id) : 1
			};
		}
	};
}
