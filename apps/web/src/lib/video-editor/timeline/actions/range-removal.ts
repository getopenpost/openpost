/**
 * Range-removal machinery: convert source-second ranges of clips (transcript
 * selections, fillers, pauses, repeated starts) into split frames, remove the
 * covered segments, and ripple the remainder — all as one undo step.
 *
 * A post-split segment is removed when at least SILENCE_COVERAGE_THRESHOLD
 * of its source-time span is covered by a range. The threshold guards both
 * un-splittable partial segments and float rounding at range edges.
 *
 * Ported from FreeCut (MIT) - edit/range-removal-actions.ts, with locked-track,
 * transition, and sync-lock repair for OpenPost's multi-track timeline.
 * Restoring a removed range (`restoreRemovedSourceRange`) is OpenPost's own.
 */

import type { TimelineItem } from '$lib/video-editor/project/types';
import { timelineStore } from '../stores/timeline-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { getMediaSourceFps, sourceSecondsToTimelineFrame } from '../utils/media-item-frames';
import { timelineToSourceFrames } from '../utils/source-calculations';
import { pruneInvalidTransitions } from './transitions.svelte';
import {
	normalizeRippleIntervals,
	propagateRemovedIntervalsToSyncLockedTracks
} from './sync-lock-ripple';
import { effectiveMediaTracks } from '../utils/track-groups';
import { isTrackSyncLockEnabled } from '../utils/track-sync-lock';

import type { SourceRange } from '../source-range';
export type { SourceRange };

export interface RangeRemovalResult {
	analyzedItemCount: number;
	/** Reviewed source ranges with at least one removed segment, counted once across linked tracks. */
	removedRangeCount: number;
	removedItemCount: number;
	splitCount: number;
}

export interface ItemSourceRanges {
	[itemId: string]: SourceRange[];
}

export const SILENCE_COVERAGE_REMOVAL_THRESHOLD = 0.75;

function isMostlyInsideRanges(
	span: { start: number; end: number },
	ranges: readonly SourceRange[]
): boolean {
	const duration = span.end - span.start;
	if (duration <= 0) return false;
	const covered = ranges.reduce((sum, range) => {
		const overlapStart = Math.max(span.start, range.start);
		const overlapEnd = Math.min(span.end, range.end);
		return sum + Math.max(0, overlapEnd - overlapStart);
	}, 0);
	return covered / duration >= SILENCE_COVERAGE_REMOVAL_THRESHOLD;
}

interface RippleRemovalResult {
	removedItemCount: number;
	removedIds: string[];
	affectedCount: number;
}

function applyRippleRemoval(
	idsToRemove: Set<string>,
	sharedIntervals: ReturnType<typeof normalizeRippleIntervals>,
	directSyncTracks: Set<string>
): RippleRemovalResult {
	const removed = timelineStore.items.filter((item) => idsToRemove.has(item.id));
	const intervalsByTrack = new Map<string, ReturnType<typeof normalizeRippleIntervals>>();
	for (const item of removed) {
		const intervals = intervalsByTrack.get(item.trackId) ?? [];
		intervals.push({
			start: item.from,
			end: item.from + item.durationInFrames
		});
		intervalsByTrack.set(item.trackId, intervals);
	}
	for (const [trackId, intervals] of intervalsByTrack) {
		intervalsByTrack.set(trackId, normalizeRippleIntervals(intervals));
	}
	// Sync-locked tracks remove elapsed time even when a cut falls in their gaps.
	for (const trackId of directSyncTracks) intervalsByTrack.set(trackId, sharedIntervals);
	const updates: Array<{ id: string; from: number }> = [];
	for (const item of timelineStore.items) {
		if (
			idsToRemove.has(item.id) ||
			item.sequenceColorGrade ||
			item.captionSource?.type === 'transcript'
		)
			continue;
		const shift = (intervalsByTrack.get(item.trackId) ?? [])
			.filter((interval) => interval.end <= item.from)
			.reduce((sum, interval) => sum + interval.end - interval.start, 0);
		if (shift > 0) updates.push({ id: item.id, from: item.from - shift });
	}
	// Overlapping audio is intentional. Captions follow their source during reconciliation.
	timelineStore._removeItems([...idsToRemove]);
	timelineStore._moveItems(updates);
	return {
		removedItemCount: idsToRemove.size,
		removedIds: [...idsToRemove],
		affectedCount: updates.length
	};
}

/**
 * Remove source ranges from clips and their linked tracks, as one undo step. Ranges are in
 * source-media seconds of the clip they are keyed by.
 */
export function removeTranscriptItemRanges(rangesByItemId: ItemSourceRanges): RangeRemovalResult {
	const itemIds = Object.keys(rangesByItemId);
	if (itemIds.length === 0) {
		return {
			analyzedItemCount: 0,
			removedRangeCount: 0,
			removedItemCount: 0,
			splitCount: 0
		};
	}

	return execute('REMOVE_TRANSCRIPT_SELECTION', () => {
		const timelineFps = timelineStore.fps;
		const initialItems = timelineStore.items;

		const lockedTrackIds = new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		const anchorIds = [...new Set(itemIds)];
		const rangesForItem = (item: TimelineItem): readonly SourceRange[] =>
			rangesByItemId[item.id] ?? [];
		const anchors = anchorIds
			.map((id) => initialItems.find((item) => item.id === id))
			.filter(
				(item): item is TimelineItem =>
					item !== undefined &&
					(item.type === 'video' || item.type === 'audio') &&
					!lockedTrackIds.has(item.trackId) &&
					!!item.mediaId &&
					rangesForItem(item).length > 0
			);

		if (anchors.length === 0) {
			return {
				analyzedItemCount: 0,
				removedRangeCount: 0,
				removedItemCount: 0,
				splitCount: 0
			};
		}

		const descriptorsByGroup = new Map<
			string,
			{ participantIds: Set<string>; timelineRanges: SourceRange[] }
		>();
		const reviewedRanges: Array<SourceRange & { anchorId: string; key: string }> = [];
		for (const anchor of anchors) {
			const key = anchor.linkedGroupId ?? anchor.id;
			let descriptor = descriptorsByGroup.get(key);
			if (!descriptor) {
				descriptor = {
					participantIds: new Set(
						initialItems
							.filter(
								(item) =>
									!lockedTrackIds.has(item.trackId) &&
									(item.id === anchor.id ||
										(!!anchor.linkedGroupId && item.linkedGroupId === anchor.linkedGroupId))
							)
							.map((item) => item.id)
					),
					timelineRanges: []
				};
				descriptorsByGroup.set(key, descriptor);
			}
			for (const range of rangesForItem(anchor)) {
				const first = sourceSecondsToTimelineFrame(anchor, range.start, timelineFps);
				const second = sourceSecondsToTimelineFrame(anchor, range.end, timelineFps);
				const timelineRange = {
					start: Math.max(anchor.from, Math.min(first, second)),
					end: Math.min(anchor.from + anchor.durationInFrames, Math.max(first, second))
				};
				descriptor.timelineRanges.push(timelineRange);
				reviewedRanges.push({
					...timelineRange,
					anchorId: anchor.id,
					key: JSON.stringify([anchor.id, range.start, range.end])
				});
			}
		}
		const groups = [...descriptorsByGroup.values()];
		for (const group of groups)
			group.timelineRanges = normalizeRippleIntervals(group.timelineRanges);
		const sharedIntervals = normalizeRippleIntervals(
			groups.flatMap((group) => group.timelineRanges)
		);
		const tracks = effectiveMediaTracks(timelineStore.tracks);
		const directSyncTracks = new Set(
			initialItems
				.filter(
					(item) =>
						groups.some(
							(group) => group.timelineRanges.length > 0 && group.participantIds.has(item.id)
						) && isTrackSyncLockEnabled(tracks.find((track) => track.id === item.trackId))
				)
				.map((item) => item.trackId)
		);
		const anchorDescriptors = initialItems.flatMap((item) => {
			if (
				lockedTrackIds.has(item.trackId) ||
				item.sequenceColorGrade ||
				item.captionSource?.type === 'transcript'
			)
				return [];
			const ownRanges = groups
				.filter((group) => group.participantIds.has(item.id))
				.flatMap((group) => group.timelineRanges);
			const timelineRanges = directSyncTracks.has(item.trackId)
				? sharedIntervals
				: normalizeRippleIntervals(ownRanges);
			return timelineRanges.length ? [{ participantIds: new Set([item.id]), timelineRanges }] : [];
		});
		let splitCount = 0;
		for (const descriptor of anchorDescriptors) {
			const boundaries = [
				...new Set(descriptor.timelineRanges.flatMap((range) => [range.start, range.end]))
			].sort((a, b) => b - a);
			for (const frame of boundaries) {
				for (const id of [...descriptor.participantIds]) {
					const item = timelineStore.itemById.get(id);
					if (!item || frame <= item.from || frame >= item.from + item.durationInFrames) continue;
					const result = timelineStore._splitItem(id, frame);
					if (!result) continue;
					descriptor.participantIds.add(result.rightItem.id);
					splitCount += 1;
				}
			}
		}

		// Remove every post-split segment mostly covered by a range.
		const currentItems = timelineStore.items;
		const idsToRemove = new Set<string>();
		for (const descriptor of anchorDescriptors) {
			const ranges = descriptor.timelineRanges;
			for (const candidate of currentItems) {
				if (!descriptor.participantIds.has(candidate.id)) continue;
				const span = {
					start: candidate.from,
					end: candidate.from + candidate.durationInFrames
				};
				if (isMostlyInsideRanges(span, ranges)) {
					idsToRemove.add(candidate.id);
				}
			}
		}

		// Only participating pieces covered by the timeline interval are removed.
		// Expanding the linked group here would also remove the retained pieces.
		const removedSegments = timelineStore.items.filter((item) => idsToRemove.has(item.id));
		const removedSourceRanges = new Set<string>();
		for (const range of reviewedRanges) {
			if (range.end <= range.start) continue;
			const descriptor = anchorDescriptors.find((entry) =>
				entry.participantIds.has(range.anchorId)
			);
			if (
				removedSegments.some(
					(item) =>
						descriptor?.participantIds.has(item.id) &&
						range.end > item.from &&
						range.start < item.from + item.durationInFrames
				)
			) {
				removedSourceRanges.add(range.key);
			}
		}
		const editedTrackIds = new Set([
			...directSyncTracks,
			...removedSegments.map((item) => item.trackId)
		]);

		const removedIntervals = removedSegments.map((item) => ({
			start: item.from,
			end: item.from + item.durationInFrames
		}));
		const captionOffsets = new Map<string, number>();
		for (const item of timelineStore.items) {
			if (item.type !== 'subtitle' || !item.captionSource?.clipId) continue;
			const owner = timelineStore.itemById.get(item.captionSource.clipId);
			if (owner) captionOffsets.set(item.id, item.from - owner.from);
		}

		const direct = applyRippleRemoval(idsToRemove, sharedIntervals, directSyncTracks);
		const propagated = propagateRemovedIntervalsToSyncLockedTracks({
			editedTrackIds,
			intervals: removedIntervals,
			captionMode: 'source'
		});
		const removedSourceIds = new Set([...direct.removedIds, ...propagated.removedIds]);
		const removedCaptionIds: string[] = [];
		const captionMoves: Array<{ id: string; from: number }> = [];
		for (const caption of timelineStore.items) {
			const source = caption.captionSource;
			if (
				caption.type !== 'subtitle' ||
				source?.type !== 'transcript' ||
				lockedTrackIds.has(caption.trackId)
			)
				continue;
			if (removedSourceIds.has(source.clipId)) {
				removedCaptionIds.push(caption.id);
				continue;
			}
			const owner = timelineStore.itemById.get(source.clipId);
			if (!owner) continue;
			const offset = captionOffsets.get(caption.id);
			const sourceTime = source.isReversed ? source.sourceEndSeconds : source.sourceStartSeconds;
			const from =
				offset !== undefined
					? owner.from + offset
					: sourceTime !== undefined
						? sourceSecondsToTimelineFrame(owner, sourceTime, timelineFps)
						: owner.from;
			captionMoves.push({ id: caption.id, from: Math.max(0, from) });
		}
		timelineStore._removeItems(removedCaptionIds);
		timelineStore._moveItems(captionMoves);

		pruneInvalidTransitions();

		return {
			analyzedItemCount: anchors.length,
			removedRangeCount: removedSourceRanges.size,
			removedItemCount: direct.removedItemCount + propagated.removedIds.length,
			splitCount
		};
	});
}

export interface RestoredSourceRange {
	/** Timeline frames the restored range adds. */
	frames: number;
	/** The pieces before the cut that now play the restored range. */
	extendedIds: string[];
}

function sourceEndFrame(item: TimelineItem, timelineFps: number): number {
	return (
		item.sourceEnd ??
		(item.sourceStart ?? 0) +
			timelineToSourceFrames(
				item.durationInFrames,
				item.speed ?? 1,
				timelineFps,
				getMediaSourceFps(item, timelineFps)
			)
	);
}

/**
 * Put back the source a cut skipped between two back-to-back pieces of one recording, as one
 * undo step. The left piece and its linked companions grow over the skipped range, and
 * everything after the cut on their tracks and on sync-locked tracks moves later, the way
 * removal rippled them. Transcript captions of moved clips move with them; the transcript layer
 * rebuilds the captions of the grown pieces.
 */
export function restoreRemovedSourceRange(
	leftItemId: string,
	rightItemId: string
): RestoredSourceRange | null {
	return execute('RESTORE_TRANSCRIPT_RANGE', () => {
		const fps = timelineStore.fps;
		const left = timelineStore.itemById.get(leftItemId);
		const right = timelineStore.itemById.get(rightItemId);
		if (!left || !right || left.mediaId !== right.mediaId) return null;
		const boundary = left.from + left.durationInFrames;
		if (right.from !== boundary) return null;
		const sourceFps = getMediaSourceFps(left, fps);
		const gapSeconds = ((right.sourceStart ?? 0) - sourceEndFrame(left, fps)) / sourceFps;
		const frames = Math.round((gapSeconds * fps) / (left.speed ?? 1));
		if (gapSeconds <= 0 || frames <= 0) return null;
		const tracks = effectiveMediaTracks(timelineStore.tracks);
		const locked = new Set(tracks.filter((track) => track.locked).map((track) => track.id));
		const extended = (
			left.linkedGroupId
				? timelineStore.items.filter((item) => item.linkedGroupId === left.linkedGroupId)
				: [left]
		).filter(
			(item) =>
				(item.type === 'video' || item.type === 'audio') &&
				item.mediaId === left.mediaId &&
				item.from + item.durationInFrames === boundary &&
				!locked.has(item.trackId)
		);
		if (!extended.some((item) => item.id === left.id)) return null;
		const extendedIds = new Set(extended.map((item) => item.id));
		const rippleTracks = new Set(extended.map((item) => item.trackId));
		for (const track of tracks) if (isTrackSyncLockEnabled(track)) rippleTracks.add(track.id);
		const shifted = new Set<string>();
		const moves: Array<{ id: string; from: number }> = [];
		for (const item of timelineStore.items) {
			if (
				extendedIds.has(item.id) ||
				item.captionSource?.type === 'transcript' ||
				!rippleTracks.has(item.trackId) ||
				item.from < boundary
			)
				continue;
			shifted.add(item.id);
			moves.push({ id: item.id, from: item.from + frames });
		}
		for (const item of timelineStore.items) {
			const source = item.captionSource;
			if (source?.type === 'transcript' && shifted.has(source.clipId))
				moves.push({ id: item.id, from: item.from + frames });
		}
		timelineStore._moveItems(moves);
		timelineStore._updateItems(
			extended.map((item) => ({
				id: item.id,
				patch: {
					durationInFrames: item.durationInFrames + frames,
					sourceEnd:
						sourceEndFrame(item, fps) + Math.round(gapSeconds * getMediaSourceFps(item, fps))
				}
			}))
		);
		pruneInvalidTransitions();
		return { frames, extendedIds: [...extendedIds] };
	});
}
