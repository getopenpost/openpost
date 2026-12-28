import type { TimelineItem } from '../project/types';
import { updateItemProperties } from '../timeline/actions/items';
import { executeAtomicBoolean } from '../timeline/commands/command-store.svelte';
import { hasPathVertexKeyframes } from '../timeline/path-vertex-keyframes';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';

export type MaskAppliesTo = 'everything_below' | 'next_layer';

export interface ShapeMaskPatchOptions {
	enabled?: boolean;
	appliesTo?: MaskAppliesTo;
	edge?: 'clip' | 'alpha';
	feather?: number;
	opacity?: number;
	invert?: boolean;
}

export type ApplyShapeMaskResult =
	| { ok: true; changed: boolean; itemIds: string[] }
	| { ok: false; code: 'missing' | 'invalid' | 'locked'; message: string; itemId?: string };

function clamp(value: number, minimum: number, maximum: number): number {
	return Math.min(maximum, Math.max(minimum, value));
}

/** An open path with animated vertices cannot be closed into a mask. */
export function isOpenAnimatedMaskPath(item: TimelineItem): boolean {
	return (
		!item.isMask &&
		item.pathClosed === false &&
		item.shapeType === 'path' &&
		hasPathVertexKeyframes(item.keyframes)
	);
}

/**
 * Compute the item property patch for enabling, disabling, or updating a shape mask.
 * Shared by the inspector mask section and the `mask.set` agent command.
 */
export function buildShapeMaskPatch(
	item: TimelineItem,
	options: ShapeMaskPatchOptions
): Partial<TimelineItem> {
	if (options.enabled === false) {
		return {
			isMask: false,
			blendMode: undefined,
			maskType: undefined,
			maskScope: undefined,
			maskFeather: undefined,
			maskOpacity: undefined,
			maskInvert: undefined,
			pathClosed: item.pathClosed
		};
	}

	const patch: Partial<TimelineItem> = {};
	if (options.enabled === true) {
		if (!item.isMask) {
			patch.isMask = true;
			patch.blendMode = 'normal';
			patch.maskType = 'clip';
			patch.maskScope = undefined;
			patch.maskFeather = 0;
			patch.maskOpacity = 100;
			patch.maskInvert = false;
			patch.pathClosed = true;
		} else {
			patch.isMask = true;
			patch.blendMode = 'normal';
			patch.pathClosed = true;
		}
	}

	if (options.appliesTo !== undefined) {
		patch.maskScope = options.appliesTo === 'next_layer' ? 'layer' : undefined;
	}

	if (options.edge === 'clip') {
		patch.maskType = 'clip';
		patch.maskFeather = 0;
	} else if (options.feather !== undefined) {
		patch.maskType = 'alpha';
		patch.maskFeather = clamp(options.feather, 0, 100);
	} else if (options.edge === 'alpha') {
		const baseFeather = patch.maskFeather ?? item.maskFeather ?? 0;
		patch.maskType = 'alpha';
		patch.maskFeather = Math.max(10, baseFeather);
	}

	if (options.opacity !== undefined) {
		patch.maskOpacity = clamp(options.opacity, 0, 100);
	}

	if (options.invert !== undefined) {
		patch.maskInvert = options.invert;
	}

	return patch;
}

/**
 * Apply mask settings to one or more shapes in a single undo entry.
 * Validates existence, shape type, track lock, open animated paths, and clip+feather conflicts.
 */
export function applyShapeMask(
	ids: readonly string[],
	options: ShapeMaskPatchOptions
): ApplyShapeMaskResult {
	if (options.edge === 'clip' && options.feather !== undefined && options.feather > 0) {
		return {
			ok: false,
			code: 'invalid',
			message: 'Hard clip masks cannot have feather; omit edge or set edge to "alpha".'
		};
	}

	const uniqueIds = [...new Set(ids)];
	const items: TimelineItem[] = [];
	for (const id of uniqueIds) {
		const item = timelineStore.itemById.get(id);
		if (!item) {
			return {
				ok: false,
				code: 'missing',
				message: `Timeline item ${id} does not exist in the active sequence.`,
				itemId: id
			};
		}
		if (item.type !== 'shape') {
			return {
				ok: false,
				code: 'invalid',
				message: `Timeline item ${id} is a ${item.type}, not a shape; only shapes can be masks.`,
				itemId: id
			};
		}
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
			return {
				ok: false,
				code: 'locked',
				message: `Timeline item ${id} is on a locked track.`,
				itemId: id
			};
		}
		if (options.enabled !== false && isOpenAnimatedMaskPath(item)) {
			return {
				ok: false,
				code: 'invalid',
				message: `Shape ${id} is an open path with animated vertices and cannot be closed into a mask.`,
				itemId: id
			};
		}
		items.push(item);
	}

	const changed = executeAtomicBoolean('UPDATE_SHAPE_MASK', () =>
		items
			.map((item) =>
				updateItemProperties(item.id, buildShapeMaskPatch(item, options), 'UPDATE_SHAPE_MASK')
			)
			.some(Boolean)
	);

	return { ok: true, changed, itemIds: uniqueIds };
}
