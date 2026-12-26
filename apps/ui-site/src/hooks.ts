import type { Reroute } from '@sveltejs/kit/hooks';

/**
 * Inside an example frame the address is the app's own, such as `/analytics`, because the app
 * decides what to show from it. The frame sets the marker before it opens the first page.
 */
export const reroute: Reroute = ({ url }) => {
	if (typeof document === 'undefined') return;
	if (!('exampleFrame' in document.documentElement.dataset)) return;
	return url.pathname.startsWith('/frame') ? url.pathname : `/frame${url.pathname}`;
};
