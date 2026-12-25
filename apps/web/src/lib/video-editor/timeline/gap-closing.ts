import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import type { TimeInterval } from './actions/sync-lock-ripple';

export interface TrackGapClosePlan {
	intervals: TimeInterval[];
	updates: Array<{ id: string; from: number }>;
}

function sortedTrackItems(items: readonly TimelineItem[], trackId: string): TimelineItem[] {
	return items
		.filter((item) => item.trackId === trackId)
		.toSorted(
			(left, right) => left.from - right.from || right.durationInFrames - left.durationInFrames
		);
}

export function trackGaps(items: readonly TimelineItem[], trackId: string): TimeInterval[] {
	const gaps: TimeInterval[] = [];
	let occupiedThrough = 0;

	for (const item of sortedTrackItems(items, trackId)) {
		const start = Math.max(0, Math.round(item.from));
		const end = Math.max(start, start + Math.round(item.durationInFrames));
		if (start > occupiedThrough) gaps.push({ start: occupiedThrough, end: start });
		occupiedThrough = Math.max(occupiedThrough, end);
	}

	return gaps;
}

export function findTrackGapAtFrame(
	items: readonly TimelineItem[],
	trackId: string,
	frame: number
): TimeInterval | null {
	const targetFrame = Math.max(0, Math.round(frame));
	return (
		trackGaps(items, trackId).find((gap) => targetFrame >= gap.start && targetFrame < gap.end) ??
		null
	);
}

export function buildTrackGapClosePlan(
	items: readonly TimelineItem[],
	trackId: string,
	frame?: number
): TrackGapClosePlan | null {
	const intervals =
		frame === undefined
			? trackGaps(items, trackId)
			: [findTrackGapAtFrame(items, trackId, frame)].filter(
					(gap): gap is TimeInterval => gap !== null
				);
	if (intervals.length === 0) return null;

	const updates = sortedTrackItems(items, trackId).flatMap((item) => {
		const shift = intervals
			.filter((gap) => gap.end <= item.from)
			.reduce((total, gap) => total + gap.end - gap.start, 0);
		return shift > 0 ? [{ id: item.id, from: Math.max(0, item.from - shift) }] : [];
	});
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
