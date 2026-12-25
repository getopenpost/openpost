import { afterEach, expect, it } from 'vitest';
import { agentArgumentSchema } from '../argument-schema';
import { agentCommandEntries } from '../command-catalog';
import { imageActions } from '#lib/image-editor/actions/registry.ts';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { cutCommands } from '#lib/video-editor/commands/cut-commands.ts';
import { inspectorCommands } from '#lib/video-editor/commands/inspector-commands.ts';
import { keyframeCommands } from '#lib/video-editor/commands/keyframe-commands.ts';
import { lookCommands } from '#lib/video-editor/commands/look-commands.ts';
import { projectCommands } from '#lib/video-editor/commands/project-commands.ts';
import { speechCommands } from '#lib/video-editor/commands/speech-commands.ts';
import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
import {
	CHOSEN_COMMANDS,
	commandsForSelection,
	listedCommands,
	type ChatCommand
} from './listed-commands';

let unregister: (() => void) | undefined;
afterEach(() => unregister?.());

function video(): ChatCommand[] {
	unregister = editorCommands.register([
		...timelineCommands,
		...cutCommands,
		...speechCommands,
		...inspectorCommands,
		...keyframeCommands,
		...projectCommands,
		...lookCommands
	]);
	return agentCommandEntries().map(({ id, label, description, exclusive, args_schema }) => ({
		id,
		about: description ?? label,
		exclusive,
		args: args_schema
	}));
}

const image = (): ChatCommand[] =>
	imageActions.map(({ id, description, args }) => ({
		id,
		about: description,
		args: agentArgumentSchema(args)
	}));

it.each([
	['video', video],
	['image', image]
] as const)('lists only commands the %s editor has, in a small text', (kind, load) => {
	const commands = load();
	const known = new Set(commands.map(({ id }) => id));
	expect(CHOSEN_COMMANDS[kind].filter((id) => !known.has(id))).toEqual([]);
	// Every request carries this text.
	const text = listedCommands(kind, commands);
	expect(text.length).toBeLessThan(14_000);
	if (process.env.EDITOR_CHAT_SIZES)
		console.log(
			kind,
			'listed',
			text.length,
			...(['text', 'picture', 'video', 'audio', 'shape'] as const).map(
				(selected) => `${selected} ${commandsForSelection(kind, selected, commands).length}`
			)
		);
});

it('writes a command as one line a model can call from', () => {
	const text = listedCommands('image', [
		{
			id: 'layer.delete',
			about: 'Delete layers. Example args: {"layer_ids":["a"]}',
			args: {
				type: 'object',
				properties: {
					layer_ids: { type: 'array', items: { type: 'string' } },
					scale: { type: 'number', minimum: 0, maximum: 2 },
					edge: { enum: ['left', 'right'] }
				},
				required: ['layer_ids']
			}
		}
	]);
	expect(text).toBe(
		'layer.delete: Delete layers. {layer_ids: string[], scale?: number 0..2, edge?: "left"|"right"}'
	);
});
