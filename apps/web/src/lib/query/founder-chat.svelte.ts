import { createInfiniteQuery } from '@tanstack/svelte-query';
import {
	createOpenPostQueryError,
	founderHistoryOptions,
	founderUnreadKey
} from '@openpost/query-catalog';
import { fromStore } from 'svelte/store';
import { auth } from '#lib/stores/auth.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { isHostedEdition } from '#lib/edition.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';
import { queryClient } from './client';
import { readQueryErrorMessage } from './error-message';

async function history(before: number | undefined, signal: AbortSignal) {
	const { data } = await queryGET({
		signal,
		fallback: m.feedback_load_failed(),
		request: (signal) =>
			client.GET('/feedback/conversation', { params: { query: { before } }, signal })
	});
	return data;
}

export function createFounderChat() {
	const session = fromStore(auth);
	const actor = $derived(session.current.user?.id ?? '');
	const query = createInfiniteQuery(() => ({
		...founderHistoryOptions(actor, history),
		enabled: isHostedEdition() && !!actor && ui.isFeedbackOpen,
		refetchInterval: 5000,
		refetchOnWindowFocus: true,
		gcTime: 0
	}));
	const messages = $derived(
		query.data?.pages
			.slice()
			.reverse()
			.flatMap((page) => page.messages) ?? []
	);
	let pending: { body: string; key: string } | undefined;
	let seen = '';
	async function refresh() {
		await query.refetch();
	}
	async function send(body: components['schemas']['SubmitFeedbackInputBody']) {
		const serialized = JSON.stringify(body);
		if (pending?.body !== serialized) pending = { body: serialized, key: crypto.randomUUID() };
		const { response, error } = await client.POST('/feedback/conversation', {
			params: { header: { 'Idempotency-Key': pending.key } },
			body
		});
		if (!response.ok)
			throw createOpenPostQueryError(response.status, error, m.founder_send_failed());
		pending = undefined;
		await refresh();
	}
	async function markRead(id: string) {
		if (seen === id || !ui.isFeedbackOpen || document.hidden) return;
		const key = founderUnreadKey(actor);
		seen = id;
		try {
			const { response } = await client.POST('/feedback/conversation/read', {
				body: { message_id: id }
			});
			if (!response.ok) {
				seen = '';
				return;
			}
			await queryClient.invalidateQueries({ queryKey: key });
		} catch {
			seen = '';
		}
	}
	return {
		get messages() {
			return messages;
		},
		get loading() {
			return query.isPending;
		},
		get error() {
			return readQueryErrorMessage(query.error) ?? '';
		},
		get hasOlder() {
			return query.hasNextPage;
		},
		async loadOlder() {
			await query.fetchNextPage();
		},
		refresh,
		send,
		markRead
	};
}
