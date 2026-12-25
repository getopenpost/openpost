/*
 * Colour matching and automatic exposure/white-balance commands shared by the
 * Color page, timeline context menu, and AI agents (MCP `video_edit`).
 */

import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isColorGradeTargetEditable } from '../effects/color-targets';
import { cameraPieceAt, groupOf } from '../multicam/multicam-actions';
import type { TimelineItem } from '../project/types';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandFailure, defineEditorCommand } from './types';

const itemIds = z.array(z.string().min(1)).min(1).max(200);
const frameSchema = z.number().int().nonnegative();

const referenceSchema = z.union([
	z.string().min(1),
	z.object({
		itemId: z.string().min(1),
		frame: frameSchema.optional()
	})
]);

/** Loaded on first use: it decodes video. */
const actions = () => import('../effects/color-match-action');

function failure({ code, message }: { code: string; message: string }) {
	switch (code) {
		case 'locked':
			return commandFailure(code, m.video_editor_inspector_locked());
		case 'no-targets':
			return commandFailure(code, m.video_editor_color_match_need_reference());
		case 'no-frames':
			return commandFailure(code, m.video_editor_color_sample_unavailable());
		default:
			return commandFailure(code, message);
	}
}

interface ResolvedReference {
	itemId: string;
	frame?: number;
}

function resolveReference(
	reference: z.infer<typeof referenceSchema>,
	topLevelFrame?: number
): ResolvedReference {
	if (typeof reference === 'string') {
		return { itemId: reference, frame: topLevelFrame };
	}
	return { itemId: reference.itemId, frame: reference.frame ?? topLevelFrame };
}

function editableVisualItems(ids: readonly string[], excludeId?: string): true | string {
	let usable = 0;
	for (const id of ids) {
		if (id === excludeId) continue;
		const item: TimelineItem | undefined = timelineStore.itemById.get(id);
		if (!item || item.type === 'audio') return m.video_editor_command_reason_select_clip();
		if (!isColorGradeTargetEditable(item, timelineStore.tracks))
			return m.video_editor_inspector_locked();
		usable++;
	}
	return usable > 0 ? true : m.video_editor_command_reason_select_clip();
}

export const matchColorCommand = defineEditorCommand({
	id: 'color.match',
	label: m.video_editor_color_match,
	scope: 'timeline',
	description:
		'Match exposure, white balance, contrast and saturation of clips to a reference clip or frame in linear space. Groups clips by source media and writes editable Primaries in one undo step.',
	keywords: [
		'color',
		'colour',
		'match',
		'camera',
		'grade',
		'exposure',
		'white balance',
		'shot match'
	],
	args: z.object({
		itemIds,
		reference: referenceSchema,
		frame: frameSchema.optional(),
		strength: z.number().min(0).max(1).optional()
	}),
	enabled: (_ctx, args) => {
		const ref = resolveReference(args.reference, args.frame);
		const refItem = timelineStore.itemById.get(ref.itemId);
		if (!refItem || refItem.type === 'audio') return m.video_editor_command_reason_select_clip();
		return editableVisualItems(args.itemIds, ref.itemId);
	},
	run: async (_ctx, args) => {
		const ref = resolveReference(args.reference, args.frame);
		const { matchClipsColor } = await actions();
		const result = await matchClipsColor({
			itemIds: args.itemIds,
			referenceItemId: ref.itemId,
			referenceFrame: ref.frame,
			strength: args.strength
		});
		if (!result.ok) return failure(result);
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			notice: m.video_editor_color_match_applied(),
			referenceItemId: result.referenceItemId,
			referenceFrame: result.referenceFrame,
			strength: result.strength,
			itemIds: result.itemIds,
			groups: result.groups
		};
	},
	exclusive: true
});

export const autoColorCommand = defineEditorCommand({
	id: 'color.auto',
	label: m.video_editor_color_tool_auto_balance,
	scope: 'timeline',
	description:
		'Auto-balance exposure and white balance on one or many clips in linear working space, ignoring clipped pixels and preferring neutral or skin tones. Writes editable Primaries in one undo step.',
	keywords: [
		'color',
		'colour',
		'auto',
		'balance',
		'exposure',
		'white balance',
		'temperature',
		'tint'
	],
	args: z.object({
		itemIds,
		exposure: z.boolean().optional(),
		whiteBalance: z.boolean().optional(),
		strength: z.number().min(0).max(1).optional()
	}),
	enabled: (_ctx, args) => editableVisualItems(args.itemIds),
	run: async (_ctx, args) => {
		const { autoBalanceClipsColor } = await actions();
		const result = await autoBalanceClipsColor({
			itemIds: args.itemIds,
			exposure: args.exposure,
			whiteBalance: args.whiteBalance,
			strength: args.strength
		});
		if (!result.ok) return failure(result);
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			notice: m.video_editor_color_auto_applied(),
			strength: result.strength,
			itemIds: result.itemIds,
			groups: result.groups
		};
	},
	exclusive: true
});

export const matchCameraGroupCommand = defineEditorCommand({
	id: 'multicam.matchColors',
	label: m.video_editor_color_match,
	scope: 'timeline',
	description:
		'Match exposure, white balance, contrast and saturation of every other angle in a multicam group and all pieces already cut from them to the active camera or referenceAngle in one undo step.',
	keywords: ['multicam', 'camera', 'angles', 'color', 'colour', 'match', 'grade', 'balance'],
	enabled: (_ctx, { itemId }) =>
		groupOf(itemId ? timelineStore.itemById.get(itemId) : cameraPieceAt(timelineStore.currentFrame))
			? true
			: m.video_editor_command_reason_select_clip(),
	args: z.object({
		itemId: z.string().min(1).optional(),
		referenceAngle: z
			.union([z.number().int().min(1).max(99), z.string().min(1).max(200)])
			.optional(),
		strength: z.number().min(0).max(1).optional()
	}),
	run: async (_ctx, args) => {
		const { matchCameraGroupColors } = await actions();
		const result = await matchCameraGroupColors({
			itemId: args.itemId,
			referenceAngle: args.referenceAngle,
			strength: args.strength
		});
		if (!result.ok) return failure(result);
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			notice: m.video_editor_multicam_matched({ name: result.referenceName }),
			referenceItemId: result.referenceItemId,
			strength: result.strength,
			itemIds: result.itemIds,
			groups: result.groups
		};
	},
	exclusive: true
});

export const colorMatchCommands = [matchColorCommand, autoColorCommand, matchCameraGroupCommand];
