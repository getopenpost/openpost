import type { TimelineItem, TimelineTrack } from '../project/types';
import { hasLinkedAudioCompanion, findLinkedAudioCompanion } from '../audio/transition-crossfade';
import {
	sourceSecondsToTimelineFrame,
	getMediaSourceFps
} from '../timeline/utils/media-item-frames';
import { timelineOffsetToSourceFrame } from '../timeline/source-time-map';
import { effectiveMediaTracks } from '../timeline/utils/track-groups';

export interface RecordingReviewRange {
	sourceItemId: string;
	start: number;
	end: number;
	kind: 'pause' | 'filler' | 'retake' | 'sound';
}

export type Interval = { start: number; end: number };

const NO_GROUP_ITEMS: TimelineItem[] = [];

function groupByLinkedId(items: readonly TimelineItem[]): Map<string, TimelineItem[]> {
	const byGroup = new Map<string, TimelineItem[]>();
	for (const item of items) {
		if (!item.linkedGroupId) continue;
		const list = byGroup.get(item.linkedGroupId);
		if (list) list.push(item);
		else byGroup.set(item.linkedGroupId, [item]);
	}
	return byGroup;
}

function sameAudioSourceInGroup(
	a: TimelineItem,
	b: TimelineItem,
	groupItems: TimelineItem[]
): boolean {
	return (
		a.id === b.id ||
		findLinkedAudioCompanion(a, groupItems)?.id === b.id ||
		findLinkedAudioCompanion(b, groupItems)?.id === a.id
	);
}

/** Include linked sources whose speech would be cut, sharing analysis for exact A/V companions. */
export function recordingAnalysisItemIds(
	items: readonly TimelineItem[],
	itemIds: readonly string[]
): string[] {
	const selected = new Set(itemIds);
	const byGroup = groupByLinkedId(items);
	const groups = new Set<string>();
	const selectedCandidates: TimelineItem[] = [];
	for (const item of items) {
		if (!selected.has(item.id)) continue;
		selectedCandidates.push(item);
		if (item.linkedGroupId) groups.add(item.linkedGroupId);
	}
	const linkedCandidates: TimelineItem[] = [];
	for (const groupId of groups) {
		for (const item of byGroup.get(groupId) ?? NO_GROUP_ITEMS) {
			if (!selected.has(item.id)) linkedCandidates.push(item);
		}
	}
	const resultIds: string[] = [];
	const acceptedByGroup = new Map<string, TimelineItem[]>();
	const acceptedUngrouped = new Set<string>();
	for (const item of [...selectedCandidates, ...linkedCandidates]) {
		if ((item.type !== 'audio' && item.type !== 'video') || !item.mediaId) continue;
		if (!item.linkedGroupId) {
			if (acceptedUngrouped.has(item.id)) continue;
			acceptedUngrouped.add(item.id);
			resultIds.push(item.id);
			continue;
		}
		const groupItems = byGroup.get(item.linkedGroupId) ?? NO_GROUP_ITEMS;
		const accepted = acceptedByGroup.get(item.linkedGroupId);
		if (accepted?.some((candidate) => sameAudioSourceInGroup(candidate, item, groupItems))) {
			continue;
		}
		if (accepted) accepted.push(item);
		else acceptedByGroup.set(item.linkedGroupId, [item]);
		resultIds.push(item.id);
	}
	return resultIds;
}

function timelineRange(item: TimelineItem, range: Interval, fps: number): Interval | null {
	if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end <= range.start)
		return null;
	const first = sourceSecondsToTimelineFrame(item, range.start, fps);
	const last = sourceSecondsToTimelineFrame(item, range.end, fps);
	const start = Math.max(item.from, Math.min(first, last));
	const end = Math.min(item.from + item.durationInFrames, Math.max(first, last));
	return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

function merge(intervals: Interval[]): Interval[] {
	const result: Interval[] = [];
	for (const interval of intervals.toSorted((a, b) => a.start - b.start)) {
		const previous = result.at(-1);
		if (previous && interval.start <= previous.end)
			previous.end = Math.max(previous.end, interval.end);
		else result.push({ ...interval });
	}
	return result;
}

function intersect(left: Interval[], right: Interval[]): Interval[] {
	const a = merge(left);
	const b = merge(right);
	const result: Interval[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		const start = Math.max(a[i]!.start, b[j]!.start);
		const end = Math.min(a[i]!.end, b[j]!.end);
		if (end > start) result.push({ start, end });
		if (a[i]!.end < b[j]!.end) i += 1;
		else j += 1;
	}
	return result;
}

function sourceBoundary(item: TimelineItem, frame: number, fps: number): number {
	// The player returns the preceding sample for reversed frames. Cuts use exclusive boundaries.
	return (
		Math.round(
			timelineOffsetToSourceFrame(item, frame - item.from, fps) + (item.isReversed ? 1 : 0)
		) / getMediaSourceFps(item, fps)
	);
}

/** The source range a clip plays during timeline frames, or null when it has no exact one. */
export function sourceInterval(
	item: TimelineItem,
	interval: Interval,
	fps: number
): Interval | null {
	const first = sourceBoundary(item, interval.start, fps);
	const last = sourceBoundary(item, interval.end, fps);
	const result = { start: Math.min(first, last), end: Math.max(first, last) };
	const mapped = timelineRange(item, result, fps);
	if (!mapped) return null;
	const sourceFrame = 1 / getMediaSourceFps(item, fps);
	if (mapped.start < interval.start) {
		if (item.isReversed) result.end -= sourceFrame;
		else result.start += sourceFrame;
	}
	if (mapped.end > interval.end) {
		if (item.isReversed) result.start += sourceFrame;
		else result.end -= sourceFrame;
	}
	const admitted = timelineRange(item, result, fps);
	return admitted && admitted.start >= interval.start && admitted.end <= interval.end
		? result
		: null;
}

/** Count each linked edit once, using playback duration rather than source-media seconds. */
export function selectedRecordingDuration(
	items: readonly TimelineItem[],
	itemIds: readonly string[],
	fps: number,
	ranges: readonly Omit<RecordingReviewRange, 'kind'>[]
): number {
	if (!Number.isFinite(fps) || fps <= 0) return 0;
	const selected = new Set(itemIds);
	const byId = new Map(items.map((item) => [item.id, item]));
	const groups = new Map<string, Interval[]>();
	for (const range of ranges) {
		const item = byId.get(range.sourceItemId);
		if (!item || !selected.has(item.id)) continue;
		const mapped = timelineRange(item, range, fps);
		if (!mapped) continue;
		const key = item.linkedGroupId ?? item.id;
		groups.set(key, [...(groups.get(key) ?? []), mapped]);
	}
	return (
		[...groups.values()].reduce(
			(total, intervals) =>
				total + merge(intervals).reduce((sum, interval) => sum + interval.end - interval.start, 0),
			0
		) / fps
	);
}

/** Only offer pauses proved silent by every retained linked audio owner. */
export function protectRecordingRanges<T extends RecordingReviewRange>(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	itemIds: readonly string[],
	fps: number,
	ranges: readonly T[]
): T[] {
	if (!Number.isFinite(fps) || fps <= 0) return [];
	const selected = new Set(itemIds);
	const byId = new Map(items.map((item) => [item.id, item]));
	const byGroup = groupByLinkedId(items);
	const effectiveTracks = new Map(effectiveMediaTracks(tracks).map((track) => [track.id, track]));
	const anySolo = [...effectiveTracks.values()].some((track) => track.solo);
	const silence = new Map<string, Interval[]>();
	for (const range of ranges) {
		const item = byId.get(range.sourceItemId);
		if (!item || range.kind !== 'pause') continue;
		const mapped = timelineRange(item, range, fps);
		if (!mapped) continue;
		const list = silence.get(item.id);
		if (list) list.push(mapped);
		else silence.set(item.id, [mapped]);
	}
	const ownerAllowedCache = new Map<string, Interval[]>();
	const groupOwnersCache = new Map<string, TimelineItem[] | null>();
	const resolveGroupOwners = (
		item: TimelineItem
	): { group: TimelineItem[]; owners: TimelineItem[] } | null => {
		const groupKey = item.linkedGroupId ? `g:${item.linkedGroupId}` : `i:${item.id}`;
		const group = item.linkedGroupId ? (byGroup.get(item.linkedGroupId) ?? [item]) : [item];
		if (groupOwnersCache.has(groupKey)) {
			const cached = groupOwnersCache.get(groupKey);
			return cached ? { group, owners: cached } : null;
		}
		if (
			group.some(
				(candidate) =>
					!effectiveTracks.has(candidate.trackId) || effectiveTracks.get(candidate.trackId)?.locked
			)
		) {
			groupOwnersCache.set(groupKey, null);
			return null;
		}
		const owners = group.filter((candidate) => {
			const track = effectiveTracks.get(candidate.trackId);
			return (
				(candidate.type === 'audio' || candidate.type === 'video') &&
				!candidate.audioDetached &&
				!hasLinkedAudioCompanion(candidate, group) &&
				track &&
				!track.muted &&
				track.visible !== false &&
				(!anySolo || track.solo)
			);
		});
		groupOwnersCache.set(groupKey, owners);
		return { group, owners };
	};
	const result: T[] = [];
	for (const range of ranges) {
		const item = byId.get(range.sourceItemId);
		if (!item || !selected.has(item.id) || (item.type !== 'video' && item.type !== 'audio'))
			continue;
		const resolved = resolveGroupOwners(item);
		if (!resolved) continue;
		const { group, owners } = resolved;
		if (!owners.length || (range.kind !== 'pause' && owners.length > 1)) continue;
		const mapped = timelineRange(item, range, fps);
		if (!mapped) continue;
		// Its own quiet is what found the pause, so nothing else has to agree.
		if (
			range.kind === 'pause' &&
			owners.length === 1 &&
			sameAudioSourceInGroup(owners[0]!, item, group)
		) {
			result.push(range);
			continue;
		}
		let safe = [mapped];
		if (range.kind === 'pause') {
			for (const owner of owners) {
				let allowed = ownerAllowedCache.get(owner.id);
				if (!allowed) {
					// Outside this owner's active span it cannot contribute speech. Missing analysis
					// inside that span is not silence, including a failed decoder or absent transcript.
					const ownerSilence = group
						.filter((candidate) => sameAudioSourceInGroup(owner, candidate, group))
						.flatMap((candidate) => silence.get(candidate.id) ?? []);
					allowed = merge([
						{ start: Number.NEGATIVE_INFINITY, end: owner.from },
						...ownerSilence,
						{ start: owner.from + owner.durationInFrames, end: Number.POSITIVE_INFINITY }
					]);
					ownerAllowedCache.set(owner.id, allowed);
				}
				safe = intersect(safe, allowed);
				if (!safe.length) break;
			}
		}
		for (const interval of safe) {
			const source = sourceInterval(item, interval, fps);
			if (source) result.push({ ...range, ...source });
		}
	}
	return result;
}
