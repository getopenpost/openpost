import { m } from '#lib/paraglide/messages.js';
import { shortcutBinding } from '#lib/shortcuts.ts';
import {
	IMAGE_EDITOR_COMMANDS,
	type ImageEditorCommandDescriptor,
	type ImageEditorCommandID
} from '#lib/image-editor/commands.ts';
import type { CommandPaletteItem, CommandProvider } from './palette-store.svelte';

/** What the Image Editor shell already knows about its commands. */
export interface ImageEditorPaletteContext {
	visible: (command: ImageEditorCommandDescriptor) => boolean;
	label: (id: ImageEditorCommandID) => string;
	enabled: (id: ImageEditorCommandID) => boolean;
	/** Why a disabled command cannot run. */
	reason: (id: ImageEditorCommandID) => string;
	run: (id: ImageEditorCommandID) => void;
}

export function imageEditorPaletteItem(
	command: ImageEditorCommandDescriptor,
	context: ImageEditorPaletteContext
): CommandPaletteItem {
	const enabled = context.enabled(command.id);
	const shortcut = command.shortcuts[0];
	return {
		id: `image-editor:${command.id}`,
		label: context.label(command.id),
		keywords: [command.id.replaceAll('_', ' ')],
		shortcut: shortcut ? shortcutBinding(shortcut) : undefined,
		disabled: !enabled,
		reason: enabled ? undefined : context.reason(command.id) || undefined,
		run: () => context.run(command.id)
	};
}

/** Palette provider for the open Image Editor design, read on every open. */
export function createImageEditorCommandProvider(
	context: ImageEditorPaletteContext
): CommandProvider {
	return () => [
		{
			id: 'image-editor',
			heading: m.editor_start_image_title(),
			items: IMAGE_EDITOR_COMMANDS.filter(context.visible).map((command) =>
				imageEditorPaletteItem(command, context)
			)
		}
	];
}
