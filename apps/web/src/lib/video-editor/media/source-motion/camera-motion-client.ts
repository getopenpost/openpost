/**
 * Range-aware source camera motion measurement client.
 *
 * Measures ONLY the requested clip ranges (plus padding), caches measured ranges
 * per source in memory and OPFS, measures only missing ranges when a clip grows,
 * merges close clip ranges, and runs parallel workers (2-4) across multiple
 * ranges or keyframe-split chunks of a long range with exact boundary joins.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CameraMotionTrack } from '../../motion/types';
import { decodeCameraMotionTrack, encodeCameraMotionTrack } from '../../motion/compact-track';
import { runAnalysisWorker } from '../analysis-worker-client';
import { mediaTaskId, mediaTasks } from '../media-tasks.svelte';
import { readOpfsBlob, writeOpfsBlob } from '../opfs-cache';
import { gpuMediaJobScheduler } from '../processing/gpu-media-job-scheduler';
import { resolveMediaBlob } from '../resolve-media-blob';
import {
	LONG_RANGE_SPLIT_SECONDS,
	mergeCameraMotionSamples,
	mergeMotionRanges,
	missingMotionRanges,
	splitRangeAtKeyframes,
	type CameraMotionRangeResult,
	type MotionSourceRange
} from './camera-motion-range';
import type { CameraMotionRequest, CameraMotionWorkerPayload } from './camera-motion.worker';

const OPFS_KIND = 'camera-motion-v2';

interface CachedSourceEntry {
	track: CameraMotionTrack;
	ranges: MotionSourceRange[];
}

interface StoredOpfsEntry {
	version: 2;
	ranges: MotionSourceRange[];
	compact: ReturnType<typeof encodeCameraMotionTrack>;
}

const memoryCache = new Map<string, CachedSourceEntry>();
const inFlightByKey = new Map<string, Promise<CameraMotionTrack>>();

export function cameraMotionCacheKey(
	media: Pick<MediaMetadata, 'id' | 'fileSize' | 'duration'>,
	videoStreamIndex?: number
): string {
	const stream = videoStreamIndex === undefined ? 'v0' : `v${videoStreamIndex}`;
	return `${media.id}_${media.fileSize}_${Math.round(media.duration * 100)}_${stream}`;
}

export function cachedCameraMotion(
	media: Pick<MediaMetadata, 'id' | 'fileSize' | 'duration'>,
	videoStreamIndex?: number,
	ranges?: readonly MotionSourceRange[]
): CameraMotionTrack | undefined {
	const entry = memoryCache.get(cameraMotionCacheKey(media, videoStreamIndex));
	if (!entry) return undefined;
	if (!ranges || ranges.length === 0) return entry.track;
	const missing = missingMotionRanges(entry.ranges, ranges, media.duration || Infinity);
	return missing.length === 0 ? entry.track : undefined;
}

function workerLimit(): number {
	const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
	return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

async function readCachedFromOpfs(key: string): Promise<CachedSourceEntry | null> {
	const blob = await readOpfsBlob(OPFS_KIND, key, 'track.json');
	if (!blob) return null;
	try {
		// SAFETY: runtime validation checks version, ranges, and compact data below.
		const parsed = JSON.parse(await blob.text()) as StoredOpfsEntry;
		if (
			parsed?.version === 2 &&
			Array.isArray(parsed.ranges) &&
			parsed.compact?.version === 2 &&
			typeof parsed.compact.data === 'string'
		) {
			return {
				ranges: parsed.ranges,
				track: decodeCameraMotionTrack(parsed.compact)
			};
		}
	} catch {
		// Corrupted cache entry is ignored and re-measured cleanly.
	}
	return null;
}

async function writeCacheToOpfs(key: string, entry: CachedSourceEntry): Promise<void> {
	try {
		const payload: StoredOpfsEntry = {
			version: 2,
			ranges: entry.ranges,
			compact: encodeCameraMotionTrack(entry.track)
		};
		await writeOpfsBlob(
			OPFS_KIND,
			key,
			'track.json',
			new Blob([JSON.stringify(payload)], { type: 'application/json' })
		);
	} catch {
		// Cache persistence failure is non-fatal; memory cache retains the ranges.
	}
}

function isRangeResult(value: CameraMotionWorkerPayload): value is CameraMotionRangeResult {
	return 'track' in value;
}

async function probeKeyframesInWorker(
	blob: Blob,
	targets: number[],
	videoStreamIndex: number | undefined,
	signal: AbortSignal
): Promise<number[]> {
	const res = await runAnalysisWorker<CameraMotionRequest, CameraMotionWorkerPayload>(
		() => new Worker(new URL('./camera-motion.worker.ts', import.meta.url), { type: 'module' }),
		{ blob, videoStreamIndex, probeKeyframesNear: targets },
		'Camera motion keyframe probe',
		{ signal, onProgress: () => {} }
	);
	return 'keyframes' in res ? res.keyframes : [];
}

/** Run async tasks with bounded concurrency, preserving abort semantics. */
async function runBounded<T, R>(
	items: readonly T[],
	concurrency: number,
	run: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (next < items.length) {
			const idx = next++;
			results[idx] = await run(items[idx]!, idx);
		}
	});
	await Promise.all(workers);
	return results;
}

/**
 * Measure camera motion for only the requested `ranges` of `media` (or the whole
 * file when `ranges` is omitted), reusing cached ranges and measuring only missing
 * pieces across parallel workers.
 */
export async function measureSourceCameraMotion(
	media: MediaMetadata,
	options: {
		videoStreamIndex?: number;
		ranges?: readonly MotionSourceRange[];
		signal?: AbortSignal;
		onProgress?: (progress: number) => void;
	} = {}
): Promise<CameraMotionTrack> {
	const key = cameraMotionCacheKey(media, options.videoStreamIndex);
	const duration = media.duration > 0 ? media.duration : Infinity;
	const wanted =
		options.ranges && options.ranges.length > 0
			? mergeMotionRanges(options.ranges, 2.0, duration)
			: [{ start: 0, end: duration }];

	let entry = memoryCache.get(key);
	if (!entry) {
		const fromOpfs = await readCachedFromOpfs(key);
		if (fromOpfs) {
			entry = fromOpfs;
			memoryCache.set(key, entry);
		}
	}

	const initialMissing = missingMotionRanges(entry?.ranges ?? [], wanted, duration);
	if (entry && initialMissing.length === 0) {
		options.onProgress?.(1);
		return entry.track;
	}

	// Serialize concurrent measurements on the same source so cache merges cleanly.
	const prior = inFlightByKey.get(key);
	if (prior) {
		await prior.catch(() => undefined);
		const afterPrior = memoryCache.get(key);
		if (afterPrior && missingMotionRanges(afterPrior.ranges, wanted, duration).length === 0) {
			options.onProgress?.(1);
			return afterPrior.track;
		}
		entry = afterPrior;
	}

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

	const run = (async (): Promise<CameraMotionTrack> => {
		const release = await gpuMediaJobScheduler.acquire(controller.signal);
		try {
			mediaTasks.update(taskId, { status: 'running', progress: 0 }, revision);
			const blob = await resolveMediaBlob(media);
			const maxWorkers = workerLimit();
			const missing = missingMotionRanges(entry?.ranges ?? [], wanted, duration);

			// Split any long range at keyframes so 2-4 workers measure it in parallel.
			const jobs: MotionSourceRange[] = [];
			for (const range of missing) {
				const span = range.end - range.start;
				if (maxWorkers >= 2 && Number.isFinite(span) && span > LONG_RANGE_SPLIT_SECONDS) {
					const desired = Math.min(maxWorkers, Math.ceil(span / LONG_RANGE_SPLIT_SECONDS));
					const targets = Array.from(
						{ length: desired - 1 },
						(_, k) => range.start + (span * (k + 1)) / desired
					);
					const keyframes = await probeKeyframesInWorker(
						blob,
						targets,
						options.videoStreamIndex,
						controller.signal
					);
					jobs.push(...splitRangeAtKeyframes(range, keyframes, maxWorkers));
				} else {
					jobs.push(range);
				}
			}

			const jobProgress = new Float64Array(jobs.length);
			const reportCombinedProgress = () => {
				const sum = jobProgress.reduce((a, b) => a + b, 0);
				const overall = jobs.length > 0 ? sum / jobs.length : 1;
				mediaTasks.update(taskId, { progress: overall }, revision);
				options.onProgress?.(overall);
			};

			const chunkResults = await runBounded(jobs, maxWorkers, async (range, idx) => {
				const payload = await runAnalysisWorker<CameraMotionRequest, CameraMotionWorkerPayload>(
					() =>
						new Worker(new URL('./camera-motion.worker.ts', import.meta.url), {
							type: 'module'
						}),
					{
						blob,
						videoStreamIndex: options.videoStreamIndex,
						startSeconds: range.start,
						endSeconds: Number.isFinite(range.end) ? range.end : undefined
					},
					'Camera motion analysis',
					{
						signal: controller.signal,
						onProgress: (p) => {
							jobProgress[idx] = p;
							reportCombinedProgress();
						}
					}
				);
				if (!isRangeResult(payload)) throw new Error('Unexpected camera motion worker payload');
				jobProgress[idx] = 1;
				reportCombinedProgress();
				return payload;
			});

			let mergedSamples = entry?.track.samples ?? [];
			let mergedRanges = entry?.ranges ?? [];
			let meta = entry?.track;

			for (const chunk of chunkResults) {
				meta = chunk.track;
				mergedSamples = mergeCameraMotionSamples(mergedSamples, chunk.track.samples);
				mergedRanges = mergeMotionRanges(
					[...mergedRanges, chunk.measuredRange],
					0.15,
					chunk.track.duration || duration
				);
			}

			const nextTrack: CameraMotionTrack = meta
				? {
						version: 1,
						width: meta.width,
						height: meta.height,
						fps: meta.fps,
						duration: meta.duration,
						samples: mergedSamples
					}
				: {
						version: 1,
						width: media.width || 1920,
						height: media.height || 1080,
						fps: media.fps || 30,
						duration: media.duration || 0,
						samples: []
					};

			const nextEntry: CachedSourceEntry = { track: nextTrack, ranges: mergedRanges };
			memoryCache.set(key, nextEntry);
			void writeCacheToOpfs(key, nextEntry);
			options.onProgress?.(1);
			return nextTrack;
		} finally {
			release();
			mediaTasks.finish(taskId, revision);
			options.signal?.removeEventListener('abort', onExternalAbort);
		}
	})();

	inFlightByKey.set(key, run);
	const clearInFlight = () => {
		if (inFlightByKey.get(key) === run) inFlightByKey.delete(key);
	};
	run.then(clearInFlight, clearInFlight);
	return run;
}

/** Seed the memory cache (useful in tests or pre-measured clips). */
export function seedCameraMotionCache(
	media: Pick<MediaMetadata, 'id' | 'fileSize' | 'duration'>,
	track: CameraMotionTrack,
	videoStreamIndex?: number,
	ranges?: MotionSourceRange[]
): void {
	const covered =
		ranges ??
		(track.samples.length > 0
			? [{ start: 0, end: Math.max(track.duration, track.samples.at(-1)!.time) }]
			: []);
	memoryCache.set(cameraMotionCacheKey(media, videoStreamIndex), {
		track,
		ranges: covered
	});
}
