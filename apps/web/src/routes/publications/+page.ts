import { redirect } from '@sveltejs/kit';
import { resolveAppPath } from '#lib/app-path.ts';

export const prerender = false;

/** Emails sent before posts had their own page link here with `?publication=<id>`. */
export const load = ({ url }: { url: URL }) => {
	const publicationID = url.searchParams.get('publication');
	if (!publicationID) return;
	const query = new URLSearchParams(url.searchParams);
	query.delete('publication');
	const search = query.size > 0 ? `?${query}` : '';
	redirect(308, resolveAppPath(`/publications/${encodeURIComponent(publicationID)}${search}`));
};
