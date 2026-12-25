/*
 * Colour matching and automatic exposure/white-balance commands shared by the
 * Color page, timeline context menu, and AI agents (MCP `video_edit`).
 */

import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import {
	autoBalanceClipsColor,
	matchCameraGroupColors,
	matchClipsColor
} from '../effects/color-match-action';
import { isColorGradeTargetEditable } from '../effects/color-targets';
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
		'Match the exposure, white balance, contrast and saturation of one or many clips to a reference clip (or a chosen timeline frame of it). Pass itemIds, reference (an item id or { itemId, frame }), optional frame, and optional strength (0 to 1, default 1). Clips sharing the same source media are grouped so one camera gets one correction, written as ordinary Primaries adjustments on the Color page in one undo step.',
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
		const result = await matchClipsColor({
			itemIds: args.itemIds,
			referenceItemId: ref.itemId,
			referenceFrame: ref.frame,
			strength: args.strength
		});
		if (!result.ok) {
			return commandFailure(result.code, result.message);
		}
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
		'Auto-balance exposure and white balance on one or many clips in linear working space, ignoring clipped pixels and preferring neutral and skin areas when clear. Writes ordinary Primaries adjustments (exposure, temperature, tint) on the Color page in one undo step. Optional flags: exposure (default true), whiteBalance (default true), strength (0 to 1, default 1).',
	args: z.object({
		itemIds,
		exposure: z.boolean().optional(),
		whiteBalance: z.boolean().optional(),
		strength: z.number().min(0).max(1).optional()
	}),
	enabled: (_ctx, args) => editableVisualItems(args.itemIds),
	run: async (_ctx, args) => {
		const result = await autoBalanceClipsColor({
			itemIds: args.itemIds,
			exposure: args.exposure,
			whiteBalance: args.whiteBalance,
			strength: args.strength
		});
		if (!result.ok) {
			return commandFailure(result.code, result.message);
		}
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
		'Match the exposure, white balance, contrast and saturation of every other camera angle in a camera group (and all timeline pieces already cut from them) to the active camera or a chosen referenceAngle, in one undo step.',
	args: z.object({
		itemId: z.string().min(1).optional(),
		referenceAngle: z
			.union([z.number().int().min(1).max(99), z.string().min(1).max(200)])
			.optional(),
		strength: z.number().min(0).max(1).optional()
	}),
	run: async (_ctx, args) => {
		const result = await matchCameraGroupColors({
			itemId: args.itemId,
			referenceAngle: args.referenceAngle,
			strength: args.strength
		});
		if (!result.ok) {
			return commandFailure(result.code, result.message);
		}
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			notice: m.video_editor_color_match_applied(),
			referenceItemId: result.referenceItemId,
			strength: result.strength,
			itemIds: result.itemIds,
			groups: result.groups
		};
	},
	exclusive: true
});

export const colorMatchCommands = [matchColorCommand, autoColorCommand, matchCameraGroupCommand];
