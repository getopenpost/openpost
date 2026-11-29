import { redirect } from '@sveltejs/kit';
import { resolveAppPath } from '$lib/app-path';

/**
 * URLs shaped like navigation labels (Posts, Ideas, Compose)
 * open the route that owns them, keeping the query (load functions cannot
 * read the hash).
 */
export const routeAliases = {
	'/posts': '/publications',
	'/ideas': '/ideate',
	'/compose': '/'
} as const;

export function redirectAlias(alias: keyof typeof routeAliases, url: URL): never {
	redirect(308, resolveAppPath(`${routeAliases[alias]}${url.search}`));
}
