import type { ThemeManifest, ThemeScheme } from '@openpost/ui/themes/contracts';

/** What the site tells an example, and what an example tells the site. Both are this origin. */
export type ToFrame = { type: 'openpost-ui:wear'; theme: ThemeManifest; scheme: ThemeScheme };
export type FromFrame =
	| { type: 'openpost-ui:ready' }
	| { type: 'openpost-ui:scheme'; scheme: ThemeScheme }
	| { type: 'openpost-ui:path'; path: string };

const types = new Set(['wear', 'ready', 'scheme', 'path'].map((name) => `openpost-ui:${name}`));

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
