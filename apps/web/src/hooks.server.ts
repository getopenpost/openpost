import type { Handle } from '@sveltejs/kit/hooks';
import { m } from '#lib/paraglide/messages.js';
import { getTextDirection } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';

function escapeText(text: string) {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
}

const handleParaglide: Handle = ({ event, resolve }) =>
	// The locale strategy does not use the URL, so the middleware's request is
	// the original one; SvelteKit 3 makes event.request read-only.
	paraglideMiddleware(event.request, ({ locale }) =>
		resolve(event, {
			transformPageChunk: ({ html }) =>
				html
					.replace('%paraglide.lang%', locale)
					.replace('%paraglide.dir%', getTextDirection(locale))
					.replace('%startup.title%', () => escapeText(m.app_error_title({}, { locale })))
					.replace('%startup.retry%', () => escapeText(m.common_retry({}, { locale })))
		})
	);

export const handle: Handle = handleParaglide;
