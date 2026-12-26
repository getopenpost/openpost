import { m } from '#lib/paraglide/messages.js';
import { queryOptions } from '@tanstack/svelte-query';
import {
	availableThemeQueryOptions,
	availableThemesQueryOptions,
	builtInThemesQueryOptions,
	openPostWorkspaceKey,
	organizationThemeQueryOptions,
	organizationThemesQueryOptions,
	organizationThemesInfiniteQueryOptions,
	resolvedThemeQueryOptions,
	themeSettingsQueryOptions,
	type ResolvedThemeScheme,
	type ThemeQueryAPI
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET, queryTransportRequest } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

/**
 * Web transport for the shared themes domain. Every read is a cache-safe
 * GET routed through the central query transport; writes stay on the
 * caller and reconcile the cache through themeMutationCachePlan.
 */
interface ThemeLibraryQuery {
	organization_id: string;
	cursor?: string;
}

interface AvailableThemeQuery {
	workspace_id: string;
	limit: 100;
	cursor?: string;
}

function themeLibraryQuery(organizationId: string, cursor: string): ThemeLibraryQuery {
	const query: ThemeLibraryQuery = {
		organization_id: organizationId
	};
	if (cursor) query.cursor = cursor;
	return query;
}

function availableThemeQuery(workspaceId: string, cursor: string): AvailableThemeQuery {
	const query: AvailableThemeQuery = { workspace_id: workspaceId, limit: 100 };
	if (cursor) query.cursor = cursor;
	return query;
}

export function createThemeQueryAPI(transport: QueryTransport = client): ThemeQueryAPI {
	return {
		async listBuiltInThemes(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_themes(),
				request: (requestSignal) => transport.GET('/themes/built-ins', { signal: requestSignal })
			});
			return data ?? [];
		},
		async listOrganizationThemes(workspaceId, organizationId, cursor, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_themes(),
				request: (requestSignal) =>
					transport.GET('/themes', {
						params: {
							query: themeLibraryQuery(organizationId, cursor)
						},
						signal: requestSignal
					})
			});
			return data ?? { items: [], next_cursor: null };
		},
		async getOrganizationTheme(workspaceId, organizationId, themeId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_themes(),
				request: (requestSignal) =>
					transport.GET('/themes/{id}', {
						params: { path: { id: themeId }, query: { organization_id: organizationId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listAvailableThemes(workspaceId, signal) {
			const items = [];
			const visitedCursors = new Set<string>();
			let cursor = '';
			do {
				const { data } = await queryGET({
					signal,
					fallback: m.load_failed_themes(),
					request: (requestSignal) =>
						transport.GET('/themes/available', {
							params: { query: availableThemeQuery(workspaceId, cursor) },
							signal: requestSignal
						})
				});
				const page = data ?? { items: [], next_cursor: null };
				items.push(...page.items);
				const nextCursor = page.next_cursor?.trim() ?? '';
				if (nextCursor && visitedCursors.has(nextCursor)) {
					throw new Error('Unable to load available themes: pagination cursor repeated');
				}
				if (nextCursor) visitedCursors.add(nextCursor);
				cursor = nextCursor;
			} while (cursor);
			return { items, next_cursor: '' };
		},
		async getAvailableCustomTheme(workspaceId, themeId, revision, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_themes(),
				request: (requestSignal) =>
					transport.GET('/themes/available/{id}', {
						params: {
							path: { id: themeId },
							query: { workspace_id: workspaceId, revision }
						},
						signal: requestSignal
					})
			});
			return data;
		},
		async resolveTheme(workspaceId, scheme, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_themes(),
				request: (requestSignal) =>
					transport.GET('/themes/resolved', {
						params: { query: { workspace_id: workspaceId, scheme } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getThemeSettings(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_themes(),
				request: (requestSignal) =>
					transport.GET('/theme-settings', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const themeQueryAPI = createThemeQueryAPI(client);

export function themeBuiltInThemesOptions() {
	return builtInThemesQueryOptions(themeQueryAPI);
}
export function themeOrganizationThemesOptions(
	workspaceID: string,
	organizationID: string,
	cursor = ''
) {
	return organizationThemesQueryOptions(themeQueryAPI, workspaceID, organizationID, cursor);
}
export function themeOrganizationThemeOptions(
	workspaceID: string,
	organizationID: string,
	themeID: string
) {
	return organizationThemeQueryOptions(themeQueryAPI, workspaceID, organizationID, themeID);
}
export function themeAvailableThemesOptions(workspaceID: string) {
	return availableThemesQueryOptions(themeQueryAPI, workspaceID);
}
export function themeAvailableThemeOptions(workspaceID: string, themeID: string, revision: number) {
	return availableThemeQueryOptions(themeQueryAPI, workspaceID, themeID, revision);
}
export function themeResolvedOptions(workspaceID: string, scheme: ResolvedThemeScheme) {
	return resolvedThemeQueryOptions(themeQueryAPI, workspaceID, scheme);
}
/**
 * The fonts and pictures an organization already holds, by id, to show a theme before it is saved.
 * One that cannot be read is left out: a preview without its font is still a preview.
 */
export function themeResourceFilesOptions(
	workspaceID: string,
	organizationID: string,
	ids: string[]
) {
	return queryOptions({
		queryKey: openPostWorkspaceKey(workspaceID, 'themes', 'files', { organizationID, ids }),
		queryFn: async ({ signal }) => {
			const files = await Promise.all(
				ids.map(async (id) => {
					const { data } = await queryTransportRequest(signal, (requestSignal) =>
						client.GET('/theme-assets/{id}/content', {
							params: { path: { id }, query: { organization_id: organizationID } },
							parseAs: 'blob',
							signal: requestSignal
						})
					);
					return data ? ([[id, data]] as const) : [];
				})
			);
			return new Map(files.flat());
		},
		// A file never changes under its id.
		staleTime: Infinity
	});
}

export function themeSettingsOptions(workspaceID: string) {
	return themeSettingsQueryOptions(themeQueryAPI, workspaceID);
}

export function themeOrganizationThemesInfiniteOptions(
	workspaceID: string,
	organizationID: string
) {
	return organizationThemesInfiniteQueryOptions(themeQueryAPI, workspaceID, organizationID);
}
