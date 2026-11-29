/**
 * One shortcut display format for every menu, tooltip and help surface:
 * ⌘ ⌥ ⇧ glyphs on macOS and iOS (`⇧⌘K`), `Ctrl+Shift+K` elsewhere. Bindings
 * use the editor grammar (`mod+shift+k`, `alt+c`, `backspace`).
 */
import { formatShortcutBinding, isApplePlatform } from '@openpost/editor-shared/settings';

export { isApplePlatform };

/**
 * The result is wrapped in Unicode left-to-right isolates so `⌘K` never
 * reorders to `K⌘` inside right-to-left text such as Arabic tooltips.
 */
export function formatShortcut(binding: string, platform?: string): string {
	return binding ? `\u2066${formatShortcutBinding(binding, platform)}\u2069` : '';
}

/** Binding for a structured shortcut such as an Image Editor command descriptor. */
export function shortcutBinding(shortcut: {
	key: string;
	primary?: boolean;
	alt?: boolean;
	shift?: boolean;
}): string {
	return [
		shortcut.primary ? 'mod' : '',
		shortcut.alt ? 'alt' : '',
		shortcut.shift ? 'shift' : '',
		shortcut.key
	]
		.filter(Boolean)
		.join('+');
}
