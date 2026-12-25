import type { TimelineItem } from '../../project/types';
import { trimClipCaptions } from '../../transcript/split-transcript-captions';
import { execute } from '../commands/command-store.svelte';
import { planRippleTrimGesture, planTrimGesture } from '../edit-gesture';
import { timelineStore } from '../stores/timeline-store.svelte';
import { getSynchronizedLinkedItems } from '../utils/linked-items';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { clampToAdjacentItems, clampTrimAmount, type TrimHandle } from '../utils/trim-utils';
import {
	propagateInsertedGapToSyncLockedTracks,
	propagateRemovedIntervalsToSyncLockedTracks,
	syncLockCutsForRemovedIntervals,
	type SyncLockCut,
	type TimeInterval
} from './sync-lock-ripple';
import { pruneInvalidTransitions } from './transitions.svelte';
import { transitionsStore } from './transitions-store.svelte';

export type TrimEdgeFailureCode = 'missing' | 'locked' | 'limit' | 'rejected';

export type TrimEdgeResult =
	| {
			ok: true;
			trimmed: string[];
			shifted: string[];
			syncLockCuts: SyncLockCut[];
			changed: boolean;
	  }
	| {
			ok: false;
			code: TrimEdgeFailureCode;
			itemId?: string;
			limitFrame?: number;
			message?: string;
	  };

function tighterDelta(current: number, candidate: number): number {
	if (current > 0) return Math.max(0, Math.min(current, candidate));
	if (current < 0) return Math.min(0, Math.max(current, candidate));
	return 0;
}

function trimLimitReason(params: {
	item: TimelineItem;
	participants: TimelineItem[];
	edge: TrimHandle;
	requestedDelta: number;
	achievedDelta: number;
	minFromDelta: number;
	ripple: boolean;
}): string {
	const { item, participants, edge, requestedDelta, achievedDelta, minFromDelta, ripple } = params;
	if (
		!ripple &&
		edge === 'start' &&
		requestedDelta < minFromDelta &&
		achievedDelta === minFromDelta
	) {
		return 'timeline start';
	}
	const fps = timelineStore.fps;
	let sourceDelta = requestedDelta;
	for (const participant of participants) {
		sourceDelta = tighterDelta(
			sourceDelta,
			clampTrimAmount(participant, edge, sourceDelta, fps).clampedAmount
		);
	}
	if (sourceDelta !== requestedDelta && achievedDelta === sourceDelta) {
		const minDurationDelta =
			edge === 'start' ? item.durationInFrames - 1 : -(item.durationInFrames - 1);
		if (
			(edge === 'start' && requestedDelta > 0 && achievedDelta === minDurationDelta) ||
			(edge === 'end' && requestedDelta < 0 && achievedDelta === minDurationDelta)
		) {
			return 'minimum clip duration (1 frame)';
		}
		return 'available source media';
	}
	if (!ripple) {
		const participantIds = new Set(participants.map((participant) => participant.id));
		let adjacentDelta = sourceDelta;
		for (const participant of participants) {
			adjacentDelta = tighterDelta(
				adjacentDelta,
				clampToAdjacentItems(participant, edge, adjacentDelta, timelineStore.items, participantIds)
			);
		}
		if (adjacentDelta !== sourceDelta && achievedDelta === adjacentDelta) {
			return 'adjacent clip; pass ripple: true to move later clips';
		}
	}
	return 'transition or keyframe constraint';
}

function prepareTrim(
	itemId: string,
	edge: TrimHandle,
	frame: number,
	options: { ripple?: boolean; shortenOnly?: boolean } = {}
):
	| {
			ok: true;
			noop: true;
			trimmed: string[];
	  }
	| {
			ok: true;
			noop: false;
			participants: TimelineItem[];
			updates: Array<{ id: string; patch: Partial<TimelineItem> }>;
			moves: Array<{ id: string; from: number }>;
			shift: number;
			ripple: boolean;
			transitions: typeof transitionsStore.list;
	  }
	| {
			ok: false;
			code: TrimEdgeFailureCode;
			itemId?: string;
			limitFrame?: number;
			message?: string;
	  } {
	const item = timelineStore.itemById.get(itemId);
	if (!item) return { ok: false, code: 'missing', itemId };
	if (
		options.shortenOnly &&
		(!['video', 'audio', 'image', 'composition'].includes(item.type) ||
			frame <= item.from ||
			frame >= item.from + item.durationInFrames)
	) {
		return { ok: false, code: 'rejected', itemId };
	}
	const ripple = options.ripple === true;
	const participants = getSynchronizedLinkedItems(timelineStore.items, itemId);
	const ids = new Set(participants.map((participant) => participant.id));
	for (const candidate of timelineStore.items) {
		if (
			(ids.has(candidate.id) ||
				(candidate.captionSource && ids.has(candidate.captionSource.clipId))) &&
			isTrackEffectivelyLocked(candidate.trackId, timelineStore.tracks)
		) {
			return { ok: false, code: 'locked', itemId: candidate.id };
		}
	}

	const originalEdge = edge === 'start' ? item.from : item.from + item.durationInFrames;
	const requestedDelta = frame - originalEdge;
	if (requestedDelta === 0) {
		return { ok: true, noop: true, trimmed: participants.map((participant) => participant.id) };
	}

	if (ripple) {
		const transitions = transitionsStore.list;
		const plan = planRippleTrimGesture(
			item,
			edge,
			requestedDelta,
			timelineStore.items,
			timelineStore.fps,
			[],
			0,
			transitions
		);
		const nextDuration = plan.patch.durationInFrames ?? item.durationInFrames;
		const achievedDelta =
			edge === 'start'
				? item.durationInFrames - nextDuration
				: nextDuration - item.durationInFrames;
		const achievedEdge = originalEdge + achievedDelta;
		if (achievedEdge !== frame) {
			const reason = trimLimitReason({
				item,
				participants,
				edge,
				requestedDelta,
				achievedDelta,
				minFromDelta: 0,
				ripple: true
			});
			return {
				ok: false,
				code: 'limit',
				itemId,
				limitFrame: achievedEdge,
				message: `Cannot trim ${edge} of ${itemId} to frame ${frame}; furthest reachable frame is ${achievedEdge} (${reason}).`
			};
		}
		for (const move of plan.moves) {
			const movedItem = timelineStore.itemById.get(move.id);
			if (movedItem && isTrackEffectivelyLocked(movedItem.trackId, timelineStore.tracks)) {
				return { ok: false, code: 'locked', itemId: move.id };
			}
		}
		const shift = edge === 'end' ? achievedDelta : -achievedDelta;
		return {
			ok: true,
			noop: false,
			participants,
			updates: [{ id: item.id, patch: plan.patch }, ...(plan.linkedPatches ?? [])],
			moves: plan.moves,
			shift,
			ripple: true,
			transitions
		};
	}

	const minFromDelta =
		edge === 'start' ? Math.max(...participants.map((participant) => -participant.from)) : 0;
	const boundedDelta =
		edge === 'start' && requestedDelta < minFromDelta ? minFromDelta : requestedDelta;
	const transitions = transitionsStore.list.filter(
		(transition) => !ids.has(edge === 'start' ? transition.toItemId : transition.fromItemId)
	);
	const plan = planTrimGesture(
		item,
		edge,
		boundedDelta,
		timelineStore.items,
		timelineStore.fps,
		[],
		0,
		transitions
	);
	const achievedEdge =
		edge === 'start'
			? (plan.patch.from ?? item.from)
			: item.from + (plan.patch.durationInFrames ?? item.durationInFrames);
	if (achievedEdge !== frame) {
		const reason = trimLimitReason({
			item,
			participants,
			edge,
			requestedDelta,
			achievedDelta: achievedEdge - originalEdge,
			minFromDelta,
			ripple: false
		});
		return {
			ok: false,
			code: 'limit',
			itemId,
			limitFrame: achievedEdge,
			message: `Cannot trim ${edge} of ${itemId} to frame ${frame}; furthest reachable frame is ${achievedEdge} (${reason}).`
		};
	}
	return {
		ok: true,
		noop: false,
		participants,
		updates: [{ id: item.id, patch: plan.patch }, ...(plan.linkedPatches ?? [])],
		moves: [],
		shift: 0,
		ripple: false,
		transitions
	};
}

export function canTrimItemToPlayhead(itemId: string, edge: TrimHandle): boolean {
	return prepareTrim(itemId, edge, timelineStore.currentFrame, { shortenOnly: true }).ok;
}

/** A trim leaves the rest of the sequence in place and keeps the selected clip's identity. */
export function trimItemToPlayhead(itemId: string, edge: TrimHandle): boolean {
	return trimItemEdge(itemId, edge, timelineStore.currentFrame, { shortenOnly: true }).ok;
}

/** Exact-frame trim shared by the UI playhead action and external editor commands. */
export function trimItemToFrame(
	itemId: string,
	edge: TrimHandle,
	frame: number,
	options?: { ripple?: boolean }
): boolean {
	return trimItemEdge(itemId, edge, frame, options).ok;
}

/** Exact-frame trim supporting shortening, extending, optional ripple, and limit reporting. */
export function trimItemEdge(
	itemId: string,
	edge: TrimHandle,
	frame: number,
	options: { ripple?: boolean; shortenOnly?: boolean } = {}
): TrimEdgeResult {
	const plan = prepareTrim(itemId, edge, frame, options);
	if (!plan.ok) return plan;
	if (plan.noop) {
		return { ok: true, trimmed: plan.trimmed, shifted: [], syncLockCuts: [], changed: false };
	}

	const editedTrackIds = new Set(plan.participants.map((participant) => participant.trackId));
	// Later content moves at the edge that changed, so overlays keep their place over the picture.
	const cutFrame =
		edge === 'start'
			? Math.min(...plan.participants.map((participant) => participant.from))
			: Math.min(
					...plan.participants.map((participant) => participant.from + participant.durationInFrames)
				);
	const participantIds = new Set(plan.participants.map((participant) => participant.id));
	const attachedCaption = (candidate: TimelineItem): boolean =>
		candidate.captionSource !== undefined && participantIds.has(candidate.captionSource.clipId);
	const ignoredItemIds = new Set([
		...participantIds,
		...plan.moves.map((move) => move.id),
		...timelineStore.items.filter(attachedCaption).map((candidate) => candidate.id)
	]);
	const removedInterval: TimeInterval[] = [];
	if (plan.ripple && plan.shift < 0) {
		const start = edge === 'start' ? cutFrame : cutFrame + plan.shift;
		removedInterval.push({ start, end: start - plan.shift });
	}
	const syncLockCuts =
		removedInterval.length > 0
			? syncLockCutsForRemovedIntervals({
					items: timelineStore.items,
					tracks: timelineStore.tracks,
					editedTrackIds,
					intervals: removedInterval,
					ignoredItemIds
				})
			: [];

	const before = new Map(timelineStore.items.map((candidate) => [candidate.id, candidate.from]));
	const commandType = plan.ripple
		? 'RIPPLE_EDIT'
		: edge === 'start'
			? 'TRIM_ITEM_START'
			: 'TRIM_ITEM_END';
	execute(commandType, () => {
		let items: TimelineItem[] = timelineStore.items;
		for (const update of plan.updates) {
			const original = timelineStore.itemById.get(update.id)!;
			const trimmed = { ...original, ...update.patch };
			if (!plan.ripple || edge === 'end') {
				items = trimClipCaptions(items, original, trimmed, timelineStore.fps);
				continue;
			}
			// A rippled start keeps the clip's position, so cut the captions where the words were,
			// then move them with the picture.
			const kept = { ...trimmed, from: original.from - plan.shift };
			items = trimClipCaptions(items, original, kept, timelineStore.fps).map((candidate) =>
				candidate.captionSource?.clipId === original.id
					? { ...candidate, from: candidate.from + plan.shift }
					: candidate
			);
		}
		const updates = new Map(plan.updates.map((update) => [update.id, update.patch]));
		for (const move of plan.moves) {
			updates.set(move.id, { ...(updates.get(move.id) ?? {}), from: move.from });
		}
		timelineStore._setItems(
			items.map((candidate) =>
				updates.has(candidate.id) ? { ...candidate, ...updates.get(candidate.id) } : candidate
			)
		);
		if (plan.ripple) {
			if (plan.shift > 0) {
				propagateInsertedGapToSyncLockedTracks({
					editedTrackIds,
					cutFrame,
					amount: plan.shift,
					ignoredItemIds
				});
			} else if (plan.shift < 0 && removedInterval.length > 0) {
				propagateRemovedIntervalsToSyncLockedTracks({
					editedTrackIds,
					intervals: removedInterval,
					ignoredItemIds
				});
			}
			pruneInvalidTransitions();
		} else {
			transitionsStore.setAll(plan.transitions);
		}
		return true;
	});

	const trimmed = plan.updates.map((update) => update.id);
	const trimmedIds = new Set(trimmed);
	const shifted = plan.ripple
		? timelineStore.items
				.filter(
					(candidate) =>
						!trimmedIds.has(candidate.id) &&
						before.has(candidate.id) &&
						before.get(candidate.id) !== candidate.from
				)
				.map((candidate) => candidate.id)
		: [];
	return { ok: true, trimmed, shifted, syncLockCuts, changed: true };
}
