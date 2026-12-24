/**
 * One shortcut display format for every menu, tooltip and help surface:
 * ⌘ ⌥ ⇧ glyphs on macOS and iOS (`⇧⌘K`), `Ctrl+Shift+K` elsewhere. Bindings
 * use the editor grammar (`mod+shift+k`, `alt+c`, `backspace`).
 */
import {
	eventMatchesShortcut,
	formatShortcutBinding,
	isApplePlatform
} from '@openpost/editor-shared/settings';

export { isApplePlatform };

/**
 * Send feedback from anywhere, while typing too. `mod+shift+f` belongs to the
 * Video Editor's scene browser.
 */
export const FEEDBACK_SHORTCUT = 'mod+alt+f';

export function isFeedbackShortcut(event: KeyboardEvent) {
	return !event.repeat && !event.isComposing && eventMatchesShortcut(event, FEEDBACK_SHORTCUT);
}

/** Write down a thought from anywhere in the app. */
export const QUICK_NOTE_SHORTCUT = 'mod+alt+n';

export function isQuickNoteShortcut(event: KeyboardEvent) {
	return !event.repeat && !event.isComposing && eventMatchesShortcut(event, QUICK_NOTE_SHORTCUT);
}

/** Say it instead: in the text field on the page, or in a new note. */
export const VOICE_NOTE_SHORTCUT = 'mod+alt+v';

export function isVoiceNoteShortcut(event: KeyboardEvent) {
	return !event.repeat && !event.isComposing && eventMatchesShortcut(event, VOICE_NOTE_SHORTCUT);
}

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
		// "+" separates the keys of a binding, so the key itself goes by name.
		shortcut.key === '+' ? 'plus' : shortcut.key
	]
		.filter(Boolean)
		.join('+');
}
