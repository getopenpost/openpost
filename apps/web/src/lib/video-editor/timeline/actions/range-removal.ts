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

import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { timelineStore } from '../stores/timeline-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { splitTimelineItem } from '../split-item';
import { remapScreen } from '../../demo/demo-layout';
import { synchronizeTranscriptCaptionsAfterSplit } from '../../transcript/split-transcript-captions';
import { getMediaSourceFps, sourceSecondsToTimelineFrame } from '../utils/media-item-frames';
import { timelineToSourceFrames } from '../utils/source-calculations';
import { pruneInvalidTransitions } from './transitions.svelte';
import {
	normalizeRippleIntervals,
	propagateRemovedIntervalsToSyncLockedTracks,
	type TimeInterval
} from './sync-lock-ripple';
import { effectiveMediaTracks, lockedMediaTrackIds } from '../utils/track-groups';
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

const SILENCE_COVERAGE_REMOVAL_THRESHOLD = 0.75;

function firstRangeEndingAfter(ranges: readonly TimeInterval[], start: number): number {
	let lo = 0;
	let hi = ranges.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (ranges[mid]!.end <= start) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function isMostlyInsideSortedRanges(
	span: { start: number; end: number },
	ranges: readonly TimeInterval[]
): boolean {
	const duration = span.end - span.start;
	if (duration <= 0 || ranges.length === 0) return false;
	let covered = 0;
	for (let i = firstRangeEndingAfter(ranges, span.start); i < ranges.length; i++) {
		const range = ranges[i]!;
		if (range.start >= span.end) break;
		const overlapStart = Math.max(span.start, range.start);
		const overlapEnd = Math.min(span.end, range.end);
		if (overlapEnd > overlapStart) covered += overlapEnd - overlapStart;
	}
	return covered / duration >= SILENCE_COVERAGE_REMOVAL_THRESHOLD;
}

/** Removed intervals, and the frames removed before each of them. */
interface ShiftTable {
	intervals: readonly TimeInterval[];
	prefix: number[];
}

function buildShiftPrefix(intervals: readonly TimeInterval[]): ShiftTable {
	const prefix = new Array<number>(intervals.length + 1);
	prefix[0] = 0;
	for (let i = 0; i < intervals.length; i++) {
		prefix[i + 1] = prefix[i]! + (intervals[i]!.end - intervals[i]!.start);
	}
	return { intervals, prefix };
}

function shiftAtFrame(table: ShiftTable | undefined, frame: number): number {
	if (!table || table.intervals.length === 0) return 0;
	// Count intervals with interval.end <= frame via binary search.
	const { intervals, prefix } = table;
	let lo = 0;
	let hi = intervals.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (intervals[mid]!.end <= frame) lo = mid + 1;
		else hi = mid;
	}
	return prefix[lo]!;
}

interface SplitPieces {
	pieces: TimelineItem[];
	splits: number;
}

/** Split one item at sorted interior frame boundaries purely in memory. */
function splitItemAtFramesInMemory(
	item: TimelineItem,
	sortedFrames: readonly number[],
	fps: number,
	captionOps: Array<{ left: TimelineItem; right: TimelineItem; frame: number }>,
	screenOps: Array<{ oldId: string; rightId: string; frame: number }>
): SplitPieces {
	const itemEnd = item.from + item.durationInFrames;
	// Find first boundary strictly inside (item.from, itemEnd)
	let lo = 0;
	let hi = sortedFrames.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (sortedFrames[mid]! <= item.from) lo = mid + 1;
		else hi = mid;
	}
	if (lo >= sortedFrames.length || sortedFrames[lo]! >= itemEnd) {
		return { pieces: [item], splits: 0 };
	}

	const interior: number[] = [];
	for (let i = lo; i < sortedFrames.length; i++) {
		const frame = sortedFrames[i]!;
		if (frame >= itemEnd) break;
		interior.push(frame);
	}
	if (interior.length === 0) return { pieces: [item], splits: 0 };

	// Split right-to-left so the original id remains on the leftmost piece and
	// earlier offsets stay exact, matching repeated `_splitItem` semantics.
	const rightPieces: TimelineItem[] = [];
	let current = item;
	let splits = 0;
	for (let i = interior.length - 1; i >= 0; i--) {
		const frame = interior[i]!;
		if (frame <= current.from || frame >= current.from + current.durationInFrames) continue;
		const halves = splitTimelineItem(current, frame - current.from, fps);
		if (!halves) continue;
		splits += 1;
		if (current.type === 'video' || current.type === 'audio' || current.type === 'composition') {
			captionOps.push({ left: halves.left, right: halves.right, frame });
		}
		if (current.demo?.role === 'screen') {
			screenOps.push({ oldId: current.id, rightId: halves.right.id, frame });
		}
		rightPieces.push(halves.right);
		current = halves.left;
	}
	rightPieces.reverse();
	return { pieces: [current, ...rightPieces], splits };
}

function uniqueSortedBoundaries(ranges: readonly TimeInterval[]): number[] {
	if (ranges.length === 0) return [];
	const frames: number[] = [];
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		frames.push(r.start, r.end);
	}
	frames.sort((a, b) => a - b);
	const unique: number[] = [frames[0]!];
	for (let i = 1; i < frames.length; i++) {
		if (frames[i] !== frames[i - 1]) unique.push(frames[i]!);
	}
	return unique;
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
		const itemById = timelineStore.itemById;
		const tracks = effectiveMediaTracks(timelineStore.tracks);
		const trackById = new Map(tracks.map((track) => [track.id, track]));
		const lockedTrackIds = lockedMediaTrackIds(timelineStore.tracks);

		const anchorIds = [...new Set(itemIds)];
		const rangesForItem = (item: TimelineItem): readonly SourceRange[] =>
			rangesByItemId[item.id] ?? [];
		const anchors: TimelineItem[] = [];
		for (let i = 0; i < anchorIds.length; i++) {
			const candidate = itemById.get(anchorIds[i]!);
			if (
				candidate &&
				(candidate.type === 'video' || candidate.type === 'audio') &&
				!lockedTrackIds.has(candidate.trackId) &&
				candidate.mediaId &&
				rangesForItem(candidate).length > 0
			) {
				anchors.push(candidate);
			}
		}

		if (anchors.length === 0) {
			return {
				analyzedItemCount: 0,
				removedRangeCount: 0,
				removedItemCount: 0,
				splitCount: 0
			};
		}

		// Pre-group unlocked items by linkedGroupId once in O(N).
		const unlockedByGroup = new Map<string, string[]>();
		for (let i = 0; i < initialItems.length; i++) {
			const item = initialItems[i]!;
			if (!item.linkedGroupId || lockedTrackIds.has(item.trackId)) continue;
			const list = unlockedByGroup.get(item.linkedGroupId);
			if (list) list.push(item.id);
			else unlockedByGroup.set(item.linkedGroupId, [item.id]);
		}

		const descriptorsByGroup = new Map<
			string,
			{ participantIds: Set<string>; timelineRanges: SourceRange[] }
		>();
		const reviewedRanges: Array<SourceRange & { anchorId: string; key: string }> = [];
		for (let a = 0; a < anchors.length; a++) {
			const anchor = anchors[a]!;
			const key = anchor.linkedGroupId ?? anchor.id;
			let descriptor = descriptorsByGroup.get(key);
			if (!descriptor) {
				const members = anchor.linkedGroupId
					? (unlockedByGroup.get(anchor.linkedGroupId) ?? [anchor.id])
					: [anchor.id];
				descriptor = {
					participantIds: new Set(members),
					timelineRanges: []
				};
				descriptorsByGroup.set(key, descriptor);
			}
			const ranges = rangesForItem(anchor);
			for (let r = 0; r < ranges.length; r++) {
				const range = ranges[r]!;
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
					key: `${anchor.id}:${range.start}:${range.end}`
				});
			}
		}

		const allRawRanges: TimeInterval[] = [];
		const rangesByItemIdDirect = new Map<string, TimeInterval[]>();
		const directSyncTracks = new Set<string>();
		for (const group of descriptorsByGroup.values()) {
			const normalized = normalizeRippleIntervals(group.timelineRanges);
			group.timelineRanges = normalized;
			if (normalized.length === 0) continue;
			for (let i = 0; i < normalized.length; i++) allRawRanges.push(normalized[i]!);
			for (const participantId of group.participantIds) {
				const existing = rangesByItemIdDirect.get(participantId);
				if (existing) {
					for (let i = 0; i < normalized.length; i++) existing.push(normalized[i]!);
				} else {
					rangesByItemIdDirect.set(participantId, [...normalized]);
				}
				const participant = itemById.get(participantId);
				if (participant && isTrackSyncLockEnabled(trackById.get(participant.trackId))) {
					directSyncTracks.add(participant.trackId);
				}
			}
		}

		const sharedIntervals = normalizeRippleIntervals(allRawRanges);
		const sharedBoundaries = uniqueSortedBoundaries(sharedIntervals);
		const hasTranscriptCaptions = initialItems.some(
			(item) => item.type === 'subtitle' && item.captionSource?.type === 'transcript'
		);

		// Capture pre-edit caption offsets relative to their owner before splitting/shifting.
		const captionOffsets = new Map<string, number>();
		if (hasTranscriptCaptions) {
			for (let i = 0; i < initialItems.length; i++) {
				const item = initialItems[i]!;
				if (item.type !== 'subtitle' || !item.captionSource?.clipId) continue;
				const owner = itemById.get(item.captionSource.clipId);
				if (owner) captionOffsets.set(item.id, item.from - owner.from);
			}
		}

		// Phase 1: split & classify removed pieces purely in memory (zero intermediate store publishes).
		let splitCount = 0;
		const captionOps: Array<{ left: TimelineItem; right: TimelineItem; frame: number }> = [];
		const screenOps: Array<{ oldId: string; rightId: string; frame: number }> = [];
		const postSplitItems: TimelineItem[] = [];
		const idsToRemove = new Set<string>();
		const removedSegments: TimelineItem[] = [];
		const removedByOriginalAnchor = new Map<string, TimeInterval[]>();

		for (let i = 0; i < initialItems.length; i++) {
			const item = initialItems[i]!;
			if (
				lockedTrackIds.has(item.trackId) ||
				item.sequenceColorGrade ||
				item.captionSource?.type === 'transcript'
			) {
				postSplitItems.push(item);
				continue;
			}
			const isDirectSync = directSyncTracks.has(item.trackId);
			const ownRaw = rangesByItemIdDirect.get(item.id);
			if (!isDirectSync && !ownRaw) {
				postSplitItems.push(item);
				continue;
			}
			const ranges = isDirectSync ? sharedIntervals : normalizeRippleIntervals(ownRaw!);
			if (ranges.length === 0) {
				postSplitItems.push(item);
				continue;
			}
			const boundaries = isDirectSync ? sharedBoundaries : uniqueSortedBoundaries(ranges);
			const { pieces, splits } = splitItemAtFramesInMemory(
				item,
				boundaries,
				timelineFps,
				captionOps,
				screenOps
			);
			splitCount += splits;
			for (let p = 0; p < pieces.length; p++) {
				const piece = pieces[p]!;
				const span = { start: piece.from, end: piece.from + piece.durationInFrames };
				if (isMostlyInsideSortedRanges(span, ranges)) {
					idsToRemove.add(piece.id);
					removedSegments.push(piece);
					const list = removedByOriginalAnchor.get(item.id);
					if (list) list.push(span);
					else removedByOriginalAnchor.set(item.id, [span]);
				} else {
					postSplitItems.push(piece);
				}
			}
		}

		// Apply any transcript caption / demo screen updates from splits in memory.
		let workingItems = postSplitItems;
		if (hasTranscriptCaptions && captionOps.length > 0) {
			for (let i = 0; i < captionOps.length; i++) {
				const op = captionOps[i]!;
				workingItems = synchronizeTranscriptCaptionsAfterSplit(
					workingItems,
					op.left,
					op.right,
					op.frame,
					timelineFps,
					lockedTrackIds
				);
			}
		}
		if (screenOps.length > 0) {
			for (let i = 0; i < screenOps.length; i++) {
				const op = screenOps[i]!;
				const ids = new Map([[op.oldId, op.rightId]]);
				workingItems = workingItems.map((other) =>
					other.from >= op.frame && (other.callout || other.demo?.role === 'camera')
						? { ...other, ...remapScreen(other, ids) }
						: other
				);
			}
		}

		// Count reviewed source ranges that lost at least one segment.
		const removedSourceRanges = new Set<string>();
		for (let i = 0; i < reviewedRanges.length; i++) {
			const range = reviewedRanges[i]!;
			if (range.end <= range.start) continue;
			const anchorRemoved = removedByOriginalAnchor.get(range.anchorId);
			if (!anchorRemoved) continue;
			for (let r = 0; r < anchorRemoved.length; r++) {
				const seg = anchorRemoved[r]!;
				if (range.end > seg.start && range.start < seg.end) {
					removedSourceRanges.add(range.key);
					break;
				}
			}
		}

		// Phase 2: build per-track cumulative shift tables and apply direct ripple in one publish.
		const intervalsByTrack = new Map<string, TimeInterval[]>();
		const editedTrackIds = new Set<string>(directSyncTracks);
		const removedIntervals: TimeInterval[] = new Array(removedSegments.length);
		for (let i = 0; i < removedSegments.length; i++) {
			const seg = removedSegments[i]!;
			editedTrackIds.add(seg.trackId);
			const iv = { start: seg.from, end: seg.from + seg.durationInFrames };
			removedIntervals[i] = iv;
			const list = intervalsByTrack.get(seg.trackId);
			if (list) list.push(iv);
			else intervalsByTrack.set(seg.trackId, [iv]);
		}
		const shiftTableByTrack = new Map<
			string,
			{ intervals: readonly TimeInterval[]; prefix: number[] }
		>();
		for (const [trackId, intervals] of intervalsByTrack) {
			shiftTableByTrack.set(trackId, buildShiftPrefix(normalizeRippleIntervals(intervals)));
		}
		const sharedShiftTable = buildShiftPrefix(sharedIntervals);
		for (const trackId of directSyncTracks) {
			shiftTableByTrack.set(trackId, sharedShiftTable);
		}

		const rippledItems = new Array<TimelineItem>(workingItems.length);
		for (let i = 0; i < workingItems.length; i++) {
			const item = workingItems[i]!;
			if (item.sequenceColorGrade || item.captionSource?.type === 'transcript') {
				rippledItems[i] = item;
				continue;
			}
			const shift = shiftAtFrame(shiftTableByTrack.get(item.trackId), item.from);
			rippledItems[i] = shift > 0 ? { ...item, from: item.from - shift } : item;
		}
		timelineStore._setItems(rippledItems);

		// Phase 3: propagate to sync-locked tracks (now also a single store publish!).
		const propagated = propagateRemovedIntervalsToSyncLockedTracks({
			editedTrackIds,
			intervals: removedIntervals,
			captionMode: 'source'
		});

		// Phase 4: reconcile transcript captions only when present.
		if (hasTranscriptCaptions) {
			const removedSourceIds = new Set<string>(idsToRemove);
			for (let i = 0; i < propagated.removedIds.length; i++) {
				removedSourceIds.add(propagated.removedIds[i]!);
			}
			const current = timelineStore.items;
			const currentById = timelineStore.itemById;
			let captionsChanged = false;
			const finalItems: TimelineItem[] = [];
			for (let i = 0; i < current.length; i++) {
				const item = current[i]!;
				const source = item.captionSource;
				if (
					item.type !== 'subtitle' ||
					source?.type !== 'transcript' ||
					lockedTrackIds.has(item.trackId)
				) {
					finalItems.push(item);
					continue;
				}
				if (removedSourceIds.has(source.clipId)) {
					captionsChanged = true;
					continue;
				}
				const owner = currentById.get(source.clipId);
				if (!owner) {
					finalItems.push(item);
					continue;
				}
				const offset = captionOffsets.get(item.id);
				const sourceTime = source.isReversed ? source.sourceEndSeconds : source.sourceStartSeconds;
				const from = Math.max(
					0,
					offset !== undefined
						? owner.from + offset
						: sourceTime !== undefined
							? sourceSecondsToTimelineFrame(owner, sourceTime, timelineFps)
							: owner.from
				);
				if (from !== item.from) {
					finalItems.push({ ...item, from });
					captionsChanged = true;
				} else {
					finalItems.push(item);
				}
			}
			if (captionsChanged) timelineStore._setItems(finalItems);
		}

		pruneInvalidTransitions();

		return {
			analyzedItemCount: anchors.length,
			removedRangeCount: removedSourceRanges.size,
			removedItemCount: idsToRemove.size + propagated.removedIds.length,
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
