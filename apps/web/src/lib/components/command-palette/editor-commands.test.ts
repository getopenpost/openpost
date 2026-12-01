import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_EDITOR_SHORTCUTS } from '@openpost/editor-shared/settings';
import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
import { IMAGE_EDITOR_COMMANDS } from '#lib/image-editor/commands.ts';
import { editorCommandBinding, editorCommandPaletteItem } from './video-editor-commands';
import { imageEditorPaletteItem } from './image-editor-commands';

const bindings = { ...DEFAULT_EDITOR_SHORTCUTS, SAVE: 'mod+s', SPLIT_AT_PLAYHEAD: '' };

function command(
	overrides: Parameters<typeof defineEditorCommand>[0] extends infer C ? Partial<C> : never
) {
	return defineEditorCommand({
		id: 'test.run',
		label: () => 'Test',
		scope: 'global',
		args: z.object({}),
		run: () => ({ ok: true }),
		...overrides
	});
}

describe('Video Editor palette items', () => {
	it('shows the label, the user binding and runs by id', () => {
		const invoked: string[] = [];
		const item = editorCommandPaletteItem(
			command({ id: 'project.save', label: () => 'Save', shortcuts: ['SAVE'] }),
			{ bindings, invoke: (id) => void invoked.push(id) }
		);
		expect(item).toMatchObject({
			id: 'video-editor:project.save',
			label: 'Save',
			shortcut: 'mod+s'
		});
		item?.run();
		expect(invoked).toEqual(['project.save']);
	});

	it('falls back past unbound shortcuts to a fixed key', () => {
		expect(
			editorCommandBinding({ shortcuts: ['SPLIT_AT_PLAYHEAD'], keys: ['escape'] }, bindings)
		).toBe('escape');
		expect(editorCommandBinding({ shortcuts: ['SPLIT_AT_PLAYHEAD'] }, bindings)).toBeUndefined();
	});

	it('keeps a disabled command visible with its reason', () => {
		const item = editorCommandPaletteItem(command({ enabled: () => 'Select a clip first' }), {
			bindings,
			invoke: () => undefined
		});
		expect(item).toMatchObject({ disabled: true, reason: 'Select a clip first' });
	});

	it('skips commands that need arguments, repeat on held keys or are keyboard gestures', () => {
		const options = { bindings, invoke: () => undefined };
		const needsArgs = command({ args: z.object({ itemId: z.string().min(1) }) });
		expect(editorCommandPaletteItem(needsArgs, options)).toBeNull();
		expect(editorCommandPaletteItem(command({ repeat: true }), options)).toBeNull();
		expect(editorCommandPaletteItem(command({ args: undefined }), options)).toBeNull();
		expect(
			editorCommandPaletteItem(command({ args: undefined, shortcuts: ['SAVE'] }), options)
		).not.toBeNull();
	});
});

describe('Image Editor palette items', () => {
	const save = IMAGE_EDITOR_COMMANDS.find((candidate) => candidate.id === 'save')!;
	const context = (enabled: boolean, ran: string[] = []) => ({
		visible: () => true,
		label: (id: string) => `label ${id}`,
		enabled: () => enabled,
		reason: () => 'Nothing to save',
		run: (id: string) => void ran.push(id)
	});

	it('maps the descriptor shortcut, label and run to the shell functions', () => {
		const ran: string[] = [];
		const item = imageEditorPaletteItem(save, context(true, ran));
		expect(item).toMatchObject({
			id: 'image-editor:save',
			label: 'label save',
			shortcut: 'mod+s',
			disabled: false,
			reason: undefined
		});
		item.run();
		expect(ran).toEqual(['save']);
	});

	it('carries the shell reason when a command is disabled', () => {
		expect(imageEditorPaletteItem(save, context(false))).toMatchObject({
			disabled: true,
			reason: 'Nothing to save'
		});
	});
});
