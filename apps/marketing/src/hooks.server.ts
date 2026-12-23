import type { Handle } from '@sveltejs/kit/hooks';

const modulePreload = /<link href="([^"]+)" rel="modulepreload">\s*/g;

/**
 * The home page announces its scripts once the coast has arrived. In the head they would take the
 * connection from the words and the picture; left out, each one waits for the one that imports it.
 */
const announceScripts = (paths: string[]) => `<script>
	{
		const announce = () => {
			for (const href of ${JSON.stringify(paths)}) {
				const link = document.createElement('link');
				link.rel = 'modulepreload';
				link.href = href;
				document.head.append(link);
			}
		};
		const coast = document.querySelector('img[fetchpriority="high"]');
		if (!coast || coast.complete) announce();
		else for (const type of ['load', 'error']) coast.addEventListener(type, announce, { once: true });
	}
</script>`;

// Every page sets its text in Geist. Preloading the Latin file lets the first paint use it
// instead of swapping from the fallback once the stylesheet has been parsed.
const preload = ({ type, path }: { type: string; path: string }) =>
	type === 'js' || type === 'css' || (type === 'font' && path.includes('geist-latin-wght-normal'));

export const handle: Handle = ({ event, resolve }) => {
	if (event.url.pathname !== '/') return resolve(event, { preload });
	return resolve(event, {
		preload,
		transformPageChunk: ({ html }) => {
			const paths = [...html.matchAll(modulePreload)].map(([, path]) => path);
			if (!paths.length) return html;
			return html
				.replace(modulePreload, '')
				.replace('</body>', () => `${announceScripts(paths)}</body>`);
		}
	});
};
