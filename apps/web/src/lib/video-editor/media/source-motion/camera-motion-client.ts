/**
 * Source-level camera motion measurement client.
 *
 * Measures camera motion once per source media stream, caches it in memory and
 * OPFS (`opfs-cache.ts`), schedules work through `gpuMediaJobScheduler`, and
 * reports cancellable progress in `mediaTasks`.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CameraMotionTrack } from '../../motion/types';
import { runAnalysisWorker } from '../analysis-worker-client';
import { mediaTaskId, mediaTasks } from '../media-tasks.svelte';
import { readOpfsBlob, writeOpfsBlob } from '../opfs-cache';
import { gpuMediaJobScheduler } from '../processing/gpu-media-job-scheduler';
import { resolveMediaBlob } from '../resolve-media-blob';
import type { CameraMotionRequest } from './camera-motion.worker';

const OPFS_KIND = 'camera-motion-v1';
const memoryCache = new Map<string, CameraMotionTrack>();
const inFlight = new Map<string, Promise<CameraMotionTrack>>();

export function cameraMotionCacheKey(
	media: Pick<MediaMetadata, 'id' | 'fileSize' | 'duration'>,
	videoStreamIndex?: number
): string {
	const stream = videoStreamIndex === undefined ? 'v0' : `v${videoStreamIndex}`;
	return `${media.id}_${media.fileSize}_${Math.round(media.duration * 100)}_${stream}`;
}

export function cachedCameraMotion(
	media: Pick<MediaMetadata, 'id' | 'fileSize' | 'duration'>,
	videoStreamIndex?: number
): CameraMotionTrack | undefined {
	return memoryCache.get(cameraMotionCacheKey(media, videoStreamIndex));
}

async function readCachedFromOpfs(key: string): Promise<CameraMotionTrack | null> {
	const blob = await readOpfsBlob(OPFS_KIND, key, 'track.json');
	if (!blob) return null;
	try {
		// SAFETY: runtime check below verifies version and samples array before returning.
		const parsed = JSON.parse(await blob.text()) as CameraMotionTrack;
		if (parsed?.version === 1 && Array.isArray(parsed.samples)) return parsed;
	} catch {
		// Corrupted cache entry is ignored and re-measured cleanly.
	}
	return null;
}

async function writeCacheToOpfs(key: string, track: CameraMotionTrack): Promise<void> {
	try {
		await writeOpfsBlob(
			OPFS_KIND,
			key,
			'track.json',
			new Blob([JSON.stringify(track)], { type: 'application/json' })
		);
	} catch {
		// Cache persistence failure is non-fatal; memory cache still holds the track.
	}
}

/**
 * Measure camera motion for `media` once per source stream.
 * Reuses memory and OPFS caches; concurrent callers share one job.
 */
export async function measureSourceCameraMotion(
	media: MediaMetadata,
	options: {
		videoStreamIndex?: number;
		signal?: AbortSignal;
		onProgress?: (progress: number) => void;
	} = {}
): Promise<CameraMotionTrack> {
	const key = cameraMotionCacheKey(media, options.videoStreamIndex);
	const cached = memoryCache.get(key);
	if (cached) {
		options.onProgress?.(1);
		return cached;
	}

	const fromOpfs = await readCachedFromOpfs(key);
	if (fromOpfs) {
		memoryCache.set(key, fromOpfs);
		options.onProgress?.(1);
		return fromOpfs;
	}

	const existing = inFlight.get(key);
	if (existing) return existing;

	const controller = new AbortController();
	const onExternalAbort = () => controller.abort();
	options.signal?.addEventListener('abort', onExternalAbort, { once: true });

	const taskId = mediaTaskId('stabilize', key);
	const revision = mediaTasks.start({
		id: taskId,
		kind: 'stabilize',
		mediaId: media.id,
		label: media.fileName,
		status: 'queued',
		progress: null,
		onCancel: () => controller.abort()
	});

	const run = (async () => {
		const release = await gpuMediaJobScheduler.acquire(controller.signal);
		try {
			mediaTasks.update(taskId, { status: 'running', progress: 0 }, revision);
			const blob = await resolveMediaBlob(media);
			const request: CameraMotionRequest = {
				blob,
				videoStreamIndex: options.videoStreamIndex
			};
			const track = await runAnalysisWorker<CameraMotionRequest, CameraMotionTrack>(
				() => new Worker(new URL('./camera-motion.worker.ts', import.meta.url), { type: 'module' }),
				request,
				'Camera motion analysis',
				{
					signal: controller.signal,
					onProgress: (progress) => {
						mediaTasks.update(taskId, { progress }, revision);
						options.onProgress?.(progress);
					}
				}
			);
			memoryCache.set(key, track);
			void writeCacheToOpfs(key, track);
			options.onProgress?.(1);
			return track;
		} finally {
			release();
			mediaTasks.finish(taskId, revision);
			options.signal?.removeEventListener('abort', onExternalAbort);
			inFlight.delete(key);
		}
	})();

	inFlight.set(key, run);
	return run;
}

/** Seed the memory cache (useful in tests or pre-measured clips). */
export function seedCameraMotionCache(
	media: Pick<MediaMetadata, 'id' | 'fileSize' | 'duration'>,
	track: CameraMotionTrack,
	videoStreamIndex?: number
): void {
	memoryCache.set(cameraMotionCacheKey(media, videoStreamIndex), track);
}
