/**
 * Client for 2D object tracking across a video source range.
 * Scheduled via `gpuMediaJobScheduler` with cancellable progress in `mediaTasks`.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { runAnalysisWorker } from '../analysis-worker-client';
import { mediaTaskId, mediaTasks } from '../media-tasks.svelte';
import { gpuMediaJobScheduler } from '../processing/gpu-media-job-scheduler';
import { resolveMediaBlob } from '../resolve-media-blob';
import type {
	ObjectTrackJobItem,
	ObjectTrackRequest,
	ObjectTrackWorkerResult
} from './object-tracker.worker';

export async function trackObjectsInSource(
	media: MediaMetadata,
	params: {
		videoStreamIndex?: number;
		startSeconds: number;
		endSeconds: number;
		targets: ObjectTrackJobItem[];
		sampleFps?: number;
		signal?: AbortSignal;
		onProgress?: (progress: number) => void;
	}
): Promise<ObjectTrackWorkerResult> {
	const controller = new AbortController();
	const onExternalAbort = () => controller.abort();
	params.signal?.addEventListener('abort', onExternalAbort, { once: true });

	const taskId = mediaTaskId(
		'object-track',
		`${media.id}:${params.targets.map((t) => t.id).join(',')}`
	);
	const revision = mediaTasks.start({
		id: taskId,
		kind: 'object-track',
		mediaId: media.id,
		label: media.fileName,
		status: 'queued',
		progress: null,
		onCancel: () => controller.abort()
	});

	const release = await gpuMediaJobScheduler.acquire(controller.signal);
	try {
		mediaTasks.update(taskId, { status: 'running', progress: 0 }, revision);
		const blob = await resolveMediaBlob(media);
		const request: ObjectTrackRequest = {
			blob,
			videoStreamIndex: params.videoStreamIndex,
			startSeconds: params.startSeconds,
			endSeconds: params.endSeconds,
			targets: params.targets,
			sampleFps: params.sampleFps
		};
		const result = await runAnalysisWorker<ObjectTrackRequest, ObjectTrackWorkerResult>(
			() => new Worker(new URL('./object-tracker.worker.ts', import.meta.url), { type: 'module' }),
			request,
			'Object tracking',
			{
				signal: controller.signal,
				onProgress: (progress) => {
					mediaTasks.update(taskId, { progress }, revision);
					params.onProgress?.(progress);
				}
			}
		);
		params.onProgress?.(1);
		return result;
	} finally {
		release();
		mediaTasks.finish(taskId, revision);
		params.signal?.removeEventListener('abort', onExternalAbort);
	}
}
