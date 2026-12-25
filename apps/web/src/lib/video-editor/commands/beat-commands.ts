/**
 * Beat detection and beat-aligned cut commands shared by the UI and AI agents.
 * Heavy beat-analysis and rolling-cut modules are dynamically imported inside
 * `run` so editor first load pays zero analysis code cost.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { BeatAnalysisResult } from '../audio/beat-detection/types';
import { editorSelection } from '../editor-selection.svelte';
import { mediaPool } from '../media/pool.svelte';
import { mediaTaskId, mediaTasks } from '../media/media-tasks.svelte';
import type { TimelineItem } from '../project/types';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import {
	getItemSourceSpanSeconds,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import { commandFailure, defineEditorCommand } from './types';

const BEAT_CACHE_TOOL = 'music_beats';

function round(value: number, digits = 3): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

/** Decode and analyze beats for a source media asset, reusing OPFS cache when available. */
export async function analyzeMediaBeatsCached(
	media: MediaMetadata,
	signal?: AbortSignal
): Promise<BeatAnalysisResult> {
	const [
		{ analysisJobKey, loadPersistedAnalysis, savePersistedAnalysis },
		{ resolveMediaBlob },
		{ BeatAnalyzer }
	] = await Promise.all([
		import('#lib/editor-agent/analysis-jobs.ts'),
		import('../media/resolve-media-blob'),
		import('../audio/beat-detection/analyzer')
	]);
	const key = analysisJobKey(media);
	const cached = await loadPersistedAnalysis<BeatAnalysisResult>(BEAT_CACHE_TOOL, media.id, key);
	if (cached && Array.isArray(cached.beats) && Array.isArray(cached.sections)) {
		return cached;
	}
	const blob = await resolveMediaBlob(media, { signal });
	const analyzer = new BeatAnalyzer();
	const result = await analyzer.analyzeBlob(blob, signal);
	await savePersistedAnalysis(BEAT_CACHE_TOOL, media.id, key, result);
	return result;
}

function mapBeatAnalysisOutput(result: BeatAnalysisResult, fps: number, item: TimelineItem | null) {
	const visible = item ? getItemSourceSpanSeconds(item, fps) : null;
	const toFrame = (sourceSec: number) =>
		item ? sourceSecondsToTimelineFrame(item, sourceSec, fps) : Math.round(sourceSec * fps);
	const toSeconds = (sourceSec: number) =>
		item ? round(toFrame(sourceSec) / fps, 3) : round(sourceSec, 3);

	const inRange = (sourceSec: number) =>
		!visible || (sourceSec >= visible.start - 1e-6 && sourceSec <= visible.end + 1e-6);

	const filteredBeats = result.beats.filter((beat) => inRange(beat.time));
	const filteredDownbeats = result.downbeats.filter((time) => inRange(time));

	const beatFrames = filteredBeats.map((beat) => toFrame(beat.time));
	const beatTimesSeconds = filteredBeats.map((beat) => toSeconds(beat.time));
	const strongBeatFrames = filteredDownbeats.map((time) => toFrame(time));
	const strongBeatTimesSeconds = filteredDownbeats.map((time) => toSeconds(time));

	const sections = (result.sections ?? [])
		.map((section) => {
			const start = visible ? Math.max(visible.start, section.startSeconds) : section.startSeconds;
			const end = visible ? Math.min(visible.end, section.endSeconds) : section.endSeconds;
			if (end <= start + 0.05) return null;
			return {
				kind: section.kind,
				start_seconds: toSeconds(start),
				end_seconds: toSeconds(end),
				start_frame: toFrame(start),
				end_frame: toFrame(end),
				loudness_lufs: round(section.loudnessLufs, 1)
			};
		})
		.filter((entry): entry is NonNullable<typeof entry> => entry !== null);

	const tempoChanges = (result.tempoSegments ?? []).map((seg) => {
		const start = visible ? Math.max(visible.start, seg.startSeconds) : seg.startSeconds;
		const end = visible ? Math.min(visible.end, seg.endSeconds) : seg.endSeconds;
		return {
			start_seconds: toSeconds(start),
			end_seconds: toSeconds(end),
			start_frame: toFrame(start),
			end_frame: toFrame(end),
			bpm: seg.bpm,
			confidence: seg.confidence
		};
	});

	return {
		fps,
		time_domain: item ? ('timeline' as const) : ('source' as const),
		bpm: result.bpm,
		confidence: result.confidence,
		bpm_alternatives: result.alternatives,
		tempo_changes: tempoChanges,
		beat_count: beatFrames.length,
		beat_times_seconds: beatTimesSeconds,
		beat_frames: beatFrames,
		strong_beat_times_seconds: strongBeatTimesSeconds,
		strong_beat_frames: strongBeatFrames,
		sections,
		measured: ['bpm', 'beats', 'strong_beats', 'tempo_changes', 'sections'],
		unmeasured: result.bpm === 0 ? ['beats (no steady pulse detected)'] : []
	};
}

interface ResolvedBeatTarget {
	item: TimelineItem | null;
	media: MediaMetadata | null;
	error?: string;
}

function resolveTarget(args: { itemId?: string; mediaId?: string }): ResolvedBeatTarget {
	if (args.itemId) {
		const item = timelineStore.itemById.get(args.itemId);
		if (!item) return { item: null, media: null, error: `Timeline item ${args.itemId} not found` };
		if (item.type !== 'audio' && item.type !== 'video') {
			return {
				item: null,
				media: null,
				error:
					m.video_editor_beat_unsupported_clip?.() ??
					'Beat detection works on audio and video clips.'
			};
		}
		const media = item.mediaId ? (mediaPool.get(item.mediaId) ?? null) : null;
		if (!media) {
			return {
				item: null,
				media: null,
				error: m.video_editor_beat_missing_media?.() ?? 'Source media not found.'
			};
		}
		return { item, media };
	}
	if (args.mediaId) {
		const media = mediaPool.get(args.mediaId) ?? null;
		if (!media) return { item: null, media: null, error: `Media ${args.mediaId} not found` };
		return { item: null, media };
	}
	const selectedId = editorSelection.itemId;
	if (selectedId) return resolveTarget({ itemId: selectedId });
	return {
		item: null,
		media: null,
		error: m.video_editor_command_reason_select_clip()
	};
}

export const detectBeatsCommand = defineEditorCommand({
	id: 'music.detectBeats',
	label: m.video_editor_beats_detect,
	scope: 'timeline',
	description:
		'Detect tempo (including tempo changes), beat times, strong downbeats and energy sections (quiet, build, loud) in seconds and frames for a timeline clip (itemId) or a source media file (mediaId). Adds beat markers when given a timeline clip unless placeMarkers is false. Results are cached with the file.',
	exclusive: true,
	args: z.strictObject({
		itemId: z.string().min(1).optional(),
		mediaId: z.string().min(1).optional(),
		placeMarkers: z.boolean().optional()
	}),
	enabled: (_ctx, args) => {
		if (args.itemId || args.mediaId || editorSelection.itemId) return true;
		return m.video_editor_command_reason_select_clip();
	},
	run: async (_ctx, args) => {
		const target = resolveTarget(args);
		if (!target.media) {
			return commandFailure('missing', target.error ?? m.video_editor_command_reason_select_clip());
		}
		if (target.media.hasAudio === false || target.media.audioCodecSupported === false) {
			return commandFailure(
				'unsupported',
				m.video_editor_beat_unsupported_audio?.() ?? 'This media has no decodable audio.'
			);
		}
		const controller = new AbortController();
		const taskId = mediaTaskId('beat-detection', target.item?.id ?? target.media.id);
		const revision = mediaTasks.start({
			id: taskId,
			kind: 'beat-detection',
			mediaId: target.media.id,
			label: target.item?.label ?? target.media.fileName,
			progress: null,
			onCancel: () => controller.abort()
		});
		try {
			const analysis = await analyzeMediaBeatsCached(target.media, controller.signal);
			const fps = timelineStore.fps;
			let markersCreated = 0;
			if (target.item && args.placeMarkers !== false && analysis.beats.length > 0) {
				const [{ beatsToMarkers }, { addBeatMarkersAtomic }] = await Promise.all([
					import('../audio/beat-detection/marker-mapping'),
					import('../audio/beat-detection/beat-actions')
				]);
				const markers = beatsToMarkers(analysis.beats, analysis.downbeats, {
					fps,
					item: target.item
				});
				markersCreated = addBeatMarkersAtomic(markers);
			}
			const output = mapBeatAnalysisOutput(analysis, fps, target.item);
			return {
				ok: true as const,
				changed: markersCreated > 0,
				...(target.item && { item_id: target.item.id }),
				media_id: target.media.id,
				markers_created: markersCreated,
				...output,
				notice:
					output.beat_count > 0
						? m.video_editor_beat_success({ count: output.beat_count })
						: m.video_editor_beat_none_found(),
				tone: 'success' as const
			};
		} catch (error) {
			if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
			return commandFailure('failed', toUserMessage(error, m.video_editor_beat_failed()));
		} finally {
			mediaTasks.finish(taskId, revision);
		}
	}
});

export const cutsToBeatsCommand = defineEditorCommand({
	id: 'cuts.toBeats',
	label: m.video_editor_beats_snap_cuts,
	scope: 'timeline',
	description:
		'Two modes: (1) Snap existing timeline cuts to the nearest beat within maxShiftSeconds (default 0.5 s) using beat markers or beats detected from beatItemId/mediaId; pass apply: false to preview. (2) Pass clipCount and durationSeconds (or durationFrames) to compute beat-aligned cut times for N clips over that length without editing the timeline.',
	exclusive: true,
	args: z.strictObject({
		beatItemId: z.string().min(1).optional(),
		mediaId: z.string().min(1).optional(),
		beatFrames: z.array(z.number().int().min(0)).optional(),
		beatSeconds: z.array(z.number().finite().min(0)).optional(),
		strongOnly: z.boolean().optional(),
		trackIds: z.array(z.string().min(1)).optional(),
		itemIds: z.array(z.string().min(1)).optional(),
		maxShiftSeconds: z.number().finite().positive().max(5).optional(),
		maxShiftFrames: z.number().int().min(1).max(300).optional(),
		apply: z.boolean().optional(),
		clipCount: z.number().int().min(1).max(200).optional(),
		startSeconds: z.number().finite().min(0).optional(),
		startFrame: z.number().int().min(0).optional(),
		durationSeconds: z.number().finite().positive().optional(),
		durationFrames: z.number().int().min(1).optional(),
		bpm: z.number().finite().min(40).max(240).optional()
	}),
	run: async (_ctx, args) => {
		const fps = timelineStore.fps;
		let beatFrames: number[] = [];
		let strongBeatFrames: number[] = [];
		let beatTimesSeconds: number[] = [];
		let strongBeatTimesSeconds: number[] = [];
		let resolvedBpm = args.bpm ?? 0;
		const measured: string[] = [];
		const unmeasured: string[] = [];

		if (args.beatFrames && args.beatFrames.length > 0) {
			beatFrames = args.beatFrames;
			beatTimesSeconds = args.beatFrames.map((f) => round(f / fps, 3));
			measured.push('explicit_beat_frames');
		} else if (args.beatSeconds && args.beatSeconds.length > 0) {
			beatTimesSeconds = args.beatSeconds;
			beatFrames = args.beatSeconds.map((s) => Math.round(s * fps));
			measured.push('explicit_beat_seconds');
		} else if (args.beatItemId || args.mediaId) {
			const target = resolveTarget({ itemId: args.beatItemId, mediaId: args.mediaId });
			if (!target.media) {
				return commandFailure('missing', target.error ?? 'Beat source not found');
			}
			const controller = new AbortController();
			const taskId = mediaTaskId('beat-detection', target.item?.id ?? target.media.id);
			const revision = mediaTasks.start({
				id: taskId,
				kind: 'beat-detection',
				mediaId: target.media.id,
				label: target.item?.label ?? target.media.fileName,
				progress: null,
				onCancel: () => controller.abort()
			});
			try {
				const analysis = await analyzeMediaBeatsCached(target.media, controller.signal);
				const mapped = mapBeatAnalysisOutput(analysis, fps, target.item);
				beatFrames = mapped.beat_frames;
				strongBeatFrames = mapped.strong_beat_frames;
				beatTimesSeconds = mapped.beat_times_seconds;
				strongBeatTimesSeconds = mapped.strong_beat_times_seconds;
				resolvedBpm = mapped.bpm;
				measured.push('detected_beats');
			} catch (error) {
				if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
				return commandFailure('failed', toUserMessage(error, m.video_editor_beat_failed()));
			} finally {
				mediaTasks.finish(taskId, revision);
			}
		} else {
			const beatMarkers = timelineStore.markers
				.filter((marker) => marker.kind === 'beat' || marker.kind === 'downbeat')
				.sort((a, b) => a.frame - b.frame);
			beatFrames = beatMarkers.map((marker) => marker.frame);
			strongBeatFrames = beatMarkers
				.filter((marker) => marker.kind === 'downbeat')
				.map((marker) => marker.frame);
			beatTimesSeconds = beatFrames.map((f) => round(f / fps, 3));
			strongBeatTimesSeconds = strongBeatFrames.map((f) => round(f / fps, 3));
			if (beatFrames.length > 0) measured.push('timeline_beat_markers');
			else if (resolvedBpm > 0) measured.push('synthetic_bpm_grid');
			else unmeasured.push('beats (pass beatItemId, mediaId, bpm, or run music.detectBeats first)');
		}

		const { planClipCutsOnBeats, snapExistingCutsToBeatsAtomic } =
			await import('../audio/beat-detection/cuts-to-beats');

		// Mode 2: plan cut times for N clips over a requested length.
		if (args.clipCount !== undefined) {
			const startSeconds =
				args.startSeconds ?? (args.startFrame !== undefined ? args.startFrame / fps : 0);
			const durationSeconds =
				args.durationSeconds ??
				(args.durationFrames !== undefined ? args.durationFrames / fps : undefined);
			if (durationSeconds === undefined || durationSeconds <= 0) {
				return commandFailure(
					'invalid',
					'durationSeconds or durationFrames is required with clipCount'
				);
			}
			const planned = planClipCutsOnBeats({
				clipCount: args.clipCount,
				startSeconds,
				durationSeconds,
				fps,
				beatTimesSeconds,
				strongBeatTimesSeconds,
				bpm: resolvedBpm || undefined,
				strongOnly: args.strongOnly
			});
			return {
				ok: true as const,
				changed: false,
				mode: 'plan_clips' as const,
				bpm: resolvedBpm || null,
				...planned,
				measured,
				unmeasured
			};
		}

		// Mode 1: snap existing timeline cuts to the nearest beat within limit.
		if (beatFrames.length === 0) {
			return commandFailure(
				'missing_beats',
				'No beat markers or beat source available. Pass beatItemId, mediaId, or run music.detectBeats first.'
			);
		}
		const maxShiftFrames =
			args.maxShiftFrames ?? Math.max(1, Math.round((args.maxShiftSeconds ?? 0.5) * fps));
		const snapped = snapExistingCutsToBeatsAtomic({
			beatFrames,
			strongBeatFrames,
			trackIds: args.trackIds,
			itemIds: args.itemIds,
			excludedItemIds: args.beatItemId ? [args.beatItemId] : [],
			maxShiftFrames,
			strongOnly: args.strongOnly,
			apply: args.apply
		});
		return {
			ok: true as const,
			mode: 'snap_existing' as const,
			fps,
			bpm: resolvedBpm || null,
			max_shift_frames: maxShiftFrames,
			max_shift_seconds: round(maxShiftFrames / fps, 3),
			...snapped,
			measured,
			unmeasured
		};
	}
});

export const beatCommands = [detectBeatsCommand, cutsToBeatsCommand];
