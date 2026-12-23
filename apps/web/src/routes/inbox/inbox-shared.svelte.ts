import {
	accountFeaturesQueryOptions,
	inboxQueryKeys,
	workspaceAccountsQueryOptions,
	type InboxSummary
} from '@openpost/query-catalog';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { onDestroy, tick, untrack } from 'svelte';
import { MediaQuery } from 'svelte/reactivity';
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { getLocaleTag } from '#lib/i18n.ts';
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

/** Names the network too, because one handle is often used on several. */
export function reconnectToReply(account: SocialAccount): string {
	return m.inbox_reconnect_to_reply({
		account: accountName(account),
		platform: getPlatformName(account.platform)
	});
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

/** A row's time: "5m ago", "3d ago", then the date. */
export function compactTime(value: string | undefined, now: number): string {
	const time = value ? Date.parse(value) : NaN;
	if (Number.isNaN(time)) return '';
	const minutes = Math.floor((now - time) / 60_000);
	if (minutes < 1) return m.notifications_time_just_now();
	const locale = getLocaleTag();
	const ago = new Intl.RelativeTimeFormat(locale, { style: 'narrow', numeric: 'always' });
	if (minutes < 60) return ago.format(-minutes, 'minute');
	if (minutes < 24 * 60) return ago.format(-Math.floor(minutes / 60), 'hour');
	if (minutes < 7 * 24 * 60) return ago.format(-Math.floor(minutes / (24 * 60)), 'day');
	return new Intl.DateTimeFormat(locale, {
		month: 'short',
		day: 'numeric',
		year: new Date(time).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric'
	}).format(time);
}

/**
 * The open conversation. Wide windows always keep one open beside the list and leave the
 * address alone. Narrow ones open it over the list, in the address, so Back closes it.
 */
export function inboxSelection<T extends { id: string }>(param: string, items: () => T[]) {
	const wide = new MediaQuery('(min-width: 64rem)');
	const linked = $derived(page.url.searchParams.get(param) ?? '');
	let id = $state(untrack(() => linked));
	/** Keeps an answered item readable after it leaves the list. */
	let held = $state.raw<T | undefined>();
	let pushed = false;

	const listed = $derived(items().find((item) => item.id === id));
	const item = $derived(listed ?? (held?.id === id ? held : undefined));

	$effect.pre(() => {
		const next = linked;
		untrack(() => {
			if (next || !wide.current) id = next;
			if (!next) pushed = false;
		});
	});
	$effect.pre(() => {
		if (listed) held = listed;
	});
	// Pin the first one, so new activity never swaps the conversation being read.
	$effect.pre(() => {
		if (wide.current && !id) id = items()[0]?.id ?? '';
	});

	function address(next: string, replace: boolean) {
		const url = new URL(page.url.href);
		if (next) url.searchParams.set(param, next);
		else url.searchParams.delete(param);
		return goto(url, { replace, reset: false });
	}

	return {
		get id() {
			return id;
		},
		get item() {
			return item;
		},
		get wide() {
			return wide.current;
		},
		/** The open item with a change the list has not caught up with. */
		hold(item: T) {
			if (item.id === id || !id) held = item;
		},
		open(next: string, item?: T) {
			const replace = Boolean(id);
			if (item) held = item;
			if (id === next) return;
			id = next;
			if (wide.current) {
				if (linked) void address('', true);
				return;
			}
			pushed ||= !replace;
			void address(next, replace);
		},
		/** Starts over in another view, at the item its address names, if any. */
		reset() {
			held = undefined;
			id = linked;
		},
		/** Returns to the list. A wide window picks the first conversation again. */
		close() {
			id = '';
			if (!linked) return;
			if (pushed) history.back();
			else void address('', true);
		}
	};
}

interface UndoEntry {
	message: string;
	run: () => void;
}

/** Everything here can be taken back: one quiet notice at a time, and U keeps going further. */
export function inboxUndo() {
	let entries: UndoEntry[] = [];
	let notice = $state.raw<UndoEntry | undefined>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	function show(entry: UndoEntry | undefined) {
		clearTimeout(timer);
		notice = entry;
		if (entry) timer = setTimeout(() => (notice = undefined), 6000);
	}
	onDestroy(() => clearTimeout(timer));
	return {
		get message() {
			return notice?.message;
		},
		offer(message: string, run: () => void) {
			const entry = { message, run };
			entries = [...entries.slice(-19), entry];
			show(entry);
		},
		run() {
			const entry = entries.at(-1);
			if (!entry) return;
			entries = entries.slice(0, -1);
			show(undefined);
			entry.run();
		}
	};
}

/** The unread badges count down with the work instead of after the next refresh. */
export function adjustUnread(
	workspaceId: string,
	field: 'unread_comments' | 'unread_conversations',
	by: number
) {
	queryClient.setQueryData<InboxSummary>(inboxQueryKeys.summary(workspaceId), (summary) =>
		summary ? { ...summary, [field]: Math.max(0, summary[field] + by) } : summary
	);
}

/** After an item leaves: the one below it, or the one above when it was last. */
export function neighbour<T extends { id: string }>(
	items: readonly T[],
	id: string,
	waiting: (item: T) => boolean = () => true
): T | undefined {
	const index = items.findIndex((item) => item.id === id);
	return (
		items.slice(index + 1).find(waiting) ?? items.slice(0, Math.max(0, index)).findLast(waiting)
	);
}

/** The API sends Go's zero time for "never". */
export function hasTimestamp(value: string | undefined): value is string {
	return Boolean(value && !value.startsWith('0001-01-01'));
}

function rowElement(id: string) {
	return document.querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(id)}"]`);
}

export function focusRow(id: string) {
	const row = rowElement(id);
	row?.focus({ preventScroll: true });
	row?.scrollIntoView({ block: 'nearest' });
}

/** Whether the person is still working in the inbox. A row that went away leaves focus on the page. */
export function focusIsInInbox() {
	const focused = document.activeElement;
	if (!focused || focused === document.body) return true;
	return Boolean(focused.closest('[data-inbox-list], [data-inbox-conversation]'));
}

/**
 * Keyboard focus for a row an undo brings back. A list that was read again in between has let
 * the row go, so it takes the focus once it returns, unless the person moved on.
 */
export async function focusReturningRow(id: string, returned: Promise<unknown>) {
	await tick();
	focusRow(id);
	const left = document.activeElement;
	await returned;
	await tick();
	if (document.activeElement === left || document.activeElement === document.body) focusRow(id);
}

export function focusReply() {
	document.querySelector<HTMLTextAreaElement>('[data-inbox-reply]')?.focus();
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
