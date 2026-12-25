/**
 * Feeds `timeline.check` with cached per-file audio measurements (silences and
 * integrated loudness from OPFS `agent-analysis`) and cheap black start/end
 * frame checks using the existing Mediabunny CanvasSink frame reader.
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

export interface ClipBlackEdges {
	start: boolean;
	end: boolean;
}

export interface TimelineCheckMeasurements {
	sourceSilencesByMedia: Map<string, SourceRange[]>;
	sourceLoudnessByMedia: Map<string, number>;
	clipBlackEdgesByItem: Map<string, ClipBlackEdges>;
}

/** Keep black-frame inspection cheap inside `timeline.check`. */
const MAX_CHEAP_BLACK_EDGE_CLIPS = 12;
const MAX_CHEAP_FILE_BYTES = 250 * 1024 * 1024;
const EDGE_FRAME_MAX_EDGE = 48;
const SOURCE_EDGE_TOLERANCE_SECONDS = 0.15;

let loadedMeasurements: TimelineCheckMeasurements | null = null;

export function getLoadedTimelineCheckMeasurements(): TimelineCheckMeasurements {
	return (
		loadedMeasurements ?? {
			sourceSilencesByMedia: new Map(),
			sourceLoudnessByMedia: new Map(),
			clipBlackEdgesByItem: new Map()
		}
	);
}

export function clearLoadedTimelineCheckMeasurements(): void {
	loadedMeasurements = null;
}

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
 * black-frame checks for the current timeline, storing them for `runLiveTimelineCheck`.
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

	const sourceSilencesByMedia = new Map<string, SourceRange[]>();
	const sourceLoudnessByMedia = new Map<string, number>();
	const clipBlackEdgesByItem = new Map<string, ClipBlackEdges>();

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
			const [cachedAudio, cachedProbe] = await Promise.all([
				readCachedAudioAnalysis(media).catch(() => null),
				readCachedMediaQuickProbe(media).catch(() => null)
			]);
			probeByMedia.set(mediaId, cachedProbe);
			if (cachedAudio) {
				sourceSilencesByMedia.set(mediaId, cachedAudio.silences);
				if (cachedAudio.integratedLufs !== null) {
					sourceLoudnessByMedia.set(mediaId, cachedAudio.integratedLufs);
				}
			}
			if (cachedProbe) {
				if (!sourceSilencesByMedia.has(mediaId) && cachedProbe.silencesFullCoverage) {
					sourceSilencesByMedia.set(mediaId, cachedProbe.silences);
				}
				if (
					!sourceLoudnessByMedia.has(mediaId) &&
					cachedProbe.loudnessMeasured &&
					cachedProbe.loudnessLufs !== null
				) {
					sourceLoudnessByMedia.set(mediaId, cachedProbe.loudnessLufs);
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
		if (!span) continue;

		const probe = probeByMedia.get(media.id);
		const coversStart = span.start <= SOURCE_EDGE_TOLERANCE_SECONDS;
		const coversEnd =
			media.duration > 0 && media.duration - span.end <= SOURCE_EDGE_TOLERANCE_SECONDS;
		if (probe && probe.blackStart !== null && probe.blackEnd !== null && coversStart && coversEnd) {
			clipBlackEdgesByItem.set(item.id, {
				start: probe.blackStart,
				end: probe.blackEnd
			});
			continue;
		}

		// Fall back to the existing frame reader only when cheap.
		if (decodedCount >= MAX_CHEAP_BLACK_EDGE_CLIPS) continue;
		if (media.fileSize > MAX_CHEAP_FILE_BYTES) continue;
		decodedCount++;
		const edgeResult = await readClipEdgeBlackness(
			media,
			span.start,
			Math.max(span.start, span.end - 1 / fps)
		);
		if (edgeResult) {
			clipBlackEdgesByItem.set(item.id, edgeResult);
		}
	}

	const measurements: TimelineCheckMeasurements = {
		sourceSilencesByMedia,
		sourceLoudnessByMedia,
		clipBlackEdgesByItem
	};
	loadedMeasurements = measurements;
	return measurements;
}
