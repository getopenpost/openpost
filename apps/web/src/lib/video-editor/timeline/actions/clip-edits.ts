/*
 * Clip edits shared by editor commands (keyboard, menus, inspector) and the
 * connected agent. Each action owns its admission rules and reports a result
 * code instead of a message, so every caller words failures its own way.
 */
import type { TimelineItem } from '../../project/types';
import { timelineStore } from '../stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { updatesIntroduceExclusiveTrackOverlap } from '../track-occupancy';
import {
	duplicateItems,
	moveItems,
	removeItems,
	rippleDeleteItems,
	setItemsVolume,
	splitItemsAtFrame,
	updateItemProperties
} from './items';
import {
	setClipsSpeedAction,
	setClipsSpeedRampAction,
	type ClipSpeedActionResult,
	type ClipSpeedRampActionResult,
	type SpeedRampPointInput
} from './speed-change';
import { setAnimatedProperties } from './keyframes';
import { trimItemEdge, type TrimEdgeFailureCode } from './trim-playhead';
import type { SyncLockCut } from './sync-lock-ripple';

export type TimelineActionResult<T extends object, C extends string> =
	| ({ ok: true } & T)
	| { ok: false; code: C; itemId?: string };

type TargetFailure = 'missing' | 'locked';

/** The linked expansion of `itemIds`, or the first missing or locked target. */
function editableTargets(
	itemIds: readonly string[],
	includeLinked: boolean
): TimelineActionResult<{ targets: TimelineItem[] }, TargetFailure> {
	const ids = includeLinked
		? expandSelectionWithLinkedItems(timelineStore.items, [...itemIds])
		: [...itemIds];
	const targets: TimelineItem[] = [];
	for (const id of ids) {
		const item = timelineStore.itemById.get(id);
		if (!item) return { ok: false, code: 'missing', itemId: id };
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
			return { ok: false, code: 'locked', itemId: id };
		targets.push(item);
	}
	return { ok: true, targets };
}

function inside(item: TimelineItem, frame: number): boolean {
	return frame > item.from && frame < item.from + item.durationInFrames;
}

export type SplitClipsFailure =
	| TargetFailure
	| 'outside-clip'
	| 'outside-linked'
	| 'incomplete'
	| 'nothing-split';

/**
 * Splits clips at `frame`. Without ids every unlocked clip under the frame is
 * split. `exact` requires every listed clip (and linked companion) to be
 * editable, to contain the frame and to split.
 */
export function splitClips(input: {
	itemIds: readonly string[];
	frame: number;
	includeLinked: boolean;
	exact?: boolean;
}): TimelineActionResult<{ left: string[]; right: string[] }, SplitClipsFailure> {
	const ids = input.includeLinked
		? expandSelectionWithLinkedItems(timelineStore.items, [...input.itemIds])
		: [...input.itemIds];
	if (input.exact) {
		const checked = editableTargets(ids, false);
		if (!checked.ok) return checked;
		for (const id of input.itemIds) {
			const item = timelineStore.itemById.get(id);
			if (item && !inside(item, input.frame))
				return { ok: false, code: 'outside-clip', itemId: id };
		}
		const outside = checked.targets.find((item) => !inside(item, input.frame));
		if (outside) return { ok: false, code: 'outside-linked', itemId: outside.id };
	}
	const result = splitItemsAtFrame(input.frame, input.itemIds.length ? ids : undefined);
	if (input.exact && ids.some((id) => !result.left.includes(id)))
		return { ok: false, code: 'incomplete' };
	return result.right.length > 0 ? { ok: true, ...result } : { ok: false, code: 'nothing-split' };
}

/** Removes clips, closing the gap across edited and sync-locked tracks when `ripple`. */
export function deleteClips(input: {
	itemIds: readonly string[];
	ripple: boolean;
	includeLinked: boolean;
}): TimelineActionResult<
	{ removed: string[]; shifted: string[]; syncLockCuts: SyncLockCut[] },
	'nothing-removed'
> {
	const before = new Map(timelineStore.items.map((item) => [item.id, item.from]));
	const { removed, syncLockCuts } = input.ripple
		? rippleDeleteItems([...input.itemIds], input.includeLinked)
		: { removed: removeItems([...input.itemIds], input.includeLinked), syncLockCuts: [] };
	if (removed.length === 0) return { ok: false, code: 'nothing-removed' };
	const shifted = input.ripple
		? timelineStore.items
				.filter((item) => before.has(item.id) && before.get(item.id) !== item.from)
				.map((item) => item.id)
		: [];
	return { ok: true, removed, shifted, syncLockCuts };
}

export type MoveClipFailure =
	| TargetFailure
	| 'track-unavailable'
	| 'track-incompatible'
	| 'before-start'
	| 'occupied';

/** Moves a clip, and its linked companions by the same offset, to a frame and track. */
export function moveClip(input: {
	itemId: string;
	frame: number;
	trackId: string;
}): TimelineActionResult<{ moved: string[] }, MoveClipFailure> {
	const primary = editableTargets([input.itemId], false);
	if (!primary.ok) return primary;
	const current = primary.targets[0]!;
	const track = timelineStore.tracks.find((candidate) => candidate.id === input.trackId);
	if (!track || track.isGroup || isTrackEffectivelyLocked(input.trackId, timelineStore.tracks))
		return { ok: false, code: 'track-unavailable' };
	if ((track.kind === 'audio') !== (current.type === 'audio'))
		return { ok: false, code: 'track-incompatible' };
	const delta = input.frame - current.from;
	const companions = editableTargets([input.itemId], true);
	if (!companions.ok) return companions;
	const moves = companions.targets.map((item) => ({
		id: item.id,
		from: item.from + delta,
		trackId: item.id === input.itemId ? input.trackId : item.trackId
	}));
	if (moves.some((move) => move.from < 0)) return { ok: false, code: 'before-start' };
	if (
		updatesIntroduceExclusiveTrackOverlap(
			timelineStore.items,
			moves.map((move) => ({
				id: move.id,
				patch: { from: move.from, trackId: move.trackId }
			}))
		)
	)
		return { ok: false, code: 'occupied' };
	moveItems(moves);
	return { ok: true, moved: moves.map((move) => move.id) };
}

export type TrimClipResult =
	| {
			ok: true;
			trimmed: string[];
			shifted?: string[];
			syncLockCuts?: SyncLockCut[];
	  }
	| {
			ok: false;
			code: TrimEdgeFailureCode;
			itemId?: string;
			limitFrame?: number;
			message?: string;
	  };

/** Trims or extends one clip edge to a timeline frame, optionally rippling later clips. */
export function trimClip(input: {
	itemId: string;
	edge: 'start' | 'end';
	frame: number;
	ripple?: boolean;
}): TrimClipResult {
	const result = trimItemEdge(input.itemId, input.edge, input.frame, { ripple: input.ripple });
	if (!result.ok) return result;
	return {
		ok: true,
		trimmed: result.trimmed,
		...(result.shifted.length > 0 && { shifted: result.shifted }),
		...(result.syncLockCuts.length > 0 && { syncLockCuts: result.syncLockCuts })
	};
}

/** Duplicates clips after themselves or onto new tracks above them. */
export function duplicateClips(input: {
	itemIds: readonly string[];
	includeLinked: boolean;
	placement: 'after' | 'above';
}): TimelineActionResult<{ created: string[] }, TargetFailure | 'rejected'> {
	const checked = editableTargets(input.itemIds, input.includeLinked);
	if (!checked.ok) return checked;
	const targets = checked.targets.map((item) => item.id);
	const created = duplicateItems(targets, { placement: input.placement });
	return created.length === targets.length
		? { ok: true, created }
		: { ok: false, code: 'rejected' };
}

/** Changes playback rate for one or many clips, rippling later clips by default. */
export function setClipSpeed(input: {
	itemId?: string;
	itemIds?: readonly string[];
	rate: number;
	ripple?: boolean;
}): ClipSpeedActionResult {
	const itemIds = [...(input.itemId ? [input.itemId] : []), ...(input.itemIds ?? [])];
	return setClipsSpeedAction({ itemIds, rate: input.rate, ripple: input.ripple });
}

/** Sets or clears a speed ramp for one or many clips, rippling later clips by default. */
export function setClipSpeedRamp(input: {
	itemId?: string;
	itemIds?: readonly string[];
	points: readonly SpeedRampPointInput[];
	easing?: import('../../project/types').NamedEasing;
	ripple?: boolean;
}): ClipSpeedRampActionResult {
	const itemIds = [...(input.itemId ? [input.itemId] : []), ...(input.itemIds ?? [])];
	return setClipsSpeedRampAction({
		itemIds,
		points: input.points,
		easing: input.easing,
		ripple: input.ripple
	});
}

const TRANSFORM_FIELDS = ['x', 'y', 'width', 'height', 'rotation', 'opacity'] as const;

export interface ItemTransformPatch {
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	rotation?: number;
	opacity?: number;
}

/**
 * Sets transform fields of a visual item at a timeline frame. A keyed
 * property receives a key there instead of a static value its animation hides.
 */
export function transformItem(input: {
	itemId: string;
	frame: number;
	transform: ItemTransformPatch;
}): TimelineActionResult<
	{ changed: string[] },
	TargetFailure | 'no-visual' | 'parented' | 'empty' | 'rejected'
> {
	const checked = editableTargets([input.itemId], false);
	if (!checked.ok) return checked;
	const item = checked.targets[0]!;
	if (item.type === 'audio') return { ok: false, code: 'no-visual' };
	if (item.transformParent) return { ok: false, code: 'parented' };
	const values: Partial<Record<keyof ItemTransformPatch, number>> = {};
	for (const key of TRANSFORM_FIELDS) {
		const value = input.transform[key];
		if (value !== undefined) values[key] = value;
	}
	if (Object.keys(values).length === 0) return { ok: false, code: 'empty' };
	return setAnimatedProperties(input.itemId, input.frame, values, () => false)
		? { ok: true, changed: [input.itemId] }
		: { ok: false, code: 'rejected' };
}

/** Sets the linear gain (0 to 1) of a clip with audio. */
export function setClipGain(input: {
	itemId: string;
	gain: number;
}): TimelineActionResult<{ changed: string[] }, TargetFailure | 'no-audio' | 'rejected'> {
	const checked = editableTargets([input.itemId], false);
	if (!checked.ok) return checked;
	const item = checked.targets[0]!;
	if (item.type !== 'audio' && item.type !== 'video') return { ok: false, code: 'no-audio' };
	const result = setItemsVolume([input.itemId], input.gain);
	return result.locked || !result.changed
		? { ok: false, code: 'rejected' }
		: { ok: true, changed: [input.itemId] };
}

/** Sets fade-in and fade-out seconds on a clip's audio or picture. */
export function setClipFades(input: {
	itemId: string;
	kind: 'audio' | 'visual';
	fadeInSeconds: number;
	fadeOutSeconds: number;
}): TimelineActionResult<
	{ changed: string[] },
	TargetFailure | 'no-audio' | 'no-visual' | 'too-long' | 'rejected'
> {
	const checked = editableTargets([input.itemId], false);
	if (!checked.ok) return checked;
	const item = checked.targets[0]!;
	if (
		input.kind === 'audio' &&
		((item.type !== 'audio' && item.type !== 'video') || item.audioDetached)
	)
		return { ok: false, code: 'no-audio' };
	if (input.kind === 'visual' && item.type === 'audio') return { ok: false, code: 'no-visual' };
	if (input.fadeInSeconds + input.fadeOutSeconds > item.durationInFrames / timelineStore.fps)
		return { ok: false, code: 'too-long' };
	const patch =
		input.kind === 'audio'
			? { audioFadeIn: input.fadeInSeconds, audioFadeOut: input.fadeOutSeconds }
			: { fadeIn: input.fadeInSeconds, fadeOut: input.fadeOutSeconds };
	return updateItemProperties(input.itemId, patch)
		? { ok: true, changed: [input.itemId] }
		: { ok: false, code: 'rejected' };
}
