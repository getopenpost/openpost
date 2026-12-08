import type { Handle } from '@sveltejs/kit/hooks';

const modulePreload = /<link href="[^"]+" rel="modulepreload">/g;

// Every page sets its text in Geist. Preloading the Latin file lets the first paint use it
// instead of swapping from the fallback once the stylesheet has been parsed.
const preload = ({ type, path }: { type: string; path: string }) =>
	type === 'js' || type === 'css' || (type === 'font' && path.includes('geist-latin-wght-normal'));

export const handle: Handle = ({ event, resolve }) => {
	if (event.url.pathname !== '/') return resolve(event, { preload });
	return resolve(event, {
		preload,
		transformPageChunk: ({ html }) => html.replace(modulePreload, '')
	});
};
