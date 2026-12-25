/**
 * Result-coded, undoable timeline actions for Steady, Follow, and Hide.
 * Menus, inspector controls, and agent commands call these actions.
 */
import type { ClipStabilization, HideArea } from '../../motion/types';
import type { TimelineItem } from '../../project/types';
import type { TrackedFrameBox } from '../../media/source-motion/object-tracker';
import { execute } from '../commands/command-store.svelte';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import {
	buildCanvasFollowPoints,
	buildTargetPositionKeyframes,
	buildZoomFollowKeyframes
} from '../../motion/follow-apply';

export interface MotionActionFailure {
	ok: false;
	code: 'missing' | 'locked' | 'invalid';
	itemId?: string;
}

export interface MotionActionSuccess<T extends object = object> {
	ok: true;
	changed: boolean;
}

/** Update stabilization settings on one or more video clips in a single undo step. */
export function applyClipStabilization(
	updates: ReadonlyArray<{ itemId: string; stabilization: ClipStabilization | undefined }>
): (MotionActionSuccess & { itemIds: string[] }) | MotionActionFailure {
	if (updates.length === 0) return { ok: false, code: 'invalid' };
	const resolved: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const { itemId, stabilization } of updates) {
		const item = timelineStore.itemById.get(itemId);
		if (!item) return { ok: false, code: 'missing', itemId };
		if (item.type !== 'video') return { ok: false, code: 'invalid', itemId };
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
			return { ok: false, code: 'locked', itemId };
		}
		resolved.push({ id: item.id, patch: { stabilization } });
	}
	return execute('STABILIZE_CLIPS', () => {
		timelineStore._updateItems(resolved);
		return { ok: true as const, changed: true, itemIds: resolved.map((entry) => entry.id) };
	});
}

/** Upsert, remove, or clear hide areas on a video clip in a single undo step. */
export function applyClipHideAreas(
	itemId: string,
	options: {
		upserts?: readonly HideArea[];
		removeIds?: readonly string[];
		clear?: boolean;
	}
): (MotionActionSuccess & { hideIds: string[]; skippedLockedIds: string[] }) | MotionActionFailure {
	const item = timelineStore.itemById.get(itemId);
	if (!item) return { ok: false, code: 'missing', itemId };
	if (item.type !== 'video') return { ok: false, code: 'invalid', itemId };
	if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
		return { ok: false, code: 'locked', itemId };
	}

	const removeSet = new Set(options.removeIds ?? []);
	let next: HideArea[] = options.clear
		? []
		: (item.hideAreas ?? []).filter((area) => !removeSet.has(area.id));

	const touchedIds: string[] = [];
	for (const area of options.upserts ?? []) {
		touchedIds.push(area.id);
		const existingIndex = next.findIndex((candidate) => candidate.id === area.id);
		if (existingIndex >= 0) {
			next = next.map((candidate, idx) => (idx === existingIndex ? area : candidate));
		} else {
			next = [...next, area];
		}
	}

	const nextHide = next.length > 0 ? next : undefined;
	return execute('EDIT_HIDE_AREAS', () => {
		const patches: Array<{ id: string; patch: Partial<TimelineItem> }> = [
			{ id: item.id, patch: { hideAreas: nextHide } }
		];
		const skippedLockedIds: string[] = [];
		if (item.multicam && item.mediaId) {
			const { groupId, angleId } = item.multicam;
			for (const sibling of timelineStore.items) {
				if (
					sibling.id !== item.id &&
					sibling.type === 'video' &&
					sibling.multicam?.groupId === groupId &&
					sibling.multicam.angleId === angleId &&
					sibling.mediaId === item.mediaId
				) {
					if (isTrackEffectivelyLocked(sibling.trackId, timelineStore.tracks)) {
						skippedLockedIds.push(sibling.id);
					} else {
						patches.push({ id: sibling.id, patch: { hideAreas: nextHide } });
					}
				}
			}
			const composition = sequenceStore.compositionById.get(groupId);
			const angle = composition?.multicam?.angles.find((entry) => entry.id === angleId);
			if (composition && angle) {
				sequenceStore.updateComposition(composition.id, {
					items: composition.items.map((entry) =>
						entry.type === 'video' &&
						entry.trackId === angle.trackId &&
						entry.mediaId === item.mediaId
							? { ...entry, hideAreas: nextHide }
							: entry
					)
				});
			}
		}
		timelineStore._updateItems(patches);
		return { ok: true as const, changed: true, hideIds: touchedIds, skippedLockedIds };
	});
}

/**
 * Write tracked object positions as position keyframes on one or more target
 * items (titles, stickers, shapes, etc.) and/or zoom keyframes on the clip
 * itself, all in a single undo step.
 */
export function applyFollowKeyframes(params: {
	sourceItemId: string;
	samples: readonly TrackedFrameBox[];
	startFrame: number;
	endFrame: number;
	anchorFrame: number;
	targetItemIds?: readonly string[];
	createZoom?: boolean;
	zoom?: number;
	preserveOffset?: boolean;
	canvasWidth: number;
	canvasHeight: number;
}):
	| (MotionActionSuccess & { targetItemIds: string[]; keyframeCount: number })
	| MotionActionFailure {
	const source = timelineStore.itemById.get(params.sourceItemId);
	if (!source) return { ok: false, code: 'missing', itemId: params.sourceItemId };
	if (source.type !== 'video') return { ok: false, code: 'invalid', itemId: source.id };

	const targetIds = [...new Set(params.targetItemIds ?? [])];
	const targets: TimelineItem[] = [];
	for (const targetId of targetIds) {
		const target = timelineStore.itemById.get(targetId);
		if (!target) return { ok: false, code: 'missing', itemId: targetId };
		if (target.type === 'audio' || target.type === 'adjustment') {
			return { ok: false, code: 'invalid', itemId: targetId };
		}
		if (isTrackEffectivelyLocked(target.trackId, timelineStore.tracks)) {
			return { ok: false, code: 'locked', itemId: targetId };
		}
		targets.push(target);
	}
	if (params.createZoom && isTrackEffectivelyLocked(source.trackId, timelineStore.tracks)) {
		return { ok: false, code: 'locked', itemId: source.id };
	}
	if (targets.length === 0 && !params.createZoom) {
		return { ok: false, code: 'invalid', itemId: source.id };
	}

	const points = buildCanvasFollowPoints(
		source,
		params.samples,
		params.startFrame,
		params.endFrame,
		timelineStore.fps,
		params.canvasWidth,
		params.canvasHeight
	);
	if (points.length === 0) return { ok: false, code: 'invalid', itemId: source.id };

	const patches: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	let totalKeys = 0;
	const appliedIds: string[] = [];

	for (const target of targets) {
		const posKeys = buildTargetPositionKeyframes(
			target,
			points,
			params.anchorFrame,
			params.preserveOffset !== false
		);
		if (posKeys.length === 0) continue;
		const existingRangeStart = posKeys[0]!.frame;
		const existingRangeEnd = posKeys.at(-1)!.frame;
		const keptExisting = (target.vectorKeyframes?.position ?? []).filter(
			(kf) => kf.frame < existingRangeStart || kf.frame > existingRangeEnd
		);
		const mergedPosition = [...keptExisting, ...posKeys].sort((a, b) => a.frame - b.frame);
		const nextKeyframes = target.keyframes ? { ...target.keyframes } : undefined;
		if (nextKeyframes) {
			delete nextKeyframes.x;
			delete nextKeyframes.y;
		}
		const separated = target.separatedVectorProperties?.filter((prop) => prop !== 'position');
		patches.push({
			id: target.id,
			patch: {
				animationVersion: 2,
				separatedVectorProperties: separated?.length ? separated : undefined,
				keyframes:
					nextKeyframes && Object.keys(nextKeyframes).length > 0 ? nextKeyframes : undefined,
				vectorKeyframes: {
					...target.vectorKeyframes,
					position: mergedPosition
				}
			}
		});
		totalKeys += posKeys.length;
		appliedIds.push(target.id);
	}

	if (params.createZoom) {
		const zoomKeys = buildZoomFollowKeyframes(
			source,
			points,
			params.zoom ?? 1.8,
			params.canvasWidth,
			params.canvasHeight
		);
		if (zoomKeys.position.length > 0) {
			const rangeStart = zoomKeys.position[0]!.frame;
			const rangeEnd = zoomKeys.position.at(-1)!.frame;
			const keptPos = (source.vectorKeyframes?.position ?? []).filter(
				(kf) => kf.frame < rangeStart || kf.frame > rangeEnd
			);
			const keptScale = (source.vectorKeyframes?.scale ?? []).filter(
				(kf) => kf.frame < rangeStart || kf.frame > rangeEnd
			);
			const nextKeyframes = source.keyframes ? { ...source.keyframes } : undefined;
			if (nextKeyframes) {
				delete nextKeyframes.x;
				delete nextKeyframes.y;
				delete nextKeyframes.scaleX;
				delete nextKeyframes.scaleY;
			}
			patches.push({
				id: source.id,
				patch: {
					animationVersion: 2,
					keyframes:
						nextKeyframes && Object.keys(nextKeyframes).length > 0 ? nextKeyframes : undefined,
					vectorKeyframes: {
						...source.vectorKeyframes,
						position: [...keptPos, ...zoomKeys.position].sort((a, b) => a.frame - b.frame),
						scale: [...keptScale, ...zoomKeys.scale].sort((a, b) => a.frame - b.frame)
					}
				}
			});
			totalKeys += zoomKeys.position.length + zoomKeys.scale.length;
			if (!appliedIds.includes(source.id)) appliedIds.push(source.id);
		}
	}

	if (patches.length === 0) return { ok: false, code: 'invalid', itemId: source.id };

	return execute('FOLLOW_OBJECT', () => {
		timelineStore._updateItems(patches);
		return {
			ok: true as const,
			changed: true,
			targetItemIds: appliedIds,
			keyframeCount: totalKeys
		};
	});
}
