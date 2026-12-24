import { describe, expect, it } from 'vitest';
import { formatShortcut as formatIsolated, shortcutBinding } from './shortcuts';
import { IMAGE_EDITOR_COMMANDS, imageEditorShortcutLabel } from './image-editor/commands';

const strip = (value: string) => value.replace(/[\u2066\u2069]/g, '');
const formatShortcut = (binding: string, platform: string) =>
	strip(formatIsolated(binding, platform));

describe('formatShortcut', () => {
	it('uses Apple glyphs in Apple modifier order on macOS', () => {
		expect(formatShortcut('mod+shift+e', 'MacIntel')).toBe('⇧⌘E');
		expect(formatShortcut('shift+mod+z', 'MacIntel')).toBe('⇧⌘Z');
		expect(formatShortcut('alt+c', 'MacIntel')).toBe('⌥C');
		expect(formatShortcut('mod+comma', 'MacIntel')).toBe('⌘,');
		expect(formatShortcut('backspace', 'iPhone')).toBe('⌫');
		expect(formatShortcut('mod+enter', 'MacIntel')).toBe('⌘↩');
	});

	it('spells modifiers with plus signs elsewhere', () => {
		expect(formatShortcut('mod+shift+e', 'Win32')).toBe('Ctrl+Shift+E');
		expect(formatShortcut('alt+c', 'Linux x86_64')).toBe('Alt+C');
		expect(formatShortcut('backspace', 'Win32')).toBe('Backspace');
		expect(formatShortcut('mod+k', 'Win32')).toBe('Ctrl+K');
	});

	it('renders nothing for an unbound command', () => {
		expect(formatShortcut('', 'MacIntel')).toBe('');
	});
});

it('isolates shortcuts from the surrounding text direction', () => {
	expect(formatIsolated('mod+k', 'MacIntel')).toBe('\u2066⌘K\u2069');
});

describe('Image Editor shortcut labels', () => {
	const command = (id: string) => {
		const found = IMAGE_EDITOR_COMMANDS.find((candidate) => candidate.id === id);
		if (!found) throw new Error(`missing command ${id}`);
		return found;
	};

	it('share the app format and show only the first binding', () => {
		expect(strip(imageEditorShortcutLabel(command('save'), 'MacIntel'))).toBe('⌘S');
		expect(strip(imageEditorShortcutLabel(command('save'), 'Win32'))).toBe('Ctrl+S');
		expect(strip(imageEditorShortcutLabel(command('delete'), 'MacIntel'))).toBe('⌫');
		expect(strip(imageEditorShortcutLabel(command('tool_pencil'), 'Win32'))).toBe('B');
		expect(strip(imageEditorShortcutLabel(command('zoom_in'), 'MacIntel'))).toBe('⌘+');
		expect(strip(imageEditorShortcutLabel(command('zoom_in'), 'Win32'))).toBe('Ctrl++');
	});

	it('builds bindings from structured shortcuts', () => {
		expect(shortcutBinding({ key: 'g', primary: true, shift: true })).toBe('mod+shift+g');
	});
});
