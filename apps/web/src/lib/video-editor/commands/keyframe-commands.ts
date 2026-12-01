/*
 * Keyframe commands for menus and agents: add, remove, move and scale keys
 * and set segment easing with the shared easing vocabulary. Keys are named
 * by property and item-relative frame; without arguments a command acts on
 * the keys selected in the keyframe editor.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import type { KeyframeProperty, TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { NAMED_EASINGS } from '../timeline/easing';
import {
	editorKeyframes,
	keyframeIdentity,
	type EditorKeyframe
} from '../timeline/keyframe-editor';
import { keyframeValueAt } from '../timeline/keyframe-value';
import {
	itemEditorKeyframes,
	moveKeyframes,
	removeKeyframes,
	scaleKeyframes,
	setKeyframe,
	setKeyframeEasings
} from '../timeline/actions/keyframes';
import { keyframeSelectionStore } from '../timeline/stores/keyframe-selection-store.svelte';
import { keyframeSheet } from '../timeline/stores/keyframe-sheet-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { shortcutCommandLabels } from './shortcut-labels';
import { commandFailure, defineEditorCommand } from './types';

const keyRef = z.object({
	property: z.string().min(1),
	frame: z.number().int().nonnegative()
});
const keysArgs = z.object({
	itemId: z.string().min(1).optional(),
	keys: z.array(keyRef).max(2000).optional()
});
const easingNames = NAMED_EASINGS.map((entry) => entry.id);
const easingName = z.enum([easingNames[0]!, ...easingNames.slice(1), 'cubic-bezier']);
const bezier = z.object({
	x1: z.number().min(0).max(1),
	y1: z.number().min(-2).max(3),
	x2: z.number().min(0).max(1),
	y2: z.number().min(-2).max(3)
});

interface ResolvedKeys {
	item: TimelineItem;
	keys: EditorKeyframe[];
}

function resolveKeys(args: z.infer<typeof keysArgs>): ResolvedKeys | null {
	const itemId = args.itemId ?? keyframeSelectionStore.itemId;
	const item = itemId ? timelineStore.itemById.get(itemId) : undefined;
	if (!item) return null;
	if (!args.keys) {
		const selected = keyframeSelectionStore.forItem(item.id);
		return {
			item,
			keys: itemEditorKeyframes(item).filter((key) => selected.has(keyframeIdentity(key)))
		};
	}
	const keys = args.keys.flatMap((ref) =>
		// SAFETY: unknown property names find no keys and are skipped.
		editorKeyframes(item, ref.property as KeyframeProperty).filter((key) => key.frame === ref.frame)
	);
	return { item, keys };
}

function needsKeys(args: z.infer<typeof keysArgs>): true | string {
	return (resolveKeys(args)?.keys.length ?? 0) > 0 || m.video_editor_keyframe_reason_select_keys();
}

function idsOf(keys: readonly EditorKeyframe[]): Set<string> {
	return new Set(keys.map((key) => keyframeIdentity(key)));
}

const setEasingCommand = defineEditorCommand({
	id: 'keyframes.setEasing',
	label: m.video_editor_keyframe_command_set_easing,
	scope: 'timeline',
	args: keysArgs.extend({ easing: easingName, bezier: bezier.optional() }),
	enabled: (_ctx, args) => needsKeys(args),
	run: (_ctx, args) => {
		const resolved = resolveKeys(args);
		if (!resolved) return commandFailure('no-keys', 'no-keys', { silent: true });
		const updates = resolved.keys.map((key) => ({
			property: key.property,
			frame: key.frame,
			easing: args.easing,
			...(args.easing === 'cubic-bezier' && {
				easingConfig: { type: 'cubic-bezier' as const, bezier: args.bezier ?? undefined }
			})
		}));
		if (!setKeyframeEasings(resolved.item.id, updates))
			return commandFailure('rejected', 'rejected', { silent: true });
		return { ok: true, changed: true, segments: updates.length };
	}
});

const moveCommand = defineEditorCommand({
	id: 'keyframes.move',
	label: m.video_editor_keyframe_command_move,
	scope: 'timeline',
	args: keysArgs.extend({ delta: z.number().int() }),
	enabled: (_ctx, args) => needsKeys(args),
	run: (_ctx, args) => {
		const resolved = resolveKeys(args);
		const applied = resolved
			? moveKeyframes(resolved.item.id, idsOf(resolved.keys), args.delta)
			: null;
		if (applied === null) return commandFailure('blocked', 'blocked', { silent: true });
		return { ok: true, changed: true, appliedDelta: applied };
	}
});

const scaleCommand = defineEditorCommand({
	id: 'keyframes.scale',
	label: m.video_editor_keyframe_command_scale,
	scope: 'timeline',
	args: keysArgs.extend({
		/** Item-relative frame that stays put; defaults to the first selected key. */
		anchorFrame: z.number().int().nonnegative().optional(),
		scale: z.number().positive().max(50)
	}),
	enabled: (_ctx, args) => needsKeys(args),
	run: (_ctx, args) => {
		const resolved = resolveKeys(args);
		if (!resolved || resolved.keys.length < 2)
			return commandFailure('no-keys', 'no-keys', { silent: true });
		const anchor = args.anchorFrame ?? Math.min(...resolved.keys.map((key) => key.frame));
		const applied = scaleKeyframes(resolved.item.id, idsOf(resolved.keys), anchor, args.scale);
		if (applied === null) return commandFailure('blocked', 'blocked', { silent: true });
		return { ok: true, changed: true, appliedScale: applied };
	}
});

const removeCommand = defineEditorCommand({
	id: 'keyframes.remove',
	label: m.video_editor_keyframe_command_remove,
	scope: 'timeline',
	args: keysArgs,
	enabled: (_ctx, args) => needsKeys(args),
	run: (_ctx, args) => {
		const resolved = resolveKeys(args);
		if (!resolved || !removeKeyframes(resolved.item.id, resolved.keys))
			return commandFailure('rejected', 'rejected', { silent: true });
		keyframeSelectionStore.prune(resolved.item.id, new Set());
		return { ok: true, changed: true, removed: resolved.keys.length };
	}
});

const addCommand = defineEditorCommand({
	id: 'keyframes.add',
	label: m.video_editor_keyframe_command_add,
	scope: 'timeline',
	args: z.object({
		itemId: z.string().min(1),
		property: z.string().min(1),
		/** Item-relative frame; defaults to the playhead. */
		frame: z.number().int().nonnegative().optional(),
		/** Defaults to the property's current value at that frame. */
		value: z.number().optional()
	}),
	run: (_ctx, args) => {
		const item = timelineStore.itemById.get(args.itemId);
		if (!item) return commandFailure('no-item', m.video_editor_command_reason_select_clip());
		// SAFETY: setKeyframe rejects properties the item cannot animate.
		const property = args.property as KeyframeProperty;
		const frame = args.frame ?? timelineStore.currentFrame - item.from;
		const value =
			args.value ??
			keyframeValueAt(item, property, item.from + frame, {
				width: sequenceStore.activeWidth,
				height: sequenceStore.activeHeight
			});
		if (!setKeyframe(item.id, property, frame, value))
			return commandFailure('rejected', m.video_editor_keyframe_transition_blocked());
		return { ok: true, changed: true };
	}
});

const toggleSheetCommand = defineEditorCommand({
	id: 'keyframes.toggleEditor',
	agent: false,
	label: shortcutCommandLabels.TOGGLE_KEYFRAME_EDITOR,
	scope: 'global',
	shortcuts: ['TOGGLE_KEYFRAME_EDITOR'],
	args: z.object({ open: z.boolean().optional() }),
	run: (_ctx, args) => {
		const open = args.open ?? !keyframeSheet.open;
		keyframeSheet.setOpen(open);
		return { ok: true, sound: open ? ('toggleOn' as const) : ('toggleOff' as const) };
	}
});

export const keyframeCommands = [
	toggleSheetCommand,
	addCommand,
	removeCommand,
	moveCommand,
	scaleCommand,
	setEasingCommand
];
