import { redirect } from '@sveltejs/kit';
import { resolveAppPath } from '#lib/app-path.ts';

export const prerender = false;
export const ssr = false;

/**
 * Quick Cut is now a preset of the Video Editor. A link to a saved Quick Cut
 * project stays here to convert it once; every other link opens the preset.
 */
export const load = ({ url }: { url: URL }) => {
	if (url.searchParams.get('project')) return {};
	const query = new URLSearchParams(url.searchParams);
	query.set('preset', 'quick-trim');
	redirect(308, resolveAppPath(`/video-editor/new?${query}`));
};
