/*
 * Quick trim: one source, a list of kept ranges. The timeline is the result
 * (the kept ranges back to back on V1, ready for instant export), and every
 * change rebuilds it as one undo entry through the same clip factory that cut
 * lists and the Quick trim preset use.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../../project/types';
import { editorSession } from '../../editor.svelte';
import { mediaPool } from '../../media/pool.svelte';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { primaryTrack, sourceRangeItems } from './source-ranges';

/** A range of the source, in source seconds. */
export interface SourceRange {
	start: number;
	end: number;
}

export interface KeptRange extends SourceRange {
	itemId: string;
	/** Where the range starts on the timeline. */
	from: number;
}

const EPSILON = 1e-3;

/** Sorted, clamped and merged ranges, then without any still shorter than `minimum` seconds. */
function normalizeRanges(
	ranges: readonly SourceRange[],
	duration: number,
	minimum = 0.05
): SourceRange[] {
	const clamped = ranges
		.map((range) => ({
			start: Math.max(0, Math.min(duration, Math.min(range.start, range.end))),
			end: Math.max(0, Math.min(duration, Math.max(range.start, range.end)))
		}))
		.filter((range) => range.end > range.start)
		.toSorted((left, right) => left.start - right.start);
	const merged: SourceRange[] = [];
	for (const range of clamped) {
		const last = merged.at(-1);
		if (last && range.start <= last.end + EPSILON) last.end = Math.max(last.end, range.end);
		else merged.push({ ...range });
	}
	return merged.filter((range) => range.end - range.start >= minimum);
}

export function addRange(
	ranges: readonly SourceRange[],
	range: SourceRange,
	duration: number
): SourceRange[] {
	return normalizeRanges([...ranges, range], duration);
}

export function subtractRange(
	ranges: readonly SourceRange[],
	range: SourceRange,
	duration: number
): SourceRange[] {
	const start = Math.min(range.start, range.end);
	const end = Math.max(range.start, range.end);
	return normalizeRanges(
		ranges.flatMap((kept) => {
			if (kept.end <= start || kept.start >= end) return [kept];
			return [
				{ start: kept.start, end: Math.min(kept.end, start) },
				{ start: Math.max(kept.start, end), end: kept.end }
			].filter((piece) => piece.end > piece.start);
		}),
		duration
	);
}

/** The parts of the source that the ranges leave out. */
export function complementRanges(ranges: readonly SourceRange[], duration: number): SourceRange[] {
	const gaps: SourceRange[] = [];
	let cursor = 0;
	for (const range of normalizeRanges(ranges, duration, 0)) {
		if (range.start > cursor + EPSILON) gaps.push({ start: cursor, end: range.start });
		cursor = Math.max(cursor, range.end);
	}
	if (duration > cursor + EPSILON) gaps.push({ start: cursor, end: duration });
	return normalizeRanges(gaps, duration);
}

/** "0:02.0", "1:04.5": source time to a tenth of a second. */
export function formatRangeTime(seconds: number): string {
	const tenths = Math.max(0, Math.round(seconds * 10));
	const minutes = Math.floor(tenths / 600);
	const rest = (tenths % 600) / 10;
	return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** True while the source is still whole: nothing marked yet. */
export function isWholeSource(ranges: readonly SourceRange[], duration: number): boolean {
	return (
		ranges.length === 1 &&
		ranges[0]!.start <= 0.05 &&
		Math.abs(ranges[0]!.end - duration) <= Math.max(0.05, duration * 0.001)
	);
}

/** The one source a Quick trim project cuts: the media of its first clip. */
export function quickTrimMedia(): MediaMetadata | undefined {
	const first = timelineStore.items
		.filter((item) => (item.type === 'video' || item.type === 'audio') && item.mediaId)
		.toSorted((left, right) => left.from - right.from)[0];
	return first?.mediaId ? mediaPool.get(first.mediaId) : undefined;
}

/** The clips of `mediaId` on the timeline as source ranges, in timeline order. */
export function keptRanges(mediaId: string): KeptRange[] {
	const fps = timelineStore.fps;
	return timelineStore.items
		.filter(
			(item) =>
				item.mediaId === mediaId &&
				(item.type === 'video' || item.type === 'audio') &&
				!item.disabled &&
				// A video clip carries its audio; detached audio mirrors it and is not a range.
				!(item.type === 'audio' && item.linkedGroupId !== undefined)
		)
		.toSorted((left, right) => left.from - right.from)
		.map((item) => {
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
			const start = (item.sourceStart ?? 0) / sourceFps;
			return {
				itemId: item.id,
				from: item.from,
				start,
				end: start + item.durationInFrames / fps
			};
		});
}

function nearest(candidates: readonly number[], seconds: number, within = 2): number {
	let best = seconds;
	let distance = within;
	for (const time of candidates) {
		const gap = Math.abs(time - seconds);
		if (gap < distance) {
			best = time;
			distance = gap;
		}
	}
	return best;
}

/**
 * Moves a range onto clean cuts so instant export can copy it: the start to
 * the nearest keyframe and the end to the nearest decode-order cut, both read
 * from the same packet index the export planner uses. Falls back to the
 * keyframes recorded at import when the file cannot be read.
 */
export async function snapRangeToCleanCuts(
	media: MediaMetadata,
	range: SourceRange
): Promise<SourceRange> {
	try {
		const { probeInstantSource } = await import('../../export/instant-sources');
		const video = (await probeInstantSource(media)).video;
		if (!video) return range;
		return {
			start: nearest(video.keyframes, range.start),
			end: video.closedCuts ? nearest(video.closedCuts, range.end) : range.end
		};
	} catch {
		const keyframes = media.keyframeTimestamps ?? [];
		return { start: nearest(keyframes, range.start), end: range.end };
	}
}

/**
 * Replaces the clips of `media` with the kept ranges, back to back from the
 * start of V1 (or A1 for an audio file), as one undo entry.
 */
export function setKeptRanges(media: MediaMetadata, ranges: readonly SourceRange[]): boolean {
	const kept = normalizeRanges(ranges, media.duration);
	const track = primaryTrack(
		timelineStore.tracks,
		media.tags.includes('audio') ? 'audio' : 'video'
	);
	if (!track || kept.length === 0) return false;
	const items = sourceRangeItems(
		kept.map((range) => ({ media, range })),
		{
			trackId: track.id,
			from: 0,
			fps: timelineStore.fps,
			canvas: {
				width: sequenceStore.activeWidth || editorSession.project?.metadata.width || 1920,
				height: sequenceStore.activeHeight || editorSession.project?.metadata.height || 1080
			}
		}
	);
	return execute('QUICK_TRIM_RANGES', () => {
		const existing = timelineStore.items.filter((item) => item.mediaId === media.id);
		const preservedHide = new Map<string, NonNullable<TimelineItem['hideAreas']>[number]>();
		let preservedStabilization: TimelineItem['stabilization'];
		for (const item of existing) {
			if (item.type !== 'video') continue;
			if (!preservedStabilization && item.stabilization) {
				preservedStabilization = item.stabilization;
			}
			for (const area of item.hideAreas ?? []) {
				if (!preservedHide.has(area.id)) preservedHide.set(area.id, area);
			}
		}
		const hideAreas = preservedHide.size > 0 ? [...preservedHide.values()] : undefined;
		const removed = existing.map((item) => item.id);
		timelineStore._removeItems(removed);
		for (const item of items) {
			timelineStore._addItem(
				item.type === 'video' && (hideAreas || preservedStabilization)
					? {
							...item,
							...(hideAreas ? { hideAreas } : undefined),
							...(preservedStabilization ? { stabilization: preservedStabilization } : undefined)
						}
					: item
			);
		}
		return true;
	});
}
