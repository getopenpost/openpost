import type { ThemeManifest, ThemeScheme } from '@openpost/ui/themes/contracts';

/** What the site tells an example, and what an example tells the site. Both are this origin. */
export type ToFrame =
	| { type: 'openpost-ui:wear'; theme: ThemeManifest; scheme: ThemeScheme }
	| { type: 'openpost-ui:open'; path: string };
export type FromFrame =
	| { type: 'openpost-ui:ready' }
	| { type: 'openpost-ui:scheme'; scheme: ThemeScheme }
	/** Someone followed a link to a page of the app that is not an example. */
	| { type: 'openpost-ui:elsewhere' };

const types = new Set(
	['wear', 'open', 'ready', 'scheme', 'elsewhere'].map((name) => `openpost-ui:${name}`)
);

export function readMessage<Message extends ToFrame | FromFrame>(
	event: MessageEvent,
	from: Window | null | undefined
): Message | undefined {
	if (event.origin !== location.origin || event.source !== from) return undefined;
	const type: unknown = event.data?.type;
	if (typeof type !== 'string' || !types.has(type)) return undefined;
	// SAFETY: The checks above leave only messages this site's own pages send, typed where they are sent.
	return event.data as Message;
}
