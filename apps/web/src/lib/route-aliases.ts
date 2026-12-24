import { redirect } from '@sveltejs/kit';
import { resolveAppPath } from '#lib/app-path.ts';

/**
 * URLs shaped like navigation labels (Posts, Compose), and the address Ideas
 * had in links that notifications already saved, open the route that owns them, keeping the query (load functions cannot
 * read the hash).
 */
const routeAliases = {
	'/posts': '/publications',
	'/ideate': '/ideas',
	'/compose': '/'
} as const;

export function redirectAlias(alias: keyof typeof routeAliases, url: URL): never {
	redirect(308, resolveAppPath(`${routeAliases[alias]}${url.search}`));
}
