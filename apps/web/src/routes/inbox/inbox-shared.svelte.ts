import {
	accountFeaturesQueryOptions,
	inboxQueryKeys,
	workspaceAccountsQueryOptions
} from '@openpost/query-catalog';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatSocialAccountName } from '#lib/utils.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { onDestroy, tick } from 'svelte';
import { createQuery, type InfiniteData, type QueryKey } from '@tanstack/svelte-query';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { featureQueryAPI } from '#lib/query/features.ts';
import {
	captureQueryMutationSession,
	settleQueryMutationSession,
	queryMutationSessionIsCurrent,
	type QueryMutationSession
} from '#lib/query/authorization-boundary.ts';

export const initialInboxFilters = {
	platform: '',
	accountId: '',
	search: '',
	unreadOnly: true,
	archived: false
};
export type InboxFilters = typeof initialInboxFilters;

export function accountName(account: SocialAccount): string {
	return (
		formatSocialAccountName(account.account_username, account.platform) ||
		account.slug ||
		account.account_id ||
		account.platform
	);
}

export function inboxAccounts(workspaceId: () => string) {
	const accountsQuery = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId()));
	const accounts = $derived(accountsQuery.data ?? []);
	const featuresQuery = createQuery(() =>
		accountFeaturesQueryOptions(
			featureQueryAPI,
			workspaceId(),
			accounts.map((account) => account.id)
		)
	);
	const features = $derived(featuresQuery.data ?? []);
	return {
		accountsQuery,
		featuresQuery,
		get accounts() {
			return accounts;
		},
		get features() {
			return features;
		},
		find(id: string) {
			return accounts.find((account) => account.id === id);
		}
	};
}

export function knownPlatforms(
	rows: readonly { platform: string }[],
	accounts: readonly { platform: string }[]
) {
	return [...new Set([...rows, ...accounts].map((entry) => entry.platform))].sort();
}

export function relativeClock() {
	let now = $state(Date.now());
	$effect(() => {
		const interval = window.setInterval(() => (now = Date.now()), 30_000);
		return () => window.clearInterval(interval);
	});
	return {
		get ms() {
			return now;
		}
	};
}

export interface InboxView {
	readonly session: QueryMutationSession;
	readonly workspaceID: string;
	readonly viewKey: string;
}

/**
 * Captures the Workspace, filters and query session a mutation started from, so a
 * response that settles after a Workspace switch or filter change cannot touch the
 * view the person has moved on to.
 */
export function inboxViewGuard(workspaceId: () => string, viewKey: () => string) {
	let mounted = true;
	onDestroy(() => {
		mounted = false;
	});
	return {
		capture(): InboxView {
			return {
				session: captureQueryMutationSession(),
				workspaceID: workspaceId(),
				viewKey: viewKey()
			};
		},
		isCurrent(view: InboxView) {
			return (
				mounted &&
				view.workspaceID === workspaceId() &&
				view.viewKey === viewKey() &&
				queryMutationSessionIsCurrent(view.session)
			);
		}
	};
}

const refreshSources = {
	messages: {
		url: '/messages/refresh',
		root: inboxQueryKeys.conversationsRoot,
		queued: m.messaging_refresh_queued,
		unavailable: m.messaging_refresh_unavailable,
		failed: m.messaging_refresh_failed
	},
	engagement: {
		url: '/engagement/refresh',
		root: inboxQueryKeys.engagementRoot,
		queued: m.engagement_refresh_queued,
		unavailable: m.engagement_refresh_unavailable,
		failed: m.engagement_refresh_failed
	}
} as const;

export function inboxRefresh(
	channel: keyof typeof refreshSources,
	guard: ReturnType<typeof inboxViewGuard>,
	notify: (message: string, tone: 'success' | 'error') => void
) {
	let busy = $state(false);
	const source = refreshSources[channel];

	async function run(conversationID = '') {
		const view = guard.capture();
		if (busy || !view.workspaceID) return;
		busy = true;
		try {
			const result = await client
				.POST(source.url, { body: { workspace_id: view.workspaceID } })
				.catch(() => undefined);
			if (result && !settleQueryMutationSession(view.session, result.response)) return;
			const status = result?.data?.status;
			if (!result || result.error || status === 'failed' || status === 'unavailable') {
				const reason = status === 'unavailable' ? source.unavailable : source.failed;
				if (guard.isCurrent(view)) notify(reason(), 'error');
				return;
			}
			if (guard.isCurrent(view)) notify(source.queued(), 'success');
			const roots: QueryKey[] = [source.root(view.workspaceID)];
			if (conversationID) roots.push(inboxQueryKeys.messagesRoot(view.workspaceID, conversationID));
			await reconcileQueryMutation(queryClient, view.session, {
				invalidate: roots.map((queryKey) => ({ queryKey, refetchType: 'none' }))
			});
		} finally {
			busy = false;
		}
	}
	return {
		run,
		get busy() {
			return busy;
		}
	};
}

export function updateInfinitePages<Page>(queryKey: QueryKey, updatePage: (page: Page) => Page) {
	queryClient.setQueryData<InfiniteData<Page, string>>(queryKey, (data) =>
		data ? { ...data, pages: data.pages.map(updatePage) } : data
	);
}

export type ScrollAnchor = { id: string; top: number };

export function captureScrollAnchor(
	root: HTMLElement | Window | undefined,
	attribute: string
): ScrollAnchor | null {
	if (!root) return null;
	const bounds =
		root instanceof HTMLElement
			? root.getBoundingClientRect()
			: { top: 0, bottom: root.innerHeight };
	const scope = root instanceof HTMLElement ? root : root.document;
	for (const element of scope.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
		const rect = element.getBoundingClientRect();
		if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
			return { id: element.getAttribute(attribute) ?? '', top: rect.top };
		}
	}
	return null;
}

export function restoreScrollAnchor(
	root: HTMLElement | Window | undefined,
	attribute: string,
	anchor: ScrollAnchor
) {
	if (!root || !anchor.id) return;
	const scope = root instanceof HTMLElement ? root : root.document;
	const element = scope.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(anchor.id)}"]`);
	if (!element) return;
	const offset = element.getBoundingClientRect().top - anchor.top;
	if (root instanceof HTMLElement) root.scrollTop += offset;
	else root.scrollBy({ top: offset });
}

export async function fetchKeepingScroll(
	root: () => HTMLElement | Window | undefined,
	attribute: string,
	fetchNext: () => Promise<{ isError: boolean }>
) {
	const anchor = captureScrollAnchor(root(), attribute);
	const result = await fetchNext();
	if (result.isError || !anchor) return;
	await tick();
	restoreScrollAnchor(root(), attribute, anchor);
}
