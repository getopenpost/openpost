import {
	accountFeaturesQueryOptions,
	workspaceAccountsQueryOptions
} from '@openpost/query-catalog';
import { tick } from 'svelte';
import { createQuery, type InfiniteData, type QueryKey } from '@tanstack/svelte-query';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { featureQueryAPI } from '#lib/query/features.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	type QueryMutationSession
} from '#lib/query/authorization-boundary.ts';

/** The Workspace's connected accounts and their feature switches, which every inbox filters and gates by. */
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

/** Platforms offered by the network filter: connected accounts plus any found in the loaded rows. */
export function knownPlatforms(
	rows: readonly { platform: string }[],
	accounts: readonly { platform: string }[]
) {
	return [...new Set([...rows, ...accounts].map((entry) => entry.platform))].sort();
}

/** The current time for relative labels, refreshed every 30 seconds while the component is mounted. */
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
				view.workspaceID === workspaceId() &&
				view.viewKey === viewKey() &&
				queryMutationSessionIsCurrent(view.session)
			);
		}
	};
}

export function updateInfinitePages<Page>(queryKey: QueryKey, updatePage: (page: Page) => Page) {
	queryClient.setQueryData<InfiniteData<Page, string>>(queryKey, (data) =>
		data ? { ...data, pages: data.pages.map(updatePage) } : data
	);
}

export type ScrollAnchor = { id: string; top: number };

/** The first row visible in `root`, identified by `attribute`, and where it sits on screen. */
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

/** Scrolls `root` so the anchored row returns to where it was before rows were added above it. */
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

/** Loads the next page while keeping the row the person was reading in place. */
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
