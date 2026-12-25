/**
 * Sync-lock ripple propagation for edits that insert or remove timeline time.
 *
 * Ported from FreeCut (MIT) - stores/actions/sync-lock-ripple.ts.
 */

import type { TimelineItem, TimelineTrack } from '../../project/types';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackSyncLockEnabled } from '../utils/track-sync-lock';
import { effectiveMediaTracks } from '../utils/track-groups';
import { transitionsStore } from './transitions-store.svelte';

export interface RipplePropagationResult {
	affectedIds: string[];
	removedIds: string[];
}

export interface TimeInterval {
	start: number;
	end: number;
}

function uniqueIds(ids: string[]): string[] {
	return Array.from(new Set(ids));
}

export function normalizeRippleIntervals(intervals: TimeInterval[]): TimeInterval[] {
	const sorted = intervals
		.map((interval) => ({
			start: Math.max(0, Math.round(interval.start)),
			end: Math.max(0, Math.round(interval.end))
		}))
		.filter((interval) => interval.end > interval.start)
		.sort((left, right) => left.start - right.start);
	if (sorted.length === 0) return [];

	const merged: TimeInterval[] = [{ ...sorted[0] }];
	for (let index = 1; index < sorted.length; index += 1) {
		const current = sorted[index];
		const previous = merged[merged.length - 1];
		if (!current || !previous) continue;
		if (current.start <= previous.end) {
			previous.end = Math.max(previous.end, current.end);
			continue;
		}
		merged.push({ ...current });
	}
	return merged;
}

function candidateTrackIdsFromState(
	items: TimelineItem[],
	tracks: TimelineTrack[],
	editedTrackIds: ReadonlySet<string>
): string[] {
	const effectiveTracks = effectiveMediaTracks(tracks);
	const trackIds = new Set<string>();
	for (const track of effectiveTracks) {
		if (!editedTrackIds.has(track.id) && isTrackSyncLockEnabled(track)) trackIds.add(track.id);
	}
	for (const item of items) {
		if (editedTrackIds.has(item.trackId) || trackIds.has(item.trackId)) continue;
		const track = effectiveTracks.find((candidate) => candidate.id === item.trackId);
		if (isTrackSyncLockEnabled(track)) trackIds.add(item.trackId);
	}
	return [...trackIds];
}

/** Content a ripple removal cuts from one clip on a sync-locked track. */
export interface SyncLockCut {
	itemId: string;
	label: string;
	frames: number;
}

/**
 * What removing `intervals` will cut from clips on sync-locked tracks, read
 * before the edit runs so the editor can name the side effect.
 */
export function syncLockCutsForRemovedIntervals(params: {
	items: TimelineItem[];
	tracks: TimelineTrack[];
	editedTrackIds: ReadonlySet<string>;
	intervals: TimeInterval[];
	ignoredItemIds?: ReadonlySet<string>;
}): SyncLockCut[] {
	const intervals = normalizeRippleIntervals(params.intervals);
	if (!intervals.length) return [];
	const tracks = candidateTrackIdsFromState(params.items, params.tracks, params.editedTrackIds);
	const itemsByTrack = Map.groupBy(params.items, (item) => item.trackId);
	const ignored = params.ignoredItemIds;
	const cuts: SyncLockCut[] = [];
	// Merged intervals never overlap. Measure in the original timeline so earlier
	// cuts cannot shift either edge of a later one.
	for (const trackId of tracks) {
		const items = itemsByTrack.get(trackId);
		if (!items) continue;
		items.sort((a, b) => a.from - b.from);
		let first = 0;
		for (const item of items) {
			if (ignored?.has(item.id)) continue;
			while (first < intervals.length && intervals[first]!.end <= item.from) first++;
			const end = item.from + item.durationInFrames;
			let frames = 0;
			for (let i = first; i < intervals.length; i++) {
				const interval = intervals[i]!;
				if (interval.start >= end) break;
				frames += Math.min(end, interval.end) - Math.max(item.from, interval.start);
			}
			if (frames > 0) cuts.push({ itemId: item.id, label: item.label, frames });
		}
	}
	return cuts;
}

function splitItemWithBookkeeping(
	itemId: string,
	splitFrame: number,
	preservedLinkedGroups: ReadonlySet<string>
): { leftItem: TimelineItem; rightItem: TimelineItem } | null {
	const current = timelineStore.itemById.get(itemId);
	if (!current) return null;
	const originalLinkedGroupId = current.linkedGroupId;
	const result = timelineStore._splitItem(itemId, splitFrame);
	if (!result) return null;

	transitionsStore.setAll(
		transitionsStore.list.map((transition) =>
			transition.fromItemId === itemId
				? { ...transition, fromItemId: result.rightItem.id }
				: transition
		)
	);

	if (originalLinkedGroupId && !preservedLinkedGroups.has(originalLinkedGroupId)) {
		timelineStore._updateItems([
			{ id: result.leftItem.id, patch: { linkedGroupId: undefined } },
			{ id: result.rightItem.id, patch: { linkedGroupId: undefined } }
		]);
	}
	return result;
}

function linkedGroupsWithinTracks(trackIds: readonly string[]): Set<string> {
	const candidates = new Set(trackIds);
	const members = new Map<string, number>();
	for (const item of timelineStore.items) {
		if (item.linkedGroupId)
			members.set(item.linkedGroupId, (members.get(item.linkedGroupId) ?? 0) + 1);
	}
	const groups = new Set([...members].filter(([, count]) => count > 1).map(([id]) => id));
	for (const item of timelineStore.items) {
		if (item.linkedGroupId && !candidates.has(item.trackId)) groups.delete(item.linkedGroupId);
	}
	return groups;
}

type CaptionRippleMode = 'track' | 'source';

function followsSource(item: TimelineItem, mode: CaptionRippleMode): boolean {
	return mode === 'source' && item.type === 'subtitle' && item.captionSource?.type === 'transcript';
}

function removeItemsOnTrackInterval(
	trackId: string,
	interval: TimeInterval,
	captionMode: CaptionRippleMode,
	preservedLinkedGroups: ReadonlySet<string>,
	ignoredItemIds?: ReadonlySet<string>
): RipplePropagationResult {
	const affectedIds: string[] = [];
	const removedIds: string[] = [];
	const trackItems = timelineStore.itemsByTrackId.get(trackId) ?? [];
	const overlapping = trackItems
		.filter(
			(item) =>
				!ignoredItemIds?.has(item.id) &&
				!followsSource(item, captionMode) &&
				item.from < interval.end &&
				item.from + item.durationInFrames > interval.start
		)
		.sort((left, right) => left.from - right.from);

	for (const overlappingItem of overlapping) {
		const current = timelineStore.itemById.get(overlappingItem.id);
		if (!current || current.trackId !== trackId) continue;
		let removed = current;
		const endsAfterInterval = current.from + current.durationInFrames > interval.end;
		if (current.from < interval.start) {
			const split = splitItemWithBookkeeping(current.id, interval.start, preservedLinkedGroups);
			if (!split) continue;
			affectedIds.push(split.leftItem.id);
			removed = split.rightItem;
			if (endsAfterInterval) affectedIds.push(removed.id);
		}
		if (endsAfterInterval) {
			const split = splitItemWithBookkeeping(removed.id, interval.end, preservedLinkedGroups);
			if (!split) continue;
			affectedIds.push(split.rightItem.id);
			removed = split.leftItem;
		}
		timelineStore._removeItems([removed.id]);
		removedIds.push(removed.id);
	}
	return {
		affectedIds: uniqueIds(affectedIds),
		removedIds: uniqueIds(removedIds)
	};
}

export function propagateRemovedIntervalsToSyncLockedTracks(params: {
	editedTrackIds: ReadonlySet<string>;
	intervals: TimeInterval[];
	captionMode?: CaptionRippleMode;
	ignoredItemIds?: ReadonlySet<string>;
}): RipplePropagationResult {
	const intervals = normalizeRippleIntervals(params.intervals);
	if (intervals.length === 0) return { affectedIds: [], removedIds: [] };
	const candidateTrackIds = candidateTrackIdsFromState(
		timelineStore.items,
		timelineStore.tracks,
		params.editedTrackIds
	);
	if (candidateTrackIds.length === 0) return { affectedIds: [], removedIds: [] };
	const affectedIds: string[] = [];
	const removedIds: string[] = [];
	const preservedLinkedGroups = linkedGroupsWithinTracks(candidateTrackIds);
	const captionMode = params.captionMode ?? 'track';
	const ignoredItemIds = params.ignoredItemIds;

	// Apply per-interval overlaps and batch the downstream shifts across all
	// sync-locked tracks into one store publish per interval instead of one per track.
	let removedFrames = 0;
	for (const interval of intervals) {
		const currentInterval = {
			start: interval.start - removedFrames,
			end: interval.end - removedFrames
		};
		const intervalLength = currentInterval.end - currentInterval.start;
		if (intervalLength <= 0) continue;
		for (const trackId of candidateTrackIds) {
			const overlapResult = removeItemsOnTrackInterval(
				trackId,
				currentInterval,
				captionMode,
				preservedLinkedGroups,
				ignoredItemIds
			);
			affectedIds.push(...overlapResult.affectedIds);
			removedIds.push(...overlapResult.removedIds);
		}
		const batchedMoves: Array<{ id: string; from: number }> = [];
		for (const trackId of candidateTrackIds) {
			const trackItems = timelineStore.itemsByTrackId.get(trackId);
			if (!trackItems) continue;
			for (let i = 0; i < trackItems.length; i++) {
				const item = trackItems[i]!;
				if (
					ignoredItemIds?.has(item.id) ||
					followsSource(item, captionMode) ||
					item.from < currentInterval.end
				)
					continue;
				batchedMoves.push({ id: item.id, from: Math.max(0, item.from - intervalLength) });
				affectedIds.push(item.id);
			}
		}
		if (batchedMoves.length > 0) timelineStore._moveItems(batchedMoves);
		removedFrames += intervalLength;
	}
	return {
		affectedIds: uniqueIds(affectedIds),
		removedIds: uniqueIds(removedIds)
	};
}

export function propagateInsertedGapToSyncLockedTracks(params: {
	editedTrackIds: ReadonlySet<string>;
	cutFrame: number;
	amount: number;
	captionMode?: CaptionRippleMode;
	ignoredItemIds?: ReadonlySet<string>;
}): RipplePropagationResult {
	const cutFrame = Math.max(0, Math.round(params.cutFrame));
	const amount = Math.max(0, Math.round(params.amount));
	if (amount === 0) return { affectedIds: [], removedIds: [] };
	const candidateTrackIds = candidateTrackIdsFromState(
		timelineStore.items,
		timelineStore.tracks,
		params.editedTrackIds
	);
	if (candidateTrackIds.length === 0) return { affectedIds: [], removedIds: [] };
	const affectedIds: string[] = [];
	const preservedLinkedGroups = linkedGroupsWithinTracks(candidateTrackIds);
	const captionMode = params.captionMode ?? 'track';
	const ignoredItemIds = params.ignoredItemIds;

	for (const trackId of candidateTrackIds) {
		const trackItems = timelineStore.itemsByTrackId.get(trackId) ?? [];
		const straddledItems = trackItems
			.filter(
				(item) =>
					!ignoredItemIds?.has(item.id) &&
					!followsSource(item, captionMode) &&
					item.from < cutFrame &&
					item.from + item.durationInFrames > cutFrame
			)
			.sort((left, right) => left.from - right.from);
		for (const straddledItem of straddledItems) {
			const current = timelineStore.itemById.get(straddledItem.id);
			if (!current || current.trackId !== trackId) continue;
			const splitResult = splitItemWithBookkeeping(current.id, cutFrame, preservedLinkedGroups);
			if (!splitResult) continue;
			affectedIds.push(splitResult.leftItem.id, splitResult.rightItem.id);
		}
	}
	const batchedMoves: Array<{ id: string; from: number }> = [];
	for (const trackId of candidateTrackIds) {
		const trackItems = timelineStore.itemsByTrackId.get(trackId);
		if (!trackItems) continue;
		for (let i = 0; i < trackItems.length; i++) {
			const item = trackItems[i]!;
			if (ignoredItemIds?.has(item.id) || followsSource(item, captionMode) || item.from < cutFrame)
				continue;
			batchedMoves.push({ id: item.id, from: Math.max(0, item.from + amount) });
			affectedIds.push(item.id);
		}
	}
	if (batchedMoves.length > 0) timelineStore._moveItems(batchedMoves);
	return { affectedIds: uniqueIds(affectedIds), removedIds: [] };
}
