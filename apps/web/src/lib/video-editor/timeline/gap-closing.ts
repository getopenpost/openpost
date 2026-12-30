import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import type { TimeInterval } from './actions/sync-lock-ripple';

export interface TrackGapClosePlan {
	intervals: TimeInterval[];
	updates: Array<{ id: string; from: number }>;
}

function sortedTrackItems(items: readonly TimelineItem[], trackId: string): TimelineItem[] {
	const trackItems: TimelineItem[] = [];
	let sorted = true;
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		if (item.trackId !== trackId) continue;
		if (trackItems.length > 0) {
			const prev = trackItems[trackItems.length - 1]!;
			if (
				item.from < prev.from ||
				(item.from === prev.from && item.durationInFrames > prev.durationInFrames)
			) {
				sorted = false;
			}
		}
		trackItems.push(item);
	}
	if (!sorted) {
		trackItems.sort(
			(left, right) => left.from - right.from || right.durationInFrames - left.durationInFrames
		);
	}
	return trackItems;
}

function gapsFromSortedTrackItems(sorted: readonly TimelineItem[]): TimeInterval[] {
	const gaps: TimeInterval[] = [];
	let occupiedThrough = 0;

	for (let i = 0; i < sorted.length; i++) {
		const item = sorted[i]!;
		const start = Math.max(0, Math.round(item.from));
		const end = Math.max(start, start + Math.round(item.durationInFrames));
		if (start > occupiedThrough) gaps.push({ start: occupiedThrough, end: start });
		if (end > occupiedThrough) occupiedThrough = end;
	}

	return gaps;
}

function gapAtFrameFromSorted(sorted: readonly TimelineItem[], frame: number): TimeInterval | null {
	const targetFrame = Math.max(0, Math.round(frame));
	let occupiedThrough = 0;
	for (let i = 0; i < sorted.length; i++) {
		const item = sorted[i]!;
		const start = Math.max(0, Math.round(item.from));
		const end = Math.max(start, start + Math.round(item.durationInFrames));
		if (start > occupiedThrough) {
			if (targetFrame >= occupiedThrough && targetFrame < start) {
				return { start: occupiedThrough, end: start };
			}
			if (occupiedThrough > targetFrame) return null;
		}
		if (end > occupiedThrough) occupiedThrough = end;
		if (occupiedThrough > targetFrame) return null;
	}
	return null;
}

export function trackGaps(items: readonly TimelineItem[], trackId: string): TimeInterval[] {
	return gapsFromSortedTrackItems(sortedTrackItems(items, trackId));
}

export function findTrackGapAtFrame(
	items: readonly TimelineItem[],
	trackId: string,
	frame: number
): TimeInterval | null {
	return gapAtFrameFromSorted(sortedTrackItems(items, trackId), frame);
}

export function buildTrackGapClosePlan(
	items: readonly TimelineItem[],
	trackId: string,
	frame?: number
): TrackGapClosePlan | null {
	const sorted = sortedTrackItems(items, trackId);
	if (sorted.length === 0) return null;
	const intervals =
		frame === undefined
			? gapsFromSortedTrackItems(sorted)
			: (() => {
					const found = gapAtFrameFromSorted(sorted, frame);
					return found ? [found] : [];
				})();
	if (intervals.length === 0) return null;

	const updates: Array<{ id: string; from: number }> = [];
	let gapIndex = 0;
	let cumulativeShift = 0;
	for (let i = 0; i < sorted.length; i++) {
		const item = sorted[i]!;
		while (gapIndex < intervals.length && intervals[gapIndex]!.end <= item.from) {
			cumulativeShift += intervals[gapIndex]!.end - intervals[gapIndex]!.start;
			gapIndex++;
		}
		if (cumulativeShift > 0) {
			updates.push({ id: item.id, from: Math.max(0, item.from - cumulativeShift) });
		}
	}
	return updates.length > 0 ? { intervals, updates } : null;
}

const endOf = (item: TimelineItem) => item.from + item.durationInFrames;

/**
 * The hole an edit left where a clip of this track used to play, or null. Moving a clip away is a
 * choice, so only a clip that got shorter or went away leaves one.
 */
export function holeLeftBy(
	before: readonly TimelineItem[],
	after: readonly TimelineItem[],
	trackId: string
): TimeInterval | null {
	const remaining = new Map(after.map((item) => [item.id, item]));
	const played = before.filter((item) => item.trackId === trackId);
	const moved = played.some((item) => {
		const now = remaining.get(item.id);
		return (
			now && (now.trackId !== trackId || (now.from !== item.from && endOf(now) !== endOf(item)))
		);
	});
	if (moved) return null;
	const known = trackGaps(before, trackId);
	return (
		trackGaps(after, trackId).find(
			(gap) =>
				!known.some((other) => other.start <= gap.start && other.end >= gap.end) &&
				played.some((item) => item.from < gap.end && endOf(item) > gap.start)
		) ?? null
	);
}

/** Pictures without a running time of their own; a clip or a sound has to lose the same moment. */
const STILL_KINDS = new Set<TimelineItem['type']>(['text', 'image', 'shape', 'lottie']);

/**
 * Titles, logos and other stills over a gap that closes. They stay whole instead of losing the part
 * over the gap, and get shorter only to end with the video or make room for the next clip.
 */
export function stillsKeptOverGap(
	items: readonly TimelineItem[],
	trackId: string,
	gap: TimeInterval
): Array<{ id: string; durationInFrames: number }> {
	const length = gap.end - gap.start;
	const end = Math.max(0, ...items.filter((item) => item.trackId === trackId).map(endOf));
	return items.flatMap((item) => {
		if (item.trackId === trackId || !STILL_KINDS.has(item.type) || item.linkedGroupId) return [];
		if (item.from >= gap.end || endOf(item) <= gap.start) return [];
		const limits = items
			.filter(
				(other) => other.trackId === item.trackId && other.from >= Math.max(gap.end, endOf(item))
			)
			.map((other) => other.from - length);
		if (endOf(item) <= end) limits.push(end - length);
		const durationInFrames = Math.min(item.durationInFrames, ...limits.map((at) => at - item.from));
		return durationInFrames > 0 ? [{ id: item.id, durationInFrames }] : [];
	});
}
