/**
 * Async video + audio analysis helpers for screen recordings (used by
 * `focus.zoomOnClicks` and `demo.trimDeadTime`), with cancellable status-chip progress.
 */

import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { runAnalysisWorker } from '../media/analysis-worker-client.ts';
import { mediaTaskId, mediaTasks } from '../media/media-tasks.svelte.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { resolveMediaBlob } from '../media/resolve-media-blob.ts';
import type {
	MicrophoneLevelsRequest,
	MicrophoneLevelsResult
} from '../multicam/microphone-levels.worker.ts';
import { LEVEL_STEP_SECONDS } from '../multicam/auto-switch.ts';
import type { TimelineItem, TimelineTrack } from '../project/types.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames.ts';
import { analyzeScreenRecording } from './activity-analysis-client.ts';
import type { ScreenAnalysisResult } from './screen-activity.ts';

let analysisTaskNumber = 0;

/**
 * True only when the person explicitly named the track as a music role
 * (for example "Music", "Music 1", "Background music", or "Slideshow music").
 */
export function isMusicRoleTrack(track: TimelineTrack | undefined): boolean {
	if (!track) return false;
	return /^\s*(?:bg\s+|background\s+|slideshow\s+)?music(?:\s+\d+)?\s*$/i.test(track.name);
}

/**
 * Collects every audible clip overlapping `[item.from, item.from + item.durationInFrames]`
 * across all unmuted tracks (excluding tracks whose own role is clearly music).
 */
export function collectAudibleClipsForRange(
	item: TimelineItem,
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[]
): TimelineItem[] {
	const rangeStart = item.from;
	const rangeEnd = item.from + item.durationInFrames;
	const trackById = new Map(tracks.map((track) => [track.id, track]));
	const audible: TimelineItem[] = [];

	for (const candidate of items) {
		if (candidate.disabled || candidate.muted) continue;
		const isSelf = candidate.id === item.id;
		const overlaps =
			candidate.from < rangeEnd && candidate.from + candidate.durationInFrames > rangeStart;
		if (!isSelf && !overlaps) continue;
		const track = trackById.get(candidate.trackId);
		if (track?.muted) continue;
		if (!isSelf && isMusicRoleTrack(track)) continue;
		if (candidate.type === 'audio') {
			audible.push(candidate);
		} else if (candidate.type === 'video' && !candidate.audioDetached) {
			audible.push(candidate);
		}
	}
	return audible;
}

export class AudioReadFailureError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'AudioReadFailureError';
	}
}

export async function runCancellableScreenTask<T>(
	label: string,
	mediaId: string | undefined,
	work: (options: { signal: AbortSignal; onProgress: (value: number) => void }) => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; cancelled: boolean; message: string }> {
	const controller = new AbortController();
	const taskId = mediaTaskId('scene-analysis', `screen-${++analysisTaskNumber}`);
	const revision = mediaTasks.start({
		id: taskId,
		kind: 'scene-analysis',
		mediaId,
		label,
		onCancel: () => controller.abort()
	});
	try {
		const value = await work({
			signal: controller.signal,
			onProgress: (progress) => mediaTasks.update(taskId, { progress }, revision)
		});
		return { ok: true, value };
	} catch (error) {
		return {
			ok: false,
			cancelled: isAbortError(error),
			message: isAbortError(error)
				? m.video_editor_multicam_cancelled()
				: error instanceof AudioReadFailureError
					? error.message
					: toUserMessage(error, m.demo_failed())
		};
	} finally {
		mediaTasks.finish(taskId, revision);
	}
}

export async function analyzeVideoClipScreen(
	item: TimelineItem,
	options: { signal: AbortSignal; onProgress: (value: number) => void; fps?: number }
): Promise<ScreenAnalysisResult> {
	const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	const span = getItemSourceSpanSeconds(item, timelineStore.fps);
	if (!media || !span) throw new Error('Missing video media');
	const blob = await resolveMediaBlob(media, { signal: options.signal });
	return analyzeScreenRecording(
		{
			blob,
			start: span.start,
			end: span.end,
			stream: item.videoStreamIndex,
			fps: options.fps
		},
		options.signal,
		options.onProgress
	);
}

export type AudioLevelReader = (
	mediaId: string,
	request: { startSeconds: number; endSeconds: number; allowMissingAudio: boolean },
	options: { signal: AbortSignal; onProgress: (value: number) => void }
) => Promise<MicrophoneLevelsResult>;

async function defaultAudioLevelReader(
	mediaId: string,
	request: { startSeconds: number; endSeconds: number; allowMissingAudio: boolean },
	options: { signal: AbortSignal; onProgress: (value: number) => void }
): Promise<MicrophoneLevelsResult> {
	const media = mediaPool.get(mediaId);
	if (!media) throw new Error('Missing media');
	const blob = await resolveMediaBlob(media, { signal: options.signal });
	return runAnalysisWorker<MicrophoneLevelsRequest, MicrophoneLevelsResult>(
		() =>
			new Worker(new URL('../multicam/microphone-levels.worker.ts', import.meta.url), {
				type: 'module'
			}),
		{
			blob,
			startSeconds: request.startSeconds,
			endSeconds: request.endSeconds,
			channel: 'all',
			allowMissingAudio: request.allowMissingAudio
		},
		'Audio loudness',
		options
	);
}

/**
 * Measures maximum audio loudness per 0.1 s step across every audible clip
 * overlapping `item` (its own audio unless detached, linked mic tracks, and
 * voice-overs on other tracks; excluding tracks explicitly named as music).
 *
 * Only clips that genuinely have no sound are skipped. A failed sound read
 * throws AudioReadFailureError so speeding up quiet parts never speeds up speech.
 */
export async function measureClipCombinedAudioLevels(
	item: TimelineItem,
	options: {
		signal: AbortSignal;
		onProgress: (value: number) => void;
		readLevels?: AudioLevelReader;
	}
): Promise<Array<number | null> | undefined> {
	const fps = timelineStore.fps;
	const span = getItemSourceSpanSeconds(item, fps);
	if (!span) return undefined;

	const audibleItems = collectAudibleClipsForRange(item, timelineStore.items, timelineStore.tracks);
	if (audibleItems.length === 0) return undefined;

	const readLevels = options.readLevels ?? defaultAudioLevelReader;
	const rangeStart = item.from;
	const rangeEnd = item.from + item.durationInFrames;
	const totalSteps = Math.max(1, Math.ceil((span.end - span.start) / LEVEL_STEP_SECONDS));
	const combined: Array<number | null> = Array.from({ length: totalSteps }, () => null);
	let measuredAny = false;

	for (const [index, audioItem] of audibleItems.entries()) {
		const media = audioItem.mediaId ? mediaPool.get(audioItem.mediaId) : undefined;
		if (!media) {
			throw new AudioReadFailureError(m.demo_trim_dead_time_audio_failed());
		}
		// Only a clip that truly has no sound may be skipped.
		if (media.hasAudio === false) continue;

		const audioSpan = getItemSourceSpanSeconds(audioItem, fps);
		if (!audioSpan) continue;
		const overlapFrom = Math.max(rangeStart, audioItem.from);
		const overlapTo = Math.min(rangeEnd, audioItem.from + audioItem.durationInFrames);
		if (overlapTo <= overlapFrom) continue;

		const rate = audioItem.speed ?? 1;
		const startSeconds = Math.max(
			audioSpan.start,
			audioSpan.start + ((overlapFrom - audioItem.from) / fps) * rate
		);
		const endSeconds = Math.min(
			audioSpan.end,
			audioSpan.start + ((overlapTo - audioItem.from) / fps) * rate
		);
		if (endSeconds <= startSeconds) continue;

		let channelArrays: MicrophoneLevelsResult;
		try {
			channelArrays = await readLevels(
				media.id,
				{
					startSeconds,
					endSeconds,
					allowMissingAudio: media.hasAudio === undefined
				},
				{
					signal: options.signal,
					onProgress: (p) => options.onProgress((index + p) / audibleItems.length)
				}
			);
		} catch (error) {
			if (isAbortError(error)) throw error;
			throw new AudioReadFailureError(m.demo_trim_dead_time_audio_failed(), { cause: error });
		}

		if (channelArrays.length === 0) {
			if (media.hasAudio === true) {
				throw new AudioReadFailureError(m.demo_trim_dead_time_audio_failed());
			}
			continue;
		}

		const offsetSteps = Math.round((overlapFrom - rangeStart) / fps / LEVEL_STEP_SECONDS);
		for (const channelLevels of channelArrays) {
			for (let i = 0; i < channelLevels.length; i++) {
				const targetIdx = i + offsetSteps;
				if (targetIdx < 0 || targetIdx >= totalSteps) continue;
				const level = channelLevels[i]!;
				const prev = combined[targetIdx];
				combined[targetIdx] = prev === null ? level : Math.max(prev, level);
				measuredAny = true;
			}
		}
	}

	return measuredAny ? combined : undefined;
}
