/**
 * Lightweight state holder for cached `timeline.check` measurements.
 * Kept separate from `check-measurements.ts` so initial route loads and
 * project-switch cleanup do not pull in Mediabunny or analysis code.
 *
 * Black-edge results are keyed by media identity (id, byte size, content hash
 * or mtime) plus clip source range and reversal flag, so a trim, slip, replace
 * or project switch never surfaces stale black-frame findings.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { MediaPoolEntry } from '../media/pool.svelte';
import type { TimelineItem } from '../project/types';
import type { SourceRange } from './source-range';
import { getItemSourceSpanSeconds } from './utils/media-item-frames';

export interface ClipBlackEdges {
	start: boolean;
	end: boolean;
}

export interface TimelineCheckMeasurements {
	sourceSilencesByMedia: Map<string, SourceRange[]>;
	sourceLoudnessByMedia: Map<string, number>;
	clipBlackEdgesByItem: Map<string, ClipBlackEdges>;
}

export interface StoredTimelineCheckMeasurements {
	sourceSilencesByFingerprint: Map<string, SourceRange[]>;
	sourceLoudnessByFingerprint: Map<string, number>;
	clipBlackEdgesByKey: Map<string, ClipBlackEdges>;
}

export function mediaMeasurementFingerprint(media: MediaMetadata): string {
	return `${media.id}|${media.fileSize}|${media.contentHash ?? media.fileLastModified ?? ''}`;
}

export function clipBlackEdgeCacheKey(
	item: TimelineItem,
	media: MediaMetadata,
	fps: number
): string | null {
	const span = getItemSourceSpanSeconds(item, fps);
	if (!span) return null;
	const startMs = Math.round(span.start * 1000);
	const endMs = Math.round(span.end * 1000);
	const reversed = item.isReversed ? '1' : '0';
	return `${mediaMeasurementFingerprint(media)}|${startMs}|${endMs}|${reversed}`;
}

let storedMeasurements: StoredTimelineCheckMeasurements | null = null;

export function setStoredTimelineCheckMeasurements(
	measurements: StoredTimelineCheckMeasurements
): void {
	storedMeasurements = measurements;
}

export function storedClipBlackEdges(): ReadonlyMap<string, ClipBlackEdges> {
	return storedMeasurements?.clipBlackEdgesByKey ?? new Map();
}

export function clearLoadedTimelineCheckMeasurements(): void {
	storedMeasurements = null;
}

/**
 * Resolve stored measurements against the live timeline items and media pool,
 * dropping any entry whose media fingerprint or clip source range changed.
 */
export function resolveLoadedTimelineCheckMeasurements(
	items: readonly TimelineItem[],
	mediaEntries: ReadonlyMap<string, MediaPoolEntry>,
	fps: number
): TimelineCheckMeasurements {
	const sourceSilencesByMedia = new Map<string, SourceRange[]>();
	const sourceLoudnessByMedia = new Map<string, number>();
	const clipBlackEdgesByItem = new Map<string, ClipBlackEdges>();
	if (!storedMeasurements) {
		return { sourceSilencesByMedia, sourceLoudnessByMedia, clipBlackEdgesByItem };
	}

	const seenMedia = new Set<string>();
	for (const item of items) {
		if (item.disabled || !item.mediaId) continue;
		const media = mediaEntries.get(item.mediaId)?.media;
		if (!media) continue;

		if (!seenMedia.has(media.id)) {
			seenMedia.add(media.id);
			const fp = mediaMeasurementFingerprint(media);
			const silences = storedMeasurements.sourceSilencesByFingerprint.get(fp);
			if (silences) sourceSilencesByMedia.set(media.id, silences);
			const loudness = storedMeasurements.sourceLoudnessByFingerprint.get(fp);
			if (loudness !== undefined) sourceLoudnessByMedia.set(media.id, loudness);
		}

		if (item.type === 'video') {
			const edgeKey = clipBlackEdgeCacheKey(item, media, fps);
			if (edgeKey) {
				const edges = storedMeasurements.clipBlackEdgesByKey.get(edgeKey);
				if (edges) clipBlackEdgesByItem.set(item.id, edges);
			}
		}
	}

	return { sourceSilencesByMedia, sourceLoudnessByMedia, clipBlackEdgesByItem };
}
