import { createInfiniteQuery } from '@tanstack/svelte-query';
import type { components } from '#lib/api/types.js';
import { themeOrganizationThemesInfiniteOptions } from '#lib/query/themes.ts';
import type { ThemeScope } from './theme-actions';

/**
 * Every theme an organization made, drafts included. All pages are read, because a name has to be
 * compared with every other one and a default has to be named wherever it sits in the list.
 */
export function organizationThemes(scope: () => ThemeScope, enabled: () => boolean) {
	const query = createInfiniteQuery(() => {
		const { workspaceID, organizationID } = scope();
		return {
			...themeOrganizationThemesInfiniteOptions(workspaceID, organizationID),
			enabled: Boolean(workspaceID && organizationID && enabled())
		};
	});
	$effect(() => {
		if (query.hasNextPage && !query.isFetchingNextPage && !query.isError)
			void query.fetchNextPage();
	});
	const items: components['schemas']['ThemeSummary'][] = $derived(
		query.data?.pages.flatMap((page) => page.items) ?? []
	);
	return {
		get items() {
			return items;
		},
		get loading() {
			return query.isPending || query.hasNextPage;
		},
		get failed() {
			return query.isError;
		},
		retry: () => void query.refetch()
	};
}
