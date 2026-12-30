/**
 * Feeds `timeline.check` with what is known about each file's sound (silences and integrated
 * loudness from OPFS `agent-analysis`, or the quiet its transcription found) and with black
 * start and end frames, read within a time budget.
 *
 * Results are stored keyed by media identity (id, size, content hash / mtime)
 * and clip source range so a trim, slip, replace or project switch never reuses
 * stale black-edge readings.
 */
import { ALL_FORMATS, BlobSource, CanvasSink, EncodedPacketSink, Input } from 'mediabunny';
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
import { quietRangesFor } from '../transcript/speech-workflow.svelte';
import { transcriptionService } from '../transcript/transcription-service.svelte';
import { getItemSourceSpanSeconds } from './utils/media-item-frames';
import { effectiveMediaTracks } from './utils/track-groups';
import {
	clearLoadedTimelineCheckMeasurements,
	clipBlackEdgeCacheKey,
	mediaMeasurementFingerprint,
	resolveLoadedTimelineCheckMeasurements,
	setStoredTimelineCheckMeasurements,
	storedClipBlackEdges,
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

/** How long the editor's own check reads frames; the next one goes on where this one stopped. */
const EDGE_READ_BUDGET_MS = 1000;
/** A cloud file is downloaded whole before a frame can be read; a local one is not. */
const MAX_CLOUD_FILE_BYTES = 250 * 1024 * 1024;
const EDGE_FRAME_MAX_EDGE = 48;
const SOURCE_EDGE_TOLERANCE_SECONDS = 0.15;

/**
 * Whether the picture is black at each source time, until `deadline`. The key frame before a
 * time decodes by itself, so it is looked at first; only near a black one is the exact frame
 * worth decoding everything in between.
 */
async function* readBlackness(
	media: MediaMetadata,
	times: readonly number[],
	deadline: number
): AsyncGenerator<{ time: number; black: boolean }> {
	if (typeof OffscreenCanvas !== 'function') return;
	if (media.storageType === 'cloud' && media.fileSize > MAX_CLOUD_FILE_BYTES) return;
	const input = new Input({
		formats: ALL_FORMATS,
		source: new BlobSource(await resolveMediaBlob(media))
	});
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) return;
		await ensureProResDecoderForCodec(track.codec);
		const scale = Math.min(
			1,
			EDGE_FRAME_MAX_EDGE / Math.max(1, track.displayWidth, track.displayHeight)
		);
		const width = Math.max(4, Math.round(track.displayWidth * scale));
		const height = Math.max(4, Math.round(track.displayHeight * scale));
		const context = new OffscreenCanvas(width, height).getContext('2d', {
			alpha: false,
			willReadFrequently: true
		});
		if (!context) return;
		const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
		const packets = new EncodedPacketSink(track);
		const isBlack = (canvas: HTMLCanvasElement | OffscreenCanvas, time: number): boolean => {
			context.drawImage(canvas, 0, 0, width, height);
			const { data } = context.getImageData(0, 0, width, height);
			const grey = greyLevels(data, new Uint8Array(width * height));
			return measureGreyFrameMetrics(grey, width, height, time).isBlack;
		};
		const keyOf = new Map<number, number>();
		for (const time of [...new Set(times)].toSorted((left, right) => left - right)) {
			// The picture can start a moment into the file.
			const key =
				(await packets.getKeyPacket(time, { metadataOnly: true })) ??
				(await packets.getFirstPacket({ metadataOnly: true }));
			if (!key) return;
			keyOf.set(time, key.timestamp);
		}
		// Asked for together, key frames decode one after the other without a new decoder for each.
		const keys = [...new Set(keyOf.values())];
		const blackKeys = new Map<number, boolean>();
		for await (const decoded of sink.canvasesAtTimestamps(keys)) {
			const key = keys[blackKeys.size]!;
			blackKeys.set(key, decoded ? isBlack(decoded.canvas, key) : true);
			if (performance.now() > deadline) break;
		}
		for (const [time, key] of keyOf) {
			const black = blackKeys.get(key);
			if (black === undefined) continue;
			if (!black) {
				yield { time, black };
				continue;
			}
			if (performance.now() > deadline) return;
			const decoded = await sink.getCanvas(Math.max(time, key));
			if (decoded) yield { time, black: isBlack(decoded.canvas, time) };
		}
	} finally {
		input.dispose();
	}
}

/**
 * Load what is known about the sound of each file (silences and loudness) and read clip-edge
 * pictures for black frames on the current timeline, storing them keyed by media
 * identity and source range for `runLiveTimelineCheck`.
 */
export async function loadTimelineCheckMeasurements(options?: {
	items?: readonly TimelineItem[];
	tracks?: readonly TimelineTrack[];
	fps?: number;
	mediaEntries?: ReadonlyMap<string, MediaPoolEntry>;
	offlineMediaIds?: ReadonlySet<string>;
	includeBlackEdges?: boolean;
	edgeReadMs?: number;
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
	// Edges an earlier check read stay valid: their key names the file and the source range.
	const clipBlackEdgesByKey = new Map(storedClipBlackEdges());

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
			if (!sourceSilencesByFingerprint.has(fp)) {
				// Transcribing listened to the whole recording already.
				await transcriptionService.hydrateSourceTranscript(mediaId).catch(() => null);
				const quiet = quietRangesFor(mediaId, 'signal');
				if (quiet) sourceSilencesByFingerprint.set(fp, quiet);
			}
		})
	);

	// 2. Check visible video clips for black start/end frames from cache first, then frame reads.
	if (options?.includeBlackEdges !== false) {
		const visibleTrackIds = new Set(
			effectiveMediaTracks(tracks)
				.filter((track) => track.visible !== false)
				.map((track) => track.id)
		);
		const unread = new Map<
			string,
			{ media: MediaMetadata; clips: Array<{ key: string; first: number; last: number }> }
		>();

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
			if (
				probe &&
				probe.blackStart !== null &&
				probe.blackEnd !== null &&
				coversStart &&
				coversEnd
			) {
				clipBlackEdgesByKey.set(edgeKey, {
					start: item.isReversed ? probe.blackEnd : probe.blackStart,
					end: item.isReversed ? probe.blackStart : probe.blackEnd
				});
				continue;
			}

			const last = Math.max(span.start, span.end - 1 / fps);
			const wanted = unread.get(media.id) ?? { media, clips: [] };
			wanted.clips.push({
				key: edgeKey,
				first: item.isReversed ? last : span.start,
				last: item.isReversed ? span.start : last
			});
			unread.set(media.id, wanted);
		}

		const deadline = performance.now() + (options?.edgeReadMs ?? EDGE_READ_BUDGET_MS);
		for (const { media, clips } of unread.values()) {
			if (performance.now() > deadline) break;
			const blackAt = new Map<number, boolean>();
			try {
				const times = clips.flatMap((clip) => [clip.first, clip.last]);
				for await (const { time, black } of readBlackness(media, times, deadline))
					blackAt.set(time, black);
			} catch {
				// A file that cannot be read is reported as not checked.
			}
			for (const clip of clips) {
				const start = blackAt.get(clip.first);
				const end = blackAt.get(clip.last);
				if (start !== undefined && end !== undefined)
					clipBlackEdgesByKey.set(clip.key, { start, end });
			}
		}
	}

	setStoredTimelineCheckMeasurements({
		sourceSilencesByFingerprint,
		sourceLoudnessByFingerprint,
		clipBlackEdgesByKey
	});

	return resolveLoadedTimelineCheckMeasurements(items, mediaEntries, fps);
}
