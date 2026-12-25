import type { EditorShortcutBindingMap } from '@openpost/editor-shared/settings';
import { m } from '#lib/paraglide/messages.js';
import type { EditorCommandRegistry } from '#lib/video-editor/commands/registry.ts';
import type { EditorCommand, EditorCommandResult } from '#lib/video-editor/commands/types.ts';
import type { CommandPaletteItem, CommandProvider } from './palette-store.svelte';

// oxlint-disable-next-line typescript/no-explicit-any -- the registry stores heterogeneous commands
type AnyEditorCommand = EditorCommand<any, EditorCommandResult>;

/** What a command found in the menu acts on. */
interface PaletteTarget {
	itemId?: string;
}

type EditorCommandSource = Pick<EditorCommandRegistry, 'ambientCommands' | 'invoke'>;

/**
 * The binding to display for a command: its first rebindable shortcut that has
 * a key, else its first fixed key.
 */
export function editorCommandBinding(
	command: Pick<AnyEditorCommand, 'shortcuts' | 'keys'>,
	bindings: EditorShortcutBindingMap
): string | undefined {
	for (const id of command.shortcuts ?? []) if (bindings[id]) return bindings[id];
	return command.keys?.[0];
}

/**
 * Maps a registry command to a palette item, or `null` when it cannot run from
 * a list: it needs more than the selected clip, repeats while a key is held
 * (nudges, zoom), or is a schema-less gesture with no shortcut to find it by.
 */
export function editorCommandPaletteItem(
	command: AnyEditorCommand,
	options: {
		bindings: EditorShortcutBindingMap;
		selectedItemId: string | null;
		invoke: (id: string, args: PaletteTarget) => void;
	}
): CommandPaletteItem | null {
	if (command.repeat || command.palette === false) return null;
	let enabled: true | string = true;
	let args: PaletteTarget = {};
	if (command.args) {
		let parsed = command.args.safeParse(args);
		if (!parsed.success) {
			if (!command.palette) return null;
			args = { itemId: options.selectedItemId ?? undefined };
			parsed = command.args.safeParse(args);
		}
		enabled = parsed.success
			? (command.enabled?.({ source: 'menu' }, parsed.data) ?? true)
			: m.video_editor_command_reason_select_clip();
	} else {
		if (!command.shortcuts?.length) return null;
		enabled = command.enabled?.({ source: 'menu' }, {}) ?? true;
	}
	return {
		id: `video-editor:${command.id}`,
		label: command.label(),
		keywords: [command.id, ...(command.keywords ?? [])],
		shortcut: editorCommandBinding(command, options.bindings),
		disabled: enabled !== true,
		reason: enabled === true ? undefined : enabled,
		run: () => options.invoke(command.id, args)
	};
}

/** Palette provider for the open Video Editor project, read on every open. */
export function createVideoEditorCommandProvider(
	registry: EditorCommandSource,
	bindings: () => EditorShortcutBindingMap,
	selectedItemId: () => string | null
): CommandProvider {
	return () => {
		const current = bindings();
		const items = registry.ambientCommands().flatMap((command) => {
			const item = editorCommandPaletteItem(command, {
				bindings: current,
				selectedItemId: selectedItemId(),
				invoke: (id, args) => void registry.invoke(id, args)
			});
			return item ? [item] : [];
		});
		return [{ id: 'video-editor', heading: m.editor_start_video_title(), items }];
	};
}
