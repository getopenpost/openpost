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
import { loudnessAnalysis } from '../audio/loudness-analysis.svelte';
import { setEnhanceVoice } from '../timeline/actions/voice-enhance';
import { loadNumberedWords, voiceClipIds } from '../transcript/speech-workflow.svelte';
import { summarizeIds } from './reply-summary';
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
			return {
				ok: true as const,
				...summarizeIds(result.itemIds, {
					listKey: 'itemIds',
					countKey: 'itemCount',
					sampleKey: 'itemSample',
					maxFull: 12,
					head: 5,
					tail: 3
				}),
				changed: true,
				notice
			};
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

/** The recording with the most room noise left, for an agent that cannot hear it. */
async function roomNoise(itemIds: readonly string[]) {
	const voices = await loudnessAnalysis.enhancedVoices(itemIds);
	const [worst] = voices
		.filter((voice) => voice.roomBefore !== null && voice.roomAfter !== null)
		.toSorted((left, right) => left.roomAfter! - right.roomAfter!);
	return (
		worst && {
			roomNoiseDbBelowVoice: {
				before: Math.round(worst.roomBefore!),
				after: Math.round(worst.roomAfter!)
			}
		}
	);
}

/** Enhance voice on the audio of the given clips (pass the audio targets the inspector shows). */
const enhanceVoiceCommand = defineEditorCommand({
	id: 'audio.enhanceVoice',
	label: m.video_editor_enhance_voice,
	scope: 'timeline',
	description:
		'Clean and level a voice in one step: lowers room noise but keeps the room, evens out sentences, softens sharp s sounds and clicks, brings it to -14 LUFS. scope timeline takes every clip with transcribed speech. Replies with the room noise measured before and after.',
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
		itemIds,
		scope: z.literal('timeline').optional(),
		enabled: z.boolean(),
		strength: z.number().min(0).max(1).optional().describe('Default 0.6')
	}),
	enabled: (_ctx, args) => args.scope === 'timeline' || needsSelection(args.itemIds),
	prepare: async ({ scope }) => {
		if (scope) await loadNumberedWords();
	},
	run: async (_ctx, args) => {
		const ids = args.scope && !args.itemIds ? voiceClipIds() : targets(args.itemIds);
		if (args.scope && ids.length === 0)
			return commandFailure('no-speech', m.video_editor_speech_reason_no_transcript());
		const result = setEnhanceVoice(ids, {
			enabled: args.enabled,
			strength: args.strength
		});
		if (result.status === 'applied' || result.status === 'removed') {
			return {
				ok: true as const,
				status: result.status,
				clips: result.itemIds.length,
				changed: true,
				...(args.enabled && (await roomNoise(result.itemIds)))
			};
		}
		if (result.status === 'unchanged')
			return {
				ok: true as const,
				status: result.status,
				changed: false,
				...(args.enabled && (await roomNoise(ids)))
			};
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
