import { expect, it } from 'vitest';
import {
	DEFAULT_EDITOR_SHORTCUTS,
	editorDeleteModeForEvent,
	eventMatchesShortcut,
	parseShortcutPreset,
	shortcutBindingFromEvent
} from './keyboard-shortcuts';

it('leaves composition, dead keys and AltGraph to text input', () => {
	expect(
		editorDeleteModeForEvent({ code: 'Backspace', isComposing: true }, DEFAULT_EDITOR_SHORTCUTS)
	).toBeNull();
	expect(shortcutBindingFromEvent({ code: 'KeyK', key: 'Process', ctrlKey: true })).toBeNull();
	expect(shortcutBindingFromEvent({ code: 'Quote', key: 'Dead' })).toBeNull();
	expect(
		eventMatchesShortcut(
			{ code: 'KeyL', ctrlKey: true, altKey: true, getModifierState: (key) => key === 'AltGraph' },
			'mod+alt+l'
		)
	).toBe(false);
});

it('matches physical keys on RTL layouts and space without a code', () => {
	expect(eventMatchesShortcut({ code: 'KeyS', key: 'س', metaKey: true }, 'mod+s')).toBe(true);
	expect(eventMatchesShortcut({ code: 'KeyS', key: 'س', ctrlKey: true }, 'mod+s')).toBe(true);
	expect(eventMatchesShortcut({ key: ' ' }, 'space')).toBe(true);
});

it('ignores inherited property names in shortcut presets', () => {
	expect(
		parseShortcutPreset({ overrides: { constructor: 'b', toString: 'c', MARK_IN: 'm' } })
	).toMatchObject({ overrides: { MARK_IN: 'm' }, ignoredCount: 2, importedCount: 1 });
});
