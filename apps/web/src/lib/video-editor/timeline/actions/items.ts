/** Timeline item edits ported from FreeCut (MIT), item-actions.ts and split-actions.ts. */

import { m } from '#lib/paraglide/messages.js';
import { sliceClipFades } from '../../media/clip-fades';
import type {
	EasingType,
	ShapeType,
	SpeedRampPoint,
	TextStylePresetId,
	TimelineItem
} from '#lib/video-editor/project/types.ts';
import { timelineStore } from '../stores/timeline-store.svelte';
import { detachTransformChildrenForRemoval } from './transform-parenting';
import { editorSession } from '../../editor.svelte';
import { execute } from '../commands/command-store.svelte';
import {
	canLinkSelection,
	expandSelectionWithLinkedItems,
	getLinkedItemIds,
	getSynchronizedLinkedItems,
	getSynchronizedLinkedSelection,
	getSynchronizedLinkedCounterpartPair
} from '../utils/linked-items';
import { pruneInvalidTransitions, pruneOrphanedTransitions } from './transitions.svelte';
import {
	propagateRemovedIntervalsToSyncLockedTracks,
	syncLockCutsForRemovedIntervals,
	type SyncLockCut
} from './sync-lock-ripple';
import { isTrackSyncLockEnabled } from '../utils/track-sync-lock';
import { transitionsStore } from './transitions-store.svelte';
import { snapshotTimelineState } from '../utils/state-snapshot.svelte';
import { canJoinMultipleItems, joinedTimelineItem } from '../join-items';
import { cloneTransformParent } from '../clone-transform-parent';
import { hasPathVertexKeyframes } from '../path-vertex-keyframes';
import {
	effectiveMediaTracks,
	lockedMediaTrackIds,
	isTrackEffectivelyLocked
} from '../utils/track-groups';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { scaleItemKeyframes } from '../edit-constraints';
import { scaleItemVectorKeyframes } from '../vector-keyframes';
import { buildTrackGapClosePlan, type TrackGapClosePlan } from '../gap-closing';
import {
	clampSpeed,
	sourceToTimelineFrames,
	timelineToSourceFrames
} from '../utils/source-calculations';
import { DEFAULT_MARKER_COLOR } from '../markers';
import { ensureOpenTrackForRange } from './track-placement';
import {
	findForwardOpenTrackShift,
	updatesIntroduceExclusiveTrackOverlap
} from '../track-occupancy';
import {
	buildTextStylePresetTemplate,
	type TextStylePresetCopy
} from '../../typography/text-style-presets';
import { timelineOffsetToSourceFrame, variableSpeedDurationInFrames } from '../source-time-map';

export function addItems(newItems: TimelineItem[]): void {
	execute('ADD_ITEMS', () => {
		timelineStore._setItems([...timelineStore.items, ...newItems]);
	});
}

interface VisualPlacement {
	frame?: number;
	preferredTrackId?: string;
}

function placeVisualItem(
	itemType: 'text' | 'shape' | 'controller',
	{ frame: from = timelineStore.currentFrame, preferredTrackId }: VisualPlacement,
	durationInFrames = timelineStore.fps * 3
) {
	if (
		!effectiveMediaTracks(timelineStore.tracks).some(
			(track) => track.kind !== 'audio' && !track.locked
		)
	) {
		if (itemType === 'text') throw new Error('An unlocked visual track is required to add text.');
		if (itemType === 'shape')
			throw new Error('An unlocked visual track is required to add a shape.');
		throw new Error('An unlocked visual track is required.');
	}
	const track = ensureOpenTrackForRange({
		kind: 'video',
		itemType,
		stacking: 'top',
		from,
		durationInFrames,
		preferredTrackId
	});
	return { id: crypto.randomUUID(), trackId: track.id, from, durationInFrames };
}

export function addTextItemAtFrame(
	label: string,
	frame = timelineStore.currentFrame,
	preferredTrackId?: string
): string {
	return execute('ADD_TEXT_ITEM', () => {
		const placement = placeVisualItem('text', { frame, preferredTrackId });
		timelineStore._addItem({ ...placement, label, text: label, type: 'text' });
		return placement.id;
	});
}

export function addTextTemplateItem(
	presetId: TextStylePresetId,
	copy: TextStylePresetCopy,
	placement: VisualPlacement = {}
): string {
	return execute('ADD_TEXT_ITEM', () => {
		const position = placeVisualItem('text', placement);
		const template = buildTextStylePresetTemplate(
			presetId,
			{ width: sequenceStore.activeWidth, height: sequenceStore.activeHeight },
			1,
			copy
		);
		timelineStore._addItem({
			...template,
			...position,
			label: template.label ?? copy.label,
			text: template.text ?? copy.sample.title,
			type: 'text'
		});
		return position.id;
	});
}

export function addTransformController(label: string): string {
	return execute('ADD_TRANSFORM_CONTROLLER', () => {
		const position = placeVisualItem(
			'controller',
			{ frame: 0 },
			Math.max(timelineStore.fps, timelineStore.maxItemEndFrame)
		);
		const size = Math.max(
			80,
			Math.round(Math.min(sequenceStore.activeWidth, sequenceStore.activeHeight) * 0.12)
		);
		timelineStore._addItem({
			...position,
			label,
			type: 'controller',
			transform: {
				x: 0,
				y: 0,
				width: size,
				height: size,
				rotation: 0,
				opacity: 1
			}
		});
		return position.id;
	});
}

function shapeLabel(type: ShapeType) {
	switch (type) {
		case 'arrow':
			return m.video_editor_transition_shape_arrow();
		case 'highlight':
			return m.demo_highlight();
		case 'spotlight':
			return m.demo_spotlight();
		case 'rectangle':
			return m.common_rectangle();
		case 'circle':
			return m.common_circle();
		case 'triangle':
			return m.video_editor_shape_primitive_triangle();
		case 'ellipse':
			return m.common_ellipse();
		case 'star':
			return m.video_editor_shape_primitive_star();
		case 'polygon':
			return m.video_editor_shape_primitive_polygon();
		case 'heart':
			return m.video_editor_shape_primitive_heart();
		case 'path':
			return m.video_editor_path_pen_mode();
	}
}
export interface AddShapeItemStyle {
	fillType?: TimelineItem['fillType'];
	fillColor?: string;
	gradientStartColor?: string;
	gradientEndColor?: string;
	gradientAngle?: number;
	sizeMode?: 'default' | 'canvas';
}

export function addShapeItem(
	shapeType: ShapeType,
	label: string = shapeLabel(shapeType),
	style: AddShapeItemStyle = {},
	placement: VisualPlacement = {}
): string {
	return execute('ADD_SHAPE_ITEM', () => {
		const position = placeVisualItem('shape', placement);
		const projectWidth = sequenceStore.activeWidth;
		const projectHeight = sequenceStore.activeHeight;
		const size = Math.max(80, Math.round(Math.min(projectWidth, projectHeight) * 0.28));
		timelineStore._addItem({
			...position,
			label,
			type: 'shape',
			shapeType,
			fillType: style.fillType,
			fillColor: style.fillColor ?? '#f97316',
			gradientStartColor: style.gradientStartColor,
			gradientEndColor: style.gradientEndColor,
			gradientAngle: style.gradientAngle,
			fillEnabled: shapeType !== 'path' && shapeType !== 'highlight',
			strokeColor: shapeType === 'highlight' ? '#f97316' : '#ffffff',
			strokeEnabled: shapeType === 'path' || shapeType === 'highlight',
			strokeWidth: 8,
			shapePoints: shapeType === 'star' ? 5 : shapeType === 'polygon' ? 6 : undefined,
			shapeInnerRadius: shapeType === 'star' ? 0.5 : undefined,
			transform: {
				width:
					style.sizeMode === 'canvas' || shapeType === 'path'
						? projectWidth
						: shapeType === 'rectangle' || shapeType === 'ellipse'
							? Math.round(size * 1.35)
							: size,
				height: style.sizeMode === 'canvas' || shapeType === 'path' ? projectHeight : size,
				aspectRatioLocked:
					shapeType !== 'path' && shapeType !== 'rectangle' && shapeType !== 'ellipse'
			}
		});
		return position.id;
	});
}

export interface AddAdjustmentLayerOptions extends VisualPlacement {
	durationInFrames?: number;
	sequenceColorGrade?: boolean;
}

export function addAdjustmentLayer(label: string, options: AddAdjustmentLayerOptions = {}): string {
	return execute('ADD_ADJUSTMENT_LAYER', () => {
		const visualTracks = effectiveMediaTracks(timelineStore.tracks)
			.filter((track) => track.kind !== 'audio')
			.toSorted((left, right) => left.order - right.order);
		const editableVisualTracks = visualTracks.filter((track) => !track.locked);
		const preferredVisualTrack = options.preferredTrackId
			? editableVisualTracks.find((track) => track.id === options.preferredTrackId)
			: undefined;
		let topVisualTrack = options.sequenceColorGrade
			? (visualTracks.find((track) => track.id === options.preferredTrackId) ?? visualTracks[0])
			: (preferredVisualTrack ?? editableVisualTracks.find((track) => track.visible !== false));

		const from = Math.max(0, Math.round(options.frame ?? timelineStore.currentFrame));
		const durationInFrames = Math.max(
			1,
			Math.round(options.durationInFrames ?? timelineStore.fps * 3)
		);
		const end = from + durationInFrames;
		if (options.sequenceColorGrade) {
			topVisualTrack = {
				id: crypto.randomUUID(),
				name: label,
				kind: 'video',
				height: topVisualTrack?.height ?? 64,
				locked: true,
				visible: true,
				muted: false,
				solo: false,
				order: Math.min(0, ...timelineStore.tracks.map((track) => track.order)) - 1
			};
			timelineStore._setTracks([...timelineStore.tracks, topVisualTrack]);
		} else {
			if (!topVisualTrack) throw new Error('An unlocked visual track is required.');
			const topTrackOccupied = (timelineStore.itemsByTrackId.get(topVisualTrack.id) ?? []).some(
				(item) => item.from < end && item.from + item.durationInFrames > from
			);
			if (topTrackOccupied) {
				topVisualTrack = {
					...topVisualTrack,
					id: crypto.randomUUID(),
					name: label,
					locked: false,
					order: Math.min(...timelineStore.tracks.map((track) => track.order)) - 1
				};
				timelineStore._setTracks([...timelineStore.tracks, topVisualTrack]);
			}
		}

		const id = crypto.randomUUID();
		timelineStore._addItem({
			id,
			trackId: topVisualTrack.id,
			from,
			durationInFrames,
			label,
			type: 'adjustment',
			sequenceColorGrade: options.sequenceColorGrade,
			effects: []
		});
		return id;
	});
}

function deletableItemIds(ids: string[], expandLinked: boolean): string[] {
	const requested = expandLinked
		? expandSelectionWithLinkedItems(timelineStore.items, ids)
		: [...new Set(ids)];
	const trackById = new Map(
		effectiveMediaTracks(timelineStore.tracks).map((track) => [track.id, track])
	);
	return requested.filter((id) => {
		const item = timelineStore.itemById.get(id);
		return item !== undefined && trackById.get(item.trackId)?.locked !== true;
	});
}

export function removeItems(
	ids: string[],
	expandLinked = timelineStore.linkedSelectionEnabled
): string[] {
	const deletableIds = deletableItemIds(ids, expandLinked);
	if (deletableIds.length === 0) return [];
	return execute('REMOVE_ITEMS', () => {
		detachTransformChildrenForRemoval(deletableIds);
		timelineStore._removeItems(deletableIds);
		pruneOrphanedTransitions();
		return deletableIds;
	});
}

/**
 * Remove confirmed project-media references even when their timeline tracks are locked.
 * The media deletion workflow owns durability and deliberately keeps this irreversible edit
 * out of command history.
 */
export function removeItemsForMediaDeletion(ids: readonly string[]): string[] {
	const requested = new Set(ids);
	const existingIds = timelineStore.items
		.filter((item) => requested.has(item.id))
		.map((item) => item.id);
	if (existingIds.length === 0) return [];
	detachTransformChildrenForRemoval(existingIds);
	timelineStore._removeItems(existingIds);
	pruneOrphanedTransitions();
	return existingIds;
}

export function moveItems(updates: Array<{ id: string; from: number; trackId?: string }>): void {
	if (updates.length === 0) return;
	execute('MOVE_ITEMS', () => {
		timelineStore._moveItems(updates);
	});
}

export function updateItemProperties(
	id: string,
	patch: Partial<TimelineItem>,
	commandType = 'UPDATE_ITEM'
): boolean {
	const item = timelineStore.itemById.get(id);
	if (
		!item ||
		isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) ||
		pathTopologyChangeIsLocked(item, patch)
	)
		return false;
	return execute(commandType, () => {
		timelineStore._updateItems([{ id, patch }]);
		return true;
	});
}

function pathTopologyChangeIsLocked(item: TimelineItem, patch: Partial<TimelineItem>): boolean {
	if (
		item.type !== 'shape' ||
		item.shapeType !== 'path' ||
		!hasPathVertexKeyframes(item.keyframes)
	) {
		return false;
	}
	return (
		patch.pathVertices !== undefined ||
		(patch.pathClosed !== undefined && patch.pathClosed !== (item.pathClosed ?? true)) ||
		(patch.shapeType !== undefined && patch.shapeType !== item.shapeType)
	);
}

export function setItemsReversed(ids: string[], isReversed: boolean): string[] {
	const expanded = expandSelectionWithLinkedItems(timelineStore.items, ids);
	const trackById = new Map(
		effectiveMediaTracks(timelineStore.tracks).map((track) => [track.id, track])
	);
	const targets = expanded.filter((id) => {
		const item = timelineStore.itemById.get(id);
		return (
			item !== undefined &&
			(item.type === 'video' || item.type === 'audio') &&
			trackById.get(item.trackId)?.locked !== true &&
			item.isReversed !== isReversed
		);
	});
	if (targets.length === 0) return [];
	execute('SET_ITEMS_REVERSED', () => {
		timelineStore._updateItems(targets.map((id) => ({ id, patch: { isReversed } })));
	});
	return targets;
}

/** Join continuous split siblings, including synchronized linked A/V counterparts. */
export function joinItems(ids: string[]): string[] {
	const selected = ids
		.map((id) => timelineStore.itemById.get(id))
		.filter((item): item is TimelineItem => item !== undefined);
	if (selected.length < 2) return [];
	const candidates = new Map(selected.map((item) => [item.id, item]));
	if (selected.length === 2 && timelineStore.linkedSelectionEnabled) {
		const pair = getSynchronizedLinkedCounterpartPair(
			timelineStore.items,
			selected[0]!.id,
			selected[1]!.id
		);
		if (pair) {
			candidates.set(pair.leftCounterpart.id, pair.leftCounterpart);
			candidates.set(pair.rightCounterpart.id, pair.rightCounterpart);
		}
	}

	const groups = new Map<string, TimelineItem[]>();
	for (const item of candidates.values()) {
		const key = `${item.trackId}\u0000${item.type}`;
		const group = groups.get(key) ?? [];
		group.push(item);
		groups.set(key, group);
	}
	const lockedTrackIds = lockedMediaTrackIds(timelineStore.tracks);
	const joinableGroups = [...groups.values()].filter(
		(group) => !lockedTrackIds.has(group[0]!.trackId) && canJoinMultipleItems(group)
	);
	if (joinableGroups.length === 0) return [];

	return execute('JOIN_ITEMS', () => {
		const joinedByPrimaryId = new Map<string, TimelineItem>();
		const replacementByRemovedId = new Map<string, string>();
		for (const group of joinableGroups) {
			const sorted = group.toSorted((left, right) => left.from - right.from);
			const joined = joinedTimelineItem(sorted);
			if (!joined) continue;
			joinedByPrimaryId.set(joined.id, joined);
			for (const removed of sorted.slice(1)) replacementByRemovedId.set(removed.id, joined.id);
		}
		if (joinedByPrimaryId.size === 0) return [];

		timelineStore._setItems(
			timelineStore.items
				.filter((item) => !replacementByRemovedId.has(item.id))
				.map((item) => joinedByPrimaryId.get(item.id) ?? item)
		);
		transitionsStore.setAll(
			transitionsStore.list.flatMap((transition) => {
				const fromItemId =
					replacementByRemovedId.get(transition.fromItemId) ?? transition.fromItemId;
				const toItemId = replacementByRemovedId.get(transition.toItemId) ?? transition.toItemId;
				return fromItemId === toItemId ? [] : [{ ...transition, fromItemId, toItemId }];
			})
		);
		pruneOrphanedTransitions();
		return [...joinedByPrimaryId.keys()];
	});
}

export function duplicateItems(
	ids: string[],
	options: { placement?: 'after' | 'above' } = {}
): string[] {
	return execute('DUPLICATE_ITEMS', () => {
		const byId = timelineStore.itemById;
		const trackCopies = new Map<string, string>();
		if (options.placement === 'above') {
			const sourceTracks = new Set(ids.map((id) => byId.get(id)?.trackId));
			const tracks = timelineStore.tracks
				.toSorted((a, b) => a.order - b.order)
				.flatMap((track) => {
					if (!sourceTracks.has(track.id)) return [track];
					const id = crypto.randomUUID();
					trackCopies.set(track.id, id);
					return [{ ...track, id }, track];
				});
			timelineStore._setTracks(tracks.map((track, order) => ({ ...track, order })));
		}
		const duplicateIdBySourceId = new Map<string, string>();
		for (const id of ids) {
			if (byId.has(id)) duplicateIdBySourceId.set(id, crypto.randomUUID());
		}
		const duplicates: TimelineItem[] = [];
		const linkedGroups = new Map<string, string>();
		for (const id of ids) {
			const item = byId.get(id);
			const duplicateId = duplicateIdBySourceId.get(id);
			if (!item || !duplicateId) continue;
			if (item.linkedGroupId && !linkedGroups.has(item.linkedGroupId)) {
				linkedGroups.set(item.linkedGroupId, crypto.randomUUID());
			}
			duplicates.push({
				...snapshotTimelineState(item),
				...cloneTransformParent(item, duplicateIdBySourceId),
				id: duplicateId,
				originId: item.originId ?? item.id,
				linkedGroupId: item.linkedGroupId ? linkedGroups.get(item.linkedGroupId) : undefined,
				trackId: trackCopies.get(item.trackId) ?? item.trackId,
				from: options.placement === 'above' ? item.from : item.from + item.durationInFrames
			});
		}
		const shift = findForwardOpenTrackShift(duplicates, timelineStore.items);
		if (shift === null) return [];
		if (shift > 0) {
			for (const duplicate of duplicates) duplicate.from += shift;
		}
		if (duplicates.length > 0) {
			timelineStore._setItems([...timelineStore.items, ...duplicates]);
		}
		return duplicates.map((item) => item.id);
	});
}

export function linkItems(ids: string[]): boolean {
	const items = timelineStore.items;
	if (!canLinkSelection(items, ids)) return false;
	const expandedIds = expandSelectionWithLinkedItems(items, ids);
	const selectedIds = expandedIds.filter((id) => timelineStore.itemById.has(id));
	if (selectedIds.length < 2) return false;

	execute('LINK_ITEMS', () => {
		const linkedGroupId = crypto.randomUUID();
		timelineStore._updateItems(selectedIds.map((id) => ({ id, patch: { linkedGroupId } })));
	});
	return true;
}

export function unlinkItems(ids: string[]): boolean {
	const unlinkIds = new Set<string>();
	for (const id of ids) {
		for (const linkedId of getLinkedItemIds(timelineStore.items, id)) unlinkIds.add(linkedId);
	}
	const linkedIds = [...unlinkIds].filter(
		(id) => timelineStore.itemById.get(id)?.linkedGroupId !== undefined
	);
	if (linkedIds.length === 0) return false;

	execute('UNLINK_ITEMS', () => {
		timelineStore._updateItems(
			linkedIds.map((id) => ({ id, patch: { linkedGroupId: undefined } }))
		);
	});
	return true;
}

function splitBlockedItemIds(): Set<string> {
	const locked = lockedMediaTrackIds(timelineStore.tracks);
	const blocked = new Set<string>();
	for (const item of timelineStore.items) {
		if (!locked.has(item.trackId)) continue;
		blocked.add(item.id);
		if (item.captionSource?.type === 'transcript') blocked.add(item.captionSource.clipId);
	}
	return blocked;
}

/** Omit ids to split every unlocked clip crossing the frame. Split sources before captions. */
export function splitItemsAtFrame(
	frame: number,
	itemIds?: readonly string[]
): { left: string[]; right: string[] } {
	return execute('SPLIT_ITEMS', () => {
		const left: string[] = [];
		const right: string[] = [];
		const idSet = itemIds && new Set(itemIds);
		const blockedIds = splitBlockedItemIds();
		const targets = timelineStore.items
			.filter(
				(item) =>
					(!idSet || idSet.has(item.id)) &&
					!blockedIds.has(item.id) &&
					frame > item.from &&
					frame < item.from + item.durationInFrames
			)
			.toSorted(
				(left, right) =>
					Number(left.captionSource?.type === 'transcript') -
					Number(right.captionSource?.type === 'transcript')
			);
		for (const item of targets) {
			const result = timelineStore._splitItem(item.id, frame);
			if (result) {
				left.push(result.leftItem.id);
				right.push(result.rightItem.id);
			}
		}
		return { left, right };
	});
}

/**
 * Split one item at every scene-change frame, right-to-left, as one
 * undoable step. Right-to-left keeps later cut points valid because each
 * split leaves the original id on the shrinking left piece; frames that no
 * longer fall strictly inside it are skipped.
 */
export function splitAtScenes(id: string, frames: number[]): number {
	return execute('SPLIT_AT_SCENES', () => {
		const source = timelineStore.itemById.get(id);
		if (!source || splitBlockedItemIds().has(source.id)) return 0;
		let count = 0;
		for (const frame of [...frames].sort((a, b) => b - a)) {
			if (timelineStore._splitItem(id, frame)) count++;
		}
		return count;
	});
}

export function trimItemEnd(id: string, newEnd: number, newSourceEnd?: number): boolean {
	const item = timelineStore.itemById.get(id);
	if (!item) return false;
	const nextDuration = newEnd - item.from;
	if (nextDuration <= 0 || newEnd < item.from + 1) return false;
	const patch: Partial<TimelineItem> = {
		...sliceClipFades(item, 0, nextDuration, timelineStore.fps),
		durationInFrames: nextDuration
	};
	if ((item.type === 'video' || item.type === 'audio') && newSourceEnd !== undefined) {
		patch.sourceEnd = newSourceEnd;
	}
	const updates = [{ id, patch }];
	if (updatesIntroduceExclusiveTrackOverlap(timelineStore.items, updates)) return false;
	return execute('TRIM_ITEM_END', () => {
		timelineStore._updateItems(updates);
		return true;
	});
}

export interface RippleDeleteResult {
	removed: string[];
	syncLockCuts: SyncLockCut[];
}

/** Ripple delete selected ranges and close them across edited and sync-locked tracks. */
export function rippleDeleteItems(
	ids: string[],
	expandLinked = timelineStore.linkedSelectionEnabled
): RippleDeleteResult {
	const items = timelineStore.items;
	const deletableIds = deletableItemIds(ids, expandLinked);
	if (deletableIds.length === 0) return { removed: [], syncLockCuts: [] };
	const idsToDelete = new Set(deletableIds);
	const removedItems: TimelineItem[] = [];
	const remainingItems: TimelineItem[] = [];
	const removedByTrack = new Map<string, Array<{ end: number; duration: number }>>();
	const editedTrackIds = new Set<string>();
	const removedIntervals: Array<{ start: number; end: number }> = [];
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		if (idsToDelete.has(item.id)) {
			removedItems.push(item);
			editedTrackIds.add(item.trackId);
			const end = item.from + item.durationInFrames;
			removedIntervals.push({ start: item.from, end });
			const list = removedByTrack.get(item.trackId);
			if (list) list.push({ end, duration: item.durationInFrames });
			else removedByTrack.set(item.trackId, [{ end, duration: item.durationInFrames }]);
		} else {
			remainingItems.push(item);
		}
	}

	const baseShiftByItemId = new Map<string, number>();
	for (let i = 0; i < remainingItems.length; i++) {
		const item = remainingItems[i]!;
		const removedOnTrack = removedByTrack.get(item.trackId);
		if (!removedOnTrack) continue;
		let shift = 0;
		for (let r = 0; r < removedOnTrack.length; r++) {
			const rem = removedOnTrack[r]!;
			if (rem.end <= item.from) shift += rem.duration;
		}
		if (shift > 0) baseShiftByItemId.set(item.id, shift);
	}

	const trackById = new Map(
		effectiveMediaTracks(timelineStore.tracks).map((track) => [track.id, track])
	);
	const remainingById = new Map<string, TimelineItem>();
	const remainingByGroup = new Map<string, TimelineItem[]>();
	for (let i = 0; i < remainingItems.length; i++) {
		const item = remainingItems[i]!;
		remainingById.set(item.id, item);
		if (expandLinked && item.linkedGroupId) {
			const group = remainingByGroup.get(item.linkedGroupId);
			if (group) group.push(item);
			else remainingByGroup.set(item.linkedGroupId, [item]);
		}
	}
	const shiftByItemId = new Map<string, number>();
	for (const [itemId, shift] of baseShiftByItemId) {
		const anchor = remainingById.get(itemId);
		if (!anchor) continue;
		const relatedList =
			expandLinked && anchor.linkedGroupId
				? (remainingByGroup.get(anchor.linkedGroupId) ?? [anchor])
				: [anchor];
		for (let r = 0; r < relatedList.length; r++) {
			const related = relatedList[r]!;
			const track = trackById.get(related.trackId);
			if (track?.locked) continue;
			const handledBySyncLock =
				!editedTrackIds.has(related.trackId) && isTrackSyncLockEnabled(track);
			if (handledBySyncLock) continue;
			const prev = shiftByItemId.get(related.id) ?? 0;
			if (shift > prev) shiftByItemId.set(related.id, shift);
		}
	}

	const updates: Array<{ id: string; from: number }> = [];
	const shiftedByTrack = new Map<string, Array<{ start: number; end: number }>>();
	const shiftedFromById = new Map<string, number>();
	for (let i = 0; i < remainingItems.length; i++) {
		const item = remainingItems[i]!;
		const shift = shiftByItemId.get(item.id) ?? 0;
		if (shift <= 0) continue;
		const newFrom = Math.max(0, item.from - shift);
		updates.push({ id: item.id, from: newFrom });
		shiftedFromById.set(item.id, newFrom);
		const range = { start: newFrom, end: newFrom + item.durationInFrames };
		const list = shiftedByTrack.get(item.trackId);
		if (list) list.push(range);
		else shiftedByTrack.set(item.trackId, [range]);
	}

	// Merge shifted intervals per track so coverage checks run in O(log N) instead of O(N^2).
	const mergedShiftedByTrack = new Map<string, Array<{ start: number; end: number }>>();
	for (const [trackId, ranges] of shiftedByTrack) {
		ranges.sort((a, b) => a.start - b.start);
		const merged: Array<{ start: number; end: number }> = [ranges[0]!];
		for (let i = 1; i < ranges.length; i++) {
			const cur = ranges[i]!;
			const prev = merged[merged.length - 1]!;
			if (cur.start <= prev.end) {
				if (cur.end > prev.end) prev.end = cur.end;
			} else {
				merged.push(cur);
			}
		}
		mergedShiftedByTrack.set(trackId, merged);
	}

	const coveredIds: string[] = [];
	for (let i = 0; i < remainingItems.length; i++) {
		const item = remainingItems[i]!;
		if (shiftedFromById.has(item.id)) continue;
		const merged = mergedShiftedByTrack.get(item.trackId);
		if (!merged) continue;
		const itemEnd = item.from + item.durationInFrames;
		// Binary search for first interval with end > item.from
		let lo = 0;
		let hi = merged.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (merged[mid]!.end <= item.from) lo = mid + 1;
			else hi = mid;
		}
		if (lo < merged.length && merged[lo]!.start < itemEnd) {
			coveredIds.push(item.id);
		}
	}
	const coveredExpanded = coveredIds.length > 0 ? deletableItemIds(coveredIds, expandLinked) : [];
	const coveredSet = new Set(coveredExpanded);
	const directRemoveIds =
		coveredExpanded.length > 0 ? [...new Set([...deletableIds, ...coveredExpanded])] : deletableIds;
	const directRemoveSet = new Set(directRemoveIds);
	const syncLockCuts = syncLockCutsForRemovedIntervals({
		items,
		tracks: timelineStore.tracks,
		editedTrackIds,
		intervals: removedIntervals
	});

	const removed = execute('RIPPLE_DELETE', () => {
		// Apply direct removals and direct shifts in a single store publish.
		const nextItems: TimelineItem[] = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i]!;
			if (directRemoveSet.has(item.id)) continue;
			const newFrom = !coveredSet.has(item.id) ? shiftedFromById.get(item.id) : undefined;
			nextItems.push(
				newFrom !== undefined && newFrom !== item.from ? { ...item, from: newFrom } : item
			);
		}
		timelineStore._setItems(nextItems);
		const syncLockResult = propagateRemovedIntervalsToSyncLockedTracks({
			editedTrackIds,
			intervals: removedIntervals
		});
		pruneInvalidTransitions();
		return syncLockResult.removedIds.length > 0
			? [...new Set([...directRemoveIds, ...syncLockResult.removedIds])]
			: directRemoveIds;
	});
	return { removed, syncLockCuts: removed.length > 0 ? syncLockCuts : [] };
}

interface ResolvedTrackGapClosePlan extends TrackGapClosePlan {
	updates: Array<{ id: string; from: number }>;
}

function resolveTrackGapClosePlan(
	trackId: string,
	frame: number | undefined
): ResolvedTrackGapClosePlan | null {
	const effectiveTracks = effectiveMediaTracks(timelineStore.tracks);
	const targetTrack = effectiveTracks.find((track) => track.id === trackId);
	if (!targetTrack || targetTrack.locked) return null;
	const plan = buildTrackGapClosePlan(timelineStore.items, trackId, frame);
	if (!plan) return null;
	const updatesById = new Map(plan.updates.map((update) => [update.id, update]));
	const linkedUpdateIds = new Set<string>();

	if (timelineStore.linkedSelectionEnabled) {
		const effectiveTracksById = new Map(effectiveTracks.map((track) => [track.id, track]));
		for (const update of plan.updates) {
			const anchor = timelineStore.itemById.get(update.id);
			if (!anchor) continue;
			const shift = anchor.from - update.from;
			for (const companion of getSynchronizedLinkedItems(timelineStore.items, anchor.id)) {
				if (companion.id === anchor.id || companion.trackId === trackId) continue;
				const companionTrack = effectiveTracksById.get(companion.trackId);
				if (companionTrack?.locked) return null;
				if (isTrackSyncLockEnabled(companionTrack)) continue;
				updatesById.set(companion.id, {
					id: companion.id,
					from: Math.max(0, companion.from - shift)
				});
				linkedUpdateIds.add(companion.id);
			}
		}
	}

	const updates = [...updatesById.values()];
	const nextFromById = new Map(updates.map((update) => [update.id, update.from]));
	for (const movedId of linkedUpdateIds) {
		const moved = timelineStore.itemById.get(movedId);
		if (!moved) continue;
		const movedFrom = nextFromById.get(moved.id);
		if (movedFrom === undefined) continue;
		for (const other of timelineStore.items) {
			if (other.id === moved.id || other.trackId !== moved.trackId) continue;
			const otherFrom = nextFromById.get(other.id) ?? other.from;
			const overlapsAfter =
				movedFrom < otherFrom + other.durationInFrames &&
				movedFrom + moved.durationInFrames > otherFrom;
			const overlappedBefore =
				moved.from < other.from + other.durationInFrames &&
				moved.from + moved.durationInFrames > other.from;
			if (overlapsAfter && !overlappedBefore) return null;
		}
	}
	return { ...plan, updates };
}

export function canCloseGapAtPosition(trackId: string, frame: number): boolean {
	return resolveTrackGapClosePlan(trackId, frame) !== null;
}

export function canCloseAllGapsOnTrack(trackId: string): boolean {
	return resolveTrackGapClosePlan(trackId, undefined) !== null;
}

function closeTrackGapPlan(
	trackId: string,
	frame: number | undefined,
	command: 'CLOSE_GAP' | 'CLOSE_ALL_GAPS'
): boolean {
	const plan = resolveTrackGapClosePlan(trackId, frame);
	if (!plan) return false;

	return execute(
		command,
		() => {
			timelineStore._moveItems(plan.updates);
			propagateRemovedIntervalsToSyncLockedTracks({
				editedTrackIds: new Set([trackId]),
				intervals: plan.intervals
			});
			pruneInvalidTransitions();
			return true;
		},
		frame === undefined ? { trackId } : { trackId, frame: Math.max(0, Math.round(frame)) }
	);
}

/** Close the bounded gap under a frame and ripple the same interval through sync-locked tracks. */
export function closeGapAtPosition(trackId: string, frame: number): boolean {
	return closeTrackGapPlan(trackId, frame, 'CLOSE_GAP');
}

/** Close every bounded gap on one track as a single undoable ripple edit. */
export function closeAllGapsOnTrack(trackId: string): boolean {
	return closeTrackGapPlan(trackId, undefined, 'CLOSE_ALL_GAPS');
}

export function setInPoint(frame: number | null): void {
	execute('SET_IN_POINT', () => timelineStore._setInPoint(frame));
}

export function setOutPoint(frame: number | null): void {
	execute('SET_OUT_POINT', () => timelineStore._setOutPoint(frame));
}

export function addMarker(frame: number): string {
	// SAFETY: execute returns the action's own string id unchanged.
	return execute('ADD_MARKER', () => {
		const id = crypto.randomUUID();
		timelineStore._addMarker({ id, frame, color: DEFAULT_MARKER_COLOR });
		return id;
	}) as string;
}

export function removeMarker(id: string): void {
	execute('REMOVE_MARKER', () => timelineStore._removeMarker(id));
}

export function updateMarker(
	id: string,
	patch: Partial<{ frame: number; label: string; color: string }>
): boolean {
	if (!timelineStore.markers.some((marker) => marker.id === id)) return false;
	execute('UPDATE_MARKER', () => timelineStore._updateMarker(id, patch));
	return true;
}

export function selectMarker(id: string): boolean {
	const marker = timelineStore.markers.find((candidate) => candidate.id === id);
	if (!marker) return false;
	timelineStore._setSelectedMarkerId(id);
	setCurrentFrame(marker.frame);
	return true;
}

export function clearAllMarkers(): boolean {
	if (timelineStore.markers.length === 0) return false;
	execute('CLEAR_MARKERS', () => timelineStore._setMarkers([]));
	timelineStore._setSelectedMarkerId(null);
	return true;
}

export function toggleMarkerAtPlayhead(): void {
	const frame = timelineStore.currentFrame;
	const existing = timelineStore.markers.find((marker) => Math.abs(marker.frame - frame) <= 1);
	if (existing) removeMarker(existing.id);
	else addMarker(frame);
}

function synchronizedMediaTargets(itemIds: string[]) {
	const isMedia = (item?: TimelineItem) => item?.type === 'video' || item?.type === 'audio';
	const anchors = itemIds.filter((id) => isMedia(timelineStore.itemById.get(id)));
	const expanded = getSynchronizedLinkedSelection(timelineStore.items, anchors).filter(isMedia);
	const lockedTracks = lockedMediaTrackIds(timelineStore.tracks);
	const targets = expanded.filter((item) => !lockedTracks.has(item.trackId));
	return { targets, locked: expanded.length - targets.length };
}

function retimedAnimation(
	candidate: TimelineItem,
	durationInFrames: number
): Partial<TimelineItem> {
	return {
		durationInFrames,
		keyframes: scaleItemKeyframes(
			candidate.keyframes,
			candidate.durationInFrames,
			durationInFrames
		),
		...(candidate.vectorKeyframes && {
			vectorKeyframes: scaleItemVectorKeyframes(
				candidate.vectorKeyframes,
				candidate.durationInFrames,
				durationInFrames
			)
		})
	};
}

function hasConstantSpeed(item: TimelineItem, speed: number): boolean {
	return Math.abs((item.speed ?? 1) - speed) < 1e-9 && !item.speedRamp?.length;
}

function buildRateStretchUpdates(targets: readonly TimelineItem[], speed: number) {
	return targets.map((candidate) => {
		const sourceFps = candidate.sourceFps ?? timelineStore.fps;
		const currentSpeed = candidate.speed ?? 1;
		const sourceFrames =
			candidate.sourceStart !== undefined && candidate.sourceEnd !== undefined
				? Math.max(1, candidate.sourceEnd - candidate.sourceStart)
				: timelineToSourceFrames(
						candidate.durationInFrames,
						currentSpeed,
						timelineStore.fps,
						sourceFps
					);
		const durationInFrames = Math.max(
			1,
			sourceToTimelineFrames(sourceFrames, speed, sourceFps, timelineStore.fps)
		);
		return {
			id: candidate.id,
			patch: {
				speed,
				speedRamp: undefined,
				...retimedAnimation(candidate, durationInFrames)
			} satisfies Partial<TimelineItem>
		};
	});
}

/** Rate-stretch synchronized A/V while keeping the source window and start fixed. */
export function setItemSpeed(id: string, speed: number): boolean {
	if (!Number.isFinite(speed)) return false;
	const { targets, locked } = synchronizedMediaTargets([id]);
	const clamped = clampSpeed(speed);
	if (locked || targets.every((item) => hasConstantSpeed(item, clamped))) return false;
	const updates = buildRateStretchUpdates(targets, clamped);
	if (updatesIntroduceExclusiveTrackOverlap(timelineStore.items, updates)) return false;
	execute('SET_ITEM_SPEED', () => {
		timelineStore._updateItems(updates);
		pruneInvalidTransitions();
	});
	return true;
}

export interface SetItemsSpeedResult {
	changed: number;
	locked: number;
	noop: number;
}

/** Apply a rate stretch during an inspector gesture without growing undo history. */
export function setItemsSpeedLive(itemIds: string[], speed: number): SetItemsSpeedResult {
	const clamped = clampSpeed(speed);
	if (!Number.isFinite(clamped)) return { changed: 0, locked: 0, noop: 0 };
	const { targets, locked } = synchronizedMediaTargets(itemIds);
	const toUpdate = targets.filter((item) => !hasConstantSpeed(item, clamped));
	const noop = targets.length - toUpdate.length;
	if (toUpdate.length === 0 || locked > 0) return { changed: 0, locked, noop };
	const updates = buildRateStretchUpdates(toUpdate, clamped);
	if (updatesIntroduceExclusiveTrackOverlap(timelineStore.items, updates)) {
		return { changed: 0, locked, noop: 0 };
	}
	timelineStore._updateItems(updates);
	pruneInvalidTransitions();
	return { changed: toUpdate.length, locked, noop };
}

export interface SpeedRampEditResult {
	changed: string[];
	occupied?: number;
	locked: number;
	pointId?: string;
}

function speedRampUpdate(
	candidate: TimelineItem,
	speedRamp: SpeedRampPoint[]
): Partial<TimelineItem> {
	const nextItem = { ...candidate, speedRamp };
	const durationInFrames = Math.max(
		1,
		Math.round(variableSpeedDurationInFrames(nextItem, timelineStore.fps))
	);
	return { speedRamp, ...retimedAnimation(candidate, durationInFrames) };
}

/** Add one source-anchored speed point at an absolute timeline frame. */
export function addItemsSpeedPoint(itemIds: string[], timelineFrame: number): SpeedRampEditResult {
	const { targets, locked } = synchronizedMediaTargets(itemIds);
	if (targets.length === 0 || locked > 0) return { changed: [], locked };
	const pointId = crypto.randomUUID();
	const startId = crypto.randomUUID();
	const endId = crypto.randomUUID();
	const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	let occupied = 0;
	for (const candidate of targets) {
		if (
			timelineFrame < candidate.from ||
			timelineFrame > candidate.from + candidate.durationInFrames
		) {
			continue;
		}
		const sourceStart = candidate.sourceStart ?? 0;
		const sourceEnd = candidate.sourceEnd;
		if (sourceEnd === undefined || sourceEnd <= sourceStart) continue;
		const sourceFrame = Math.max(
			sourceStart,
			Math.min(
				sourceEnd,
				Math.round(
					timelineOffsetToSourceFrame(candidate, timelineFrame - candidate.from, timelineStore.fps)
				)
			)
		);
		const existing = candidate.speedRamp ?? [];
		if (existing.some((point) => point.sourceFrame === sourceFrame)) {
			occupied += 1;
			continue;
		}
		const baseSpeed = candidate.speed ?? 1;
		const initial =
			existing.length > 0
				? existing
				: [
						{
							id: sourceFrame === sourceStart ? pointId : startId,
							sourceFrame: sourceStart,
							speed: baseSpeed,
							easing: 'linear' as const
						},
						{
							id: sourceFrame === sourceEnd ? pointId : endId,
							sourceFrame: sourceEnd,
							speed: baseSpeed,
							easing: 'linear' as const
						}
					];
		const speedRamp = initial.some((point) => point.sourceFrame === sourceFrame)
			? initial
			: [
					...initial,
					{
						id: pointId,
						sourceFrame,
						speed: baseSpeed,
						easing: 'linear' as const
					}
				].sort((left, right) => left.sourceFrame - right.sourceFrame);
		updates.push({
			id: candidate.id,
			patch: speedRampUpdate(candidate, speedRamp)
		});
	}
	if (updates.length === 0) return { changed: [], locked, pointId, occupied };
	execute('ADD_ITEMS_SPEED_POINT', () => {
		timelineStore._updateItems(updates);
		pruneInvalidTransitions();
	});
	return { changed: updates.map((update) => update.id), locked, pointId, occupied };
}

export function speedPointSourceFrameRange(
	item: TimelineItem,
	pointId: string
): { min: number; max: number } | null {
	const points = [...(item.speedRamp ?? [])].sort((a, b) => a.sourceFrame - b.sourceFrame);
	const index = points.findIndex((point) => point.id === pointId);
	if (index < 0) return null;
	const min = Math.ceil(
		Math.max(item.sourceStart ?? 0, index > 0 ? points[index - 1]!.sourceFrame + 1 : 0)
	);
	const max = Math.floor(
		Math.min(
			item.sourceEnd ?? points.at(-1)!.sourceFrame,
			index < points.length - 1 ? points[index + 1]!.sourceFrame - 1 : Infinity
		)
	);
	return min <= max ? { min, max } : null;
}

export function updateItemsSpeedPoint(
	itemIds: string[],
	pointId: string,
	patch: { sourceFrame?: number; speed?: number; easing?: EasingType }
): SpeedRampEditResult {
	const { targets, locked } = synchronizedMediaTargets(itemIds);
	if (targets.length === 0 || locked > 0) return { changed: [], locked, pointId };
	const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const candidate of targets) {
		const current = candidate.speedRamp ?? [];
		const currentPoint = current.find((point) => point.id === pointId);
		if (!currentPoint) continue;
		if (patch.sourceFrame !== undefined && !Number.isFinite(patch.sourceFrame)) continue;
		const range = speedPointSourceFrameRange(candidate, pointId);
		if (patch.sourceFrame !== undefined && !range) continue;
		const nextSourceFrame =
			patch.sourceFrame === undefined
				? currentPoint.sourceFrame
				: Math.max(range!.min, Math.min(range!.max, Math.round(patch.sourceFrame)));
		const nextSpeed = patch.speed === undefined ? currentPoint.speed : clampSpeed(patch.speed);
		const nextEasing = patch.easing ?? currentPoint.easing;
		if (
			nextSourceFrame === currentPoint.sourceFrame &&
			nextSpeed === currentPoint.speed &&
			nextEasing === currentPoint.easing
		)
			continue;
		const speedRamp = current.map((point): SpeedRampPoint => {
			if (point.id !== pointId) return point;
			const moved = { ...point, sourceFrame: nextSourceFrame, speed: nextSpeed };
			if (nextEasing === point.easing) return moved;
			// A named curve replaces any custom curve parameters.
			const { easingConfig: _custom, ...rest } = moved;
			return { ...rest, easing: nextEasing };
		});
		updates.push({
			id: candidate.id,
			patch: speedRampUpdate(candidate, speedRamp)
		});
	}
	if (updates.length === 0) return { changed: [], locked, pointId };
	execute('UPDATE_ITEMS_SPEED_POINT', () => {
		timelineStore._updateItems(updates);
		pruneInvalidTransitions();
	});
	return { changed: updates.map((update) => update.id), locked, pointId };
}

export function removeItemsSpeedPoint(itemIds: string[], pointId: string): SpeedRampEditResult {
	const { targets, locked } = synchronizedMediaTargets(itemIds);
	if (targets.length === 0 || locked > 0) return { changed: [], locked, pointId };
	const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const candidate of targets) {
		const current = candidate.speedRamp ?? [];
		const speedRamp = current.filter((point) => point.id !== pointId);
		if (speedRamp.length === current.length) continue;
		updates.push({
			id: candidate.id,
			patch: speedRampUpdate(candidate, speedRamp)
		});
	}
	if (updates.length === 0) return { changed: [], locked, pointId };
	execute('REMOVE_ITEMS_SPEED_POINT', () => {
		timelineStore._updateItems(updates);
		pruneInvalidTransitions();
	});
	return { changed: updates.map((update) => update.id), locked, pointId };
}

export interface SetItemsVolumeResult {
	changed: number;
	locked: number;
}

export function setItemsVolume(itemIds: string[], volume: number): SetItemsVolumeResult {
	const clamped = Math.max(0, Math.min(1, volume));
	if (!Number.isFinite(clamped)) return { changed: 0, locked: 0 };
	const { targets: toUpdate, locked } = synchronizedMediaTargets(itemIds);
	if (toUpdate.length === 0 || locked > 0) return { changed: 0, locked };
	execute('SET_ITEMS_VOLUME', () => {
		timelineStore._updateItems(
			toUpdate.map((candidate) => ({
				id: candidate.id,
				patch: { volume: clamped }
			}))
		);
	});
	return { changed: toUpdate.length, locked };
}

export function setCurrentFrame(frame: number): void {
	// Playhead moves are not undoable — they're navigation, not edits.
	if (timelineStore.seekLocked) return;
	editorSession.clock.seek(frame);
}
