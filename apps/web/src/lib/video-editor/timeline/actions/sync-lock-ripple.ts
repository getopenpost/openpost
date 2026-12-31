/**
 * Sync-lock ripple propagation for edits that insert or remove timeline time.
 *
 * Ported from FreeCut (MIT) - stores/actions/sync-lock-ripple.ts.
 */

import type { TimelineItem, TimelineTrack } from '../../project/types';
import { timelineStore } from '../stores/timeline-store.svelte';
import { splitTimelineItem } from '../split-item';
import { remapScreen } from '../../demo/demo-layout';
import { synchronizeTranscriptCaptionsAfterSplit } from '../../transcript/split-transcript-captions';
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

function firstIntervalEndingAfter(intervals: readonly TimeInterval[], frame: number): number {
	let lo = 0;
	let hi = intervals.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (intervals[mid]!.end <= frame) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

export function propagateRemovedIntervalsToSyncLockedTracks(params: {
	editedTrackIds: ReadonlySet<string>;
	intervals: TimeInterval[];
	captionMode?: CaptionRippleMode;
	ignoredItemIds?: ReadonlySet<string>;
}): RipplePropagationResult {
	const intervals = normalizeRippleIntervals(params.intervals);
	if (intervals.length === 0) return { affectedIds: [], removedIds: [] };
	const items = timelineStore.items;
	const tracks = timelineStore.tracks;
	const candidateTrackIds = candidateTrackIdsFromState(items, tracks, params.editedTrackIds);
	if (candidateTrackIds.length === 0) return { affectedIds: [], removedIds: [] };
	const candidateTrackSet = new Set(candidateTrackIds);
	const preservedLinkedGroups = linkedGroupsWithinTracks(candidateTrackIds);
	const captionMode = params.captionMode ?? 'track';
	const ignoredItemIds = params.ignoredItemIds;
	const fps = timelineStore.fps;

	// Prefix sums of removed frames across disjoint sorted intervals: O(M) setup, O(log M) query.
	const prefixRemoved = new Array<number>(intervals.length + 1);
	prefixRemoved[0] = 0;
	for (let i = 0; i < intervals.length; i++) {
		prefixRemoved[i + 1] = prefixRemoved[i]! + (intervals[i]!.end - intervals[i]!.start);
	}

	const affectedIds: string[] = [];
	const removedIds: string[] = [];
	const rightmostByOldId = new Map<string, string>();
	const splitCaptionOps: Array<{ left: TimelineItem; right: TimelineItem; frame: number }> = [];
	const screenSplitOps: Array<{ oldId: string; rightId: string; frame: number }> = [];
	const nextItems: TimelineItem[] = [];
	let transcriptCaptions: TimelineItem[] = [];
	let changed = false;

	const clearLinkIfNeeded = (
		piece: TimelineItem,
		originalGroup: string | undefined
	): TimelineItem =>
		originalGroup && !preservedLinkedGroups.has(originalGroup)
			? { ...piece, linkedGroupId: undefined }
			: piece;

	const processItem = (item: TimelineItem): void => {
		if (
			!candidateTrackSet.has(item.trackId) ||
			ignoredItemIds?.has(item.id) ||
			followsSource(item, captionMode)
		) {
			nextItems.push(item);
			return;
		}
		const itemEnd = item.from + item.durationInFrames;
		const firstIdx = firstIntervalEndingAfter(intervals, item.from);
		if (firstIdx >= intervals.length || intervals[firstIdx]!.start >= itemEnd) {
			const shift = prefixRemoved[firstIdx]!;
			if (shift > 0) {
				nextItems.push({ ...item, from: Math.max(0, item.from - shift) });
				affectedIds.push(item.id);
				changed = true;
			} else {
				nextItems.push(item);
			}
			return;
		}

		// Item overlaps one or more intervals: split and shift in memory in one pass.
		changed = true;
		if (firstIdx > 0 && prefixRemoved[firstIdx]! > 0) {
			affectedIds.push(item.id);
		}
		const originalLinkedGroupId = item.linkedGroupId;
		let current: TimelineItem | null = item;
		let lastRightId: string | null = null;
		let wasSplit = false;
		let k = firstIdx;

		while (
			current &&
			k < intervals.length &&
			intervals[k]!.start < current.from + current.durationInFrames
		) {
			const iv = intervals[k]!;
			const curEnd = current.from + current.durationInFrames;
			const endsAfterInterval = curEnd > iv.end;

			if (current.from < iv.start) {
				const halves = splitTimelineItem(current, iv.start - current.from, fps);
				if (!halves) {
					k++;
					continue;
				}
				wasSplit = true;
				lastRightId = halves.right.id;
				if (
					current.type === 'video' ||
					current.type === 'audio' ||
					current.type === 'composition'
				) {
					splitCaptionOps.push({ left: halves.left, right: halves.right, frame: iv.start });
				}
				if (current.demo?.role === 'screen') {
					screenSplitOps.push({ oldId: current.id, rightId: halves.right.id, frame: iv.start });
				}
				const shiftLeft = prefixRemoved[k]!;
				const keptLeft = clearLinkIfNeeded(
					shiftLeft > 0
						? { ...halves.left, from: Math.max(0, halves.left.from - shiftLeft) }
						: halves.left,
					originalLinkedGroupId
				);
				nextItems.push(keptLeft);
				affectedIds.push(keptLeft.id);
				current = halves.right;
				if (endsAfterInterval) affectedIds.push(current.id);
			}

			if (endsAfterInterval) {
				const halves = splitTimelineItem(current, iv.end - current.from, fps);
				if (!halves) {
					removedIds.push(current.id);
					current = null;
					break;
				}
				wasSplit = true;
				lastRightId = halves.right.id;
				if (
					current.type === 'video' ||
					current.type === 'audio' ||
					current.type === 'composition'
				) {
					splitCaptionOps.push({ left: halves.left, right: halves.right, frame: iv.end });
				}
				if (current.demo?.role === 'screen') {
					screenSplitOps.push({ oldId: current.id, rightId: halves.right.id, frame: iv.end });
				}
				removedIds.push(halves.left.id);
				affectedIds.push(halves.right.id);
				current = halves.right;
				k++;
			} else {
				removedIds.push(current.id);
				current = null;
				break;
			}
		}

		if (current) {
			const shiftTail = prefixRemoved[k]!;
			const movedTail =
				shiftTail > 0 ? { ...current, from: Math.max(0, current.from - shiftTail) } : current;
			const finalTail = wasSplit ? clearLinkIfNeeded(movedTail, originalLinkedGroupId) : movedTail;
			nextItems.push(finalTail);
			affectedIds.push(finalTail.id);
		}
		if (lastRightId) {
			rightmostByOldId.set(item.id, lastRightId);
		}
	};

	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		if (item.type === 'subtitle' && item.captionSource?.type === 'transcript') {
			transcriptCaptions.push(item);
			continue;
		}
		processItem(item);
	}

	// Synchronize transcript captions against unshifted split ops before cutting/shifting them.
	if (transcriptCaptions.length > 0) {
		if (splitCaptionOps.length > 0) {
			const locked = new Set(
				effectiveMediaTracks(tracks)
					.filter((track) => track.locked)
					.map((track) => track.id)
			);
			const beforeCaptions = transcriptCaptions;
			for (const op of splitCaptionOps) {
				transcriptCaptions = synchronizeTranscriptCaptionsAfterSplit(
					transcriptCaptions,
					op.left,
					op.right,
					op.frame,
					fps,
					locked
				);
			}
			if (transcriptCaptions !== beforeCaptions) changed = true;
		}
		for (let i = 0; i < transcriptCaptions.length; i++) {
			processItem(transcriptCaptions[i]!);
		}
	}

	if (!changed) return { affectedIds: [], removedIds: [] };

	let finalItems = nextItems;
	if (screenSplitOps.length > 0) {
		for (const op of screenSplitOps) {
			const ids = new Map([[op.oldId, op.rightId]]);
			finalItems = finalItems.map((other) =>
				other.from >= op.frame && (other.callout || other.demo?.role === 'camera')
					? { ...other, ...remapScreen(other, ids) }
					: other
			);
		}
	}

	timelineStore._setItems(finalItems);
	if (rightmostByOldId.size > 0 && transitionsStore.list.length > 0) {
		transitionsStore.setAll(
			transitionsStore.list.map((transition) => {
				const mapped = rightmostByOldId.get(transition.fromItemId);
				return mapped ? { ...transition, fromItemId: mapped } : transition;
			})
		);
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
