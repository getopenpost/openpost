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
import type { TimelineItem } from '../project/types.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames.ts';
import { analyzeScreenRecording } from './activity-analysis-client.ts';
import type { ScreenAnalysisResult } from './screen-activity.ts';

let analysisTaskNumber = 0;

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

/**
 * Measures maximum audio loudness per 0.1 s step across the clip's own audio (unless
 * detached) and any linked audio clip (such as a separate Recorder microphone track).
 */
export async function measureClipCombinedAudioLevels(
	item: TimelineItem,
	options: { signal: AbortSignal; onProgress: (value: number) => void }
): Promise<Array<number | null> | undefined> {
	const fps = timelineStore.fps;
	const span = getItemSourceSpanSeconds(item, fps);
	if (!span) return undefined;

	const audibleItems: TimelineItem[] = [];
	const itemMedia = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	if (!item.audioDetached && itemMedia && itemMedia.hasAudio !== false) {
		audibleItems.push(item);
	}
	if (item.linkedGroupId) {
		for (const candidate of timelineStore.items) {
			if (
				candidate.id === item.id ||
				candidate.type !== 'audio' ||
				candidate.linkedGroupId !== item.linkedGroupId
			) {
				continue;
			}
			const media = candidate.mediaId ? mediaPool.get(candidate.mediaId) : undefined;
			if (media && media.hasAudio !== false) audibleItems.push(candidate);
		}
	}
	if (audibleItems.length === 0) return undefined;

	const totalSteps = Math.max(1, Math.ceil((span.end - span.start) / LEVEL_STEP_SECONDS));
	const combined: Array<number | null> = Array.from({ length: totalSteps }, () => null);
	let measuredAny = false;

	for (const [index, audioItem] of audibleItems.entries()) {
		const media = audioItem.mediaId ? mediaPool.get(audioItem.mediaId) : undefined;
		const audioSpan = getItemSourceSpanSeconds(audioItem, fps);
		if (!media || !audioSpan) continue;
		try {
			const blob = await resolveMediaBlob(media, { signal: options.signal });
			const measured = await runAnalysisWorker<MicrophoneLevelsRequest, MicrophoneLevelsResult>(
				() =>
					new Worker(new URL('../multicam/microphone-levels.worker.ts', import.meta.url), {
						type: 'module'
					}),
				{ blob, startSeconds: audioSpan.start, endSeconds: audioSpan.end, channel: 'all' },
				'Audio loudness',
				{
					signal: options.signal,
					onProgress: (p) => options.onProgress((index + p) / audibleItems.length)
				}
			);
			const channelArrays = measured;
			const offsetSteps = Math.round((audioItem.from - item.from) / fps / LEVEL_STEP_SECONDS);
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
		} catch (error) {
			if (isAbortError(error)) throw error;
			// A video file whose probed audio stream is absent or unreadable falls back cleanly to visual stillness.
		}
	}

	return measuredAny ? combined : undefined;
}
