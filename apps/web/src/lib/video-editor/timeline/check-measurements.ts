/**
 * Feeds `timeline.check` with cached per-file audio measurements (silences and
 * integrated loudness from OPFS `agent-analysis`) and cheap black start/end
 * frame checks using the existing Mediabunny CanvasSink frame reader.
 *
 * Results are stored keyed by media identity (id, size, content hash / mtime)
 * and clip source range so a trim, slip, replace or project switch never reuses
 * stale black-edge readings.
 */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { readCachedAudioAnalysis } from '#lib/editor-agent/audio-analysis-jobs.ts';
import { measureGreyFrameMetrics, readCachedMediaQuickProbe } from '../media/media-quick-probe';
import { mediaRecovery } from '../media/media-recovery.svelte';
import { mediaPool, type MediaPoolEntry } from '../media/pool.svelte';
import { ensureProResDecoderForCodec } from '../media/prores-decoder';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { greyLevels } from '../media/source-motion/source-motion';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { timelineStore } from './stores/timeline-store.svelte';
import type { SourceRange } from './source-range';
import { getItemSourceSpanSeconds } from './utils/media-item-frames';
import { effectiveMediaTracks } from './utils/track-groups';
import {
	clearLoadedTimelineCheckMeasurements,
	clipBlackEdgeCacheKey,
	mediaMeasurementFingerprint,
	resolveLoadedTimelineCheckMeasurements,
	setStoredTimelineCheckMeasurements,
	type ClipBlackEdges,
	type TimelineCheckMeasurements
} from './check-measurements-state';

export {
	clearLoadedTimelineCheckMeasurements,
	clipBlackEdgeCacheKey,
	mediaMeasurementFingerprint,
	resolveLoadedTimelineCheckMeasurements,
	type ClipBlackEdges,
	type TimelineCheckMeasurements
};

/** Keep black-frame inspection cheap inside `timeline.check`. */
const MAX_CHEAP_BLACK_EDGE_CLIPS = 12;
const MAX_CHEAP_FILE_BYTES = 250 * 1024 * 1024;
const EDGE_FRAME_MAX_EDGE = 48;
const SOURCE_EDGE_TOLERANCE_SECONDS = 0.15;

/** Cheaply inspect the first and last frame of one video clip using the existing frame reader. */
async function readClipEdgeBlackness(
	media: MediaMetadata,
	startSeconds: number,
	endSeconds: number
): Promise<ClipBlackEdges | null> {
	if (typeof OffscreenCanvas !== 'function') return null;
	if (media.fileSize > MAX_CHEAP_FILE_BYTES) return null;
	let input: Input | null = null;
	try {
		const blob = await resolveMediaBlob(media);
		input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
		const track = await input.getPrimaryVideoTrack();
		if (!track) return null;
		await ensureProResDecoderForCodec(track.codec);
		const scale = Math.min(
			1,
			EDGE_FRAME_MAX_EDGE / Math.max(1, track.displayWidth, track.displayHeight)
		);
		const width = Math.max(4, Math.round(track.displayWidth * scale));
		const height = Math.max(4, Math.round(track.displayHeight * scale));
		const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
		const scratch = new OffscreenCanvas(width, height);
		const context = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
		if (!context) {
			// SAFETY: mediabunny CanvasSink exposes an optional dispose() in newer builds.
			(sink as CanvasSink & { dispose?: () => void }).dispose?.();
			return null;
		}
		const checkAt = async (time: number): Promise<boolean | null> => {
			const decoded = await sink.getCanvas(Math.max(0, time));
			if (!decoded) return null;
			context.drawImage(decoded.canvas, 0, 0, width, height);
			const { data } = context.getImageData(0, 0, width, height);
			const grey = greyLevels(data, new Uint8Array(width * height));
			return measureGreyFrameMetrics(grey, width, height, decoded.timestamp).isBlack;
		};
		try {
			const startBlack = await checkAt(startSeconds);
			const endBlack =
				Math.abs(endSeconds - startSeconds) < 0.05 ? startBlack : await checkAt(endSeconds);
			if (startBlack === null || endBlack === null) return null;
			return { start: startBlack, end: endBlack };
		} finally {
			// SAFETY: mediabunny CanvasSink exposes an optional dispose() in newer builds.
			(sink as CanvasSink & { dispose?: () => void }).dispose?.();
		}
	} catch {
		return null;
	} finally {
		input?.dispose?.();
	}
}

/**
 * Load cached audio measurements (silences and loudness) and cheap clip-edge
 * black-frame checks for the current timeline, storing them keyed by media
 * identity and source range for `runLiveTimelineCheck`.
 */
export async function loadTimelineCheckMeasurements(options?: {
	items?: readonly TimelineItem[];
	tracks?: readonly TimelineTrack[];
	fps?: number;
	mediaEntries?: ReadonlyMap<string, MediaPoolEntry>;
	offlineMediaIds?: ReadonlySet<string>;
}): Promise<TimelineCheckMeasurements> {
	const items = options?.items ?? timelineStore.items;
	const tracks = options?.tracks ?? timelineStore.tracks;
	const fps = Math.max(1, options?.fps ?? timelineStore.fps);
	const mediaEntries =
		options?.mediaEntries ??
		new Map(
			mediaPool.order.flatMap((id) => {
				const entry = mediaPool.entry(id);
				return entry ? [[id, entry] as const] : [];
			})
		);
	const offlineMediaIds =
		options?.offlineMediaIds ?? new Set(mediaRecovery.sourceIssues.map((issue) => issue.mediaId));

	const sourceSilencesByFingerprint = new Map<string, SourceRange[]>();
	const sourceLoudnessByFingerprint = new Map<string, number>();
	const clipBlackEdgesByKey = new Map<string, ClipBlackEdges>();

	// 1. Gather cached silences and loudness for every referenced media asset (zero audio decoding).
	const mediaIds = new Set<string>();
	for (const item of items) {
		if (!item.disabled && item.mediaId) mediaIds.add(item.mediaId);
	}

	const probeByMedia = new Map<string, Awaited<ReturnType<typeof readCachedMediaQuickProbe>>>();

	await Promise.all(
		[...mediaIds].map(async (mediaId) => {
			const media = mediaEntries.get(mediaId)?.media;
			if (!media) return;
			const fp = mediaMeasurementFingerprint(media);
			const [cachedAudio, cachedProbe] = await Promise.all([
				readCachedAudioAnalysis(media).catch(() => null),
				readCachedMediaQuickProbe(media).catch(() => null)
			]);
			probeByMedia.set(mediaId, cachedProbe);
			if (cachedAudio) {
				sourceSilencesByFingerprint.set(fp, cachedAudio.silences);
				if (cachedAudio.integratedLufs !== null) {
					sourceLoudnessByFingerprint.set(fp, cachedAudio.integratedLufs);
				}
			}
			if (cachedProbe) {
				if (!sourceSilencesByFingerprint.has(fp) && cachedProbe.silencesFullCoverage) {
					sourceSilencesByFingerprint.set(fp, cachedProbe.silences);
				}
				if (
					!sourceLoudnessByFingerprint.has(fp) &&
					cachedProbe.loudnessMeasured &&
					cachedProbe.loudnessLufs !== null
				) {
					sourceLoudnessByFingerprint.set(fp, cachedProbe.loudnessLufs);
				}
			}
		})
	);

	// 2. Check visible video clips for black start/end frames from cache first, then cheap frame reads.
	const visibleTrackIds = new Set(
		effectiveMediaTracks(tracks)
			.filter((track) => track.visible !== false)
			.map((track) => track.id)
	);
	let decodedCount = 0;

	for (const item of items) {
		if (item.disabled || item.type !== 'video' || !item.mediaId) continue;
		if (!visibleTrackIds.has(item.trackId)) continue;
		const entry = mediaEntries.get(item.mediaId);
		const media = entry?.media;
		if (!media || entry?.status === 'failed' || offlineMediaIds.has(media.id)) continue;

		const span = getItemSourceSpanSeconds(item, fps);
		const edgeKey = clipBlackEdgeCacheKey(item, media, fps);
		if (!span || !edgeKey) continue;
		if (clipBlackEdgesByKey.has(edgeKey)) continue;

		const probe = probeByMedia.get(media.id);
		const coversStart = span.start <= SOURCE_EDGE_TOLERANCE_SECONDS;
		const coversEnd =
			media.duration > 0 && media.duration - span.end <= SOURCE_EDGE_TOLERANCE_SECONDS;
		if (probe && probe.blackStart !== null && probe.blackEnd !== null && coversStart && coversEnd) {
			clipBlackEdgesByKey.set(edgeKey, {
				start: item.isReversed ? probe.blackEnd : probe.blackStart,
				end: item.isReversed ? probe.blackStart : probe.blackEnd
			});
			continue;
		}

		// Fall back to the existing frame reader only when cheap.
		if (decodedCount >= MAX_CHEAP_BLACK_EDGE_CLIPS) continue;
		if (media.fileSize > MAX_CHEAP_FILE_BYTES) continue;
		decodedCount++;
		const firstTime = item.isReversed ? Math.max(span.start, span.end - 1 / fps) : span.start;
		const lastTime = item.isReversed ? span.start : Math.max(span.start, span.end - 1 / fps);
		const edgeResult = await readClipEdgeBlackness(media, firstTime, lastTime);
		if (edgeResult) {
			clipBlackEdgesByKey.set(edgeKey, edgeResult);
		}
	}

	setStoredTimelineCheckMeasurements({
		sourceSilencesByFingerprint,
		sourceLoudnessByFingerprint,
		clipBlackEdgesByKey
	});

	return resolveLoadedTimelineCheckMeasurements(items, mediaEntries, fps);
}
