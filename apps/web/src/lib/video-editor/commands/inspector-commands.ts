/*
 * Inspector header and audio commands: copy and paste attributes, reset all,
 * the enable switch and Enhance voice. The inspector invokes them by id;
 * agents pass explicit item ids.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { editorSelection } from '../editor-selection.svelte';
import {
	copyItemAttributes,
	hasCopiedItemAttributes,
	pasteItemAttributes,
	resetItemAttributes,
	setItemsEnabled,
	type ItemAttributesResult
} from '../timeline/actions/item-attributes';
import { setEnhanceVoice } from '../timeline/actions/voice-enhance';
import { commandFailure, defineEditorCommand } from './types';

const itemIds = z.array(z.string().min(1)).optional();

function targets(ids: readonly string[] | undefined): readonly string[] {
	return ids ?? editorSelection.ids;
}

function needsSelection(ids: readonly string[] | undefined): true | string {
	return targets(ids).length > 0 || m.video_editor_command_reason_select_clip();
}

function attributesResult(result: ItemAttributesResult, notice?: string) {
	switch (result.status) {
		case 'changed':
			return { ok: true as const, itemIds: result.itemIds, changed: true, notice };
		case 'locked':
			return commandFailure('locked', m.video_editor_inspector_locked());
		case 'incompatible':
			return commandFailure('incompatible', m.video_editor_inspector_paste_incompatible(), {
				tone: 'info'
			});
		default:
			return commandFailure(result.status, result.status, { silent: true });
	}
}

const copyAttributesCommand = defineEditorCommand({
	id: 'clip.copyAttributes',
	agent: false,
	label: m.video_editor_inspector_copy_attributes,
	scope: 'timeline',
	args: z.object({ itemId: z.string().min(1).optional() }),
	enabled: (_ctx, args) =>
		(args.itemId ?? editorSelection.itemId) !== null || m.video_editor_command_reason_select_clip(),
	run: (_ctx, args) => {
		const id = args.itemId ?? editorSelection.itemId;
		return id && copyItemAttributes(id)
			? { ok: true as const }
			: commandFailure('missing', m.video_editor_command_reason_select_clip());
	}
});

const pasteAttributesCommand = defineEditorCommand({
	id: 'clip.pasteAttributes',
	agent: false,
	label: m.video_editor_inspector_paste_attributes,
	scope: 'timeline',
	args: z.object({ itemIds }),
	enabled: (_ctx, args) =>
		hasCopiedItemAttributes()
			? needsSelection(args.itemIds)
			: m.video_editor_command_reason_clipboard_empty(),
	run: (_ctx, args) =>
		attributesResult(
			pasteItemAttributes(targets(args.itemIds)),
			m.video_editor_inspector_attributes_pasted()
		)
});

const resetAttributesCommand = defineEditorCommand({
	id: 'clip.resetAttributes',
	label: m.common_reset_all,
	scope: 'timeline',
	description:
		'Reset visual, audio and keyframe attributes of itemIds back to defaults (crop, corner pin, blend mode, fades, audio chain, position/rotation/opacity/scale). Keeps media, duration, effects and size; later clips do not move.',
	keywords: ['clear', 'default', 'restore', 'reset'],
	args: z.object({ itemIds: itemIds.describe('Timeline item ids to reset') }),
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) => attributesResult(resetItemAttributes(targets(args.itemIds)))
});

const setEnabledCommand = defineEditorCommand({
	id: 'clip.setEnabled',
	label: m.video_editor_inspector_enable,
	scope: 'timeline',
	description:
		'Enable or disable itemIds and their linked companions (set includeLinked false to skip linked clips). Disabled clips keep their timeline slot without playing or exporting; later clips do not move.',
	keywords: ['mute', 'hide', 'disable', 'bypass', 'skip', 'deactivate', 'toggle', 'turn off'],
	args: z.object({
		itemIds: itemIds.describe('Clip ids to enable or disable'),
		enabled: z.boolean().describe('true to enable, false to disable'),
		includeLinked: z
			.boolean()
			.optional()
			.describe('Also enable or disable linked companions; default true')
	}),
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) =>
		attributesResult(setItemsEnabled(targets(args.itemIds), args.enabled, args.includeLinked))
});

/** Enhance voice on the audio of the given clips (pass the audio targets the inspector shows). */
const enhanceVoiceCommand = defineEditorCommand({
	id: 'audio.enhanceVoice',
	label: m.video_editor_enhance_voice,
	scope: 'timeline',
	description:
		'Turn Enhance voice on or off for audio or video itemIds with optional strength (0 to 1, default current or 0.6). Pass linked audio clip ids when audio is separate; later clips do not move.',
	keywords: [
		'speech',
		'vocal',
		'clarity',
		'clean voice',
		'enhance voice',
		'podcast',
		'dialogue',
		'sound',
		'audio'
	],
	args: z.object({
		itemIds: itemIds.describe('Audio or video clip ids to enhance'),
		enabled: z.boolean(),
		strength: z
			.number()
			.min(0)
			.max(1)
			.optional()
			.describe('Voice clarity strength 0 to 1; default 0.6')
	}),
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) => {
		const result = setEnhanceVoice(targets(args.itemIds), {
			enabled: args.enabled,
			strength: args.strength
		});
		if (result.status === 'applied' || result.status === 'removed') {
			return { ok: true as const, ...result, changed: true };
		}
		if (result.status === 'locked')
			return commandFailure('locked', m.video_editor_inspector_locked());
		return commandFailure(result.status, result.status, { silent: true });
	}
});

export const inspectorCommands = [
	copyAttributesCommand,
	pasteAttributesCommand,
	resetAttributesCommand,
	setEnabledCommand,
	enhanceVoiceCommand
];
