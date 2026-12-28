/**
 * Proxy media client. Generates and caches low-res proxy blobs per mediaId
 * so scrubbing large footage stays smooth. Mirrors the waveform-client
 * architecture: in-memory cache, inflight dedup, lazy import of
 * resolveMediaBlob, one worker per generation run.
 *
 * Memory tier ported from FreeCut (MIT): a size-bounded
 * least-recently-accessed cache replaces the unbounded Map. Finished proxies
 * also persist in the browser's OPFS media cache, keyed by media id and
 * source fingerprint, so reopening a project reuses them instead of
 * re-encoding (FreeCut persists proxies the same way).
 */

import { startProfileSpan } from '#lib/performance/profiling.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	PROXY_MAX_HEIGHT,
	type ProxyPauseMessage,
	type ProxyRequest,
	type ProxyWorkerResponse
} from './proxy-protocol';
import { SizedAccessedMemoryCache } from '@openpost/editor-shared/media';
import { mediaTaskId, mediaTasks } from './media-tasks.svelte';
import { readOpfsBlob, removeOpfsEntry, writeOpfsBlob } from './opfs-cache';

const PROXY_CACHE_KIND = 'proxies';
const PROXY_FORMAT_VERSION = 1;

interface ProxyCacheEntry {
	blob: Blob | null;
	sizeBytes: number;
	lastAccessed: number;
}

const cache = new SizedAccessedMemoryCache<ProxyCacheEntry>(128 * 1024 * 1024);
interface ProxyJob {
	controller: AbortController;
	promise: Promise<Blob>;
	waiters: Map<symbol, ((progress: number) => void) | undefined>;
}

const inflight = new Map<string, ProxyJob>();
const restoring = new Map<string, Promise<Blob | null>>();
const removing = new Map<string, Promise<void>>();
/** Goes up each time a source is replaced, so work on the old one is not kept. */
const generations = new Map<string, number>();

/** The persisted proxy name changes with the source and encoder settings. */
function persistedProxyName(media: MediaMetadata): string {
	const source =
		media.contentHash ??
		`${media.fileSize}-${media.fileLastModified ?? 0}-${Math.round(media.duration * 1000)}`;
	return `v${PROXY_FORMAT_VERSION}-${PROXY_MAX_HEIGHT}p-${source}.mp4`;
}

function rememberProxy(mediaId: string, blob: Blob): void {
	cache.add(mediaId, { blob, sizeBytes: blob.size, lastAccessed: Date.now() });
}

/** Load a proxy encoded in an earlier session into the memory tier. */
function restorePersistedProxy(media: MediaMetadata): Promise<Blob | null> {
	const cached = cache.get(media.id)?.blob;
	if (cached) return Promise.resolve(cached);
	const running = restoring.get(media.id);
	if (running) return running;
	const generation = generations.get(media.id);
	const pending = (removing.get(media.id) ?? Promise.resolve())
		.then(() => readOpfsBlob(PROXY_CACHE_KIND, media.id, persistedProxyName(media)))
		.then(async (file) => {
			if (!file || file.size === 0) return null;
			// Copy into memory once. Handing the preview a blob that still points
			// at the OPFS file stalled the main thread for about a second on the
			// next timeline edit in Chromium.
			const bytes = new Uint8Array(await file.arrayBuffer());
			const isWebm =
				bytes.length >= 4 &&
				bytes[0] === 0x1a &&
				bytes[1] === 0x45 &&
				bytes[2] === 0xdf &&
				bytes[3] === 0xa3;
			if (generations.get(media.id) !== generation) return null;
			const blob = new Blob([bytes], { type: isWebm ? 'video/webm' : 'video/mp4' });
			rememberProxy(media.id, blob);
			return blob;
		})
		.catch(() => null)
		.finally(() => {
			if (restoring.get(media.id) === pending) restoring.delete(media.id);
		});
	restoring.set(media.id, pending);
	return pending;
}

function persistProxy(media: MediaMetadata, blob: Blob): void {
	void removeOpfsEntry(PROXY_CACHE_KIND, media.id)
		.then(() => writeOpfsBlob(PROXY_CACHE_KIND, media.id, persistedProxyName(media), blob))
		.catch(() => undefined);
}
const automaticInflight = new Map<string, ProxyJob>();
let automaticQueue: Promise<void> = Promise.resolve();

/**
 * Keep ordinary HD clips on their source. Auto proxies target footage that is
 * costly to decode or seek, while the Full setting remains an explicit escape
 * hatch for machines that handle the source well.
 */
export function isAutomaticProxyCandidate(media: MediaMetadata): boolean {
	if (!media.mimeType.startsWith('video/')) return false;
	return (
		media.width > 1920 ||
		media.height > 1080 ||
		media.fps > 30 ||
		media.bitrate >= 12_000_000 ||
		media.fileSize >= 512 * 1024 * 1024 ||
		media.videoCodecSupported === false
	);
}

/** Compatibility proxies stay mandatory even when the user requests Full preview quality. */
export function shouldUseAutomaticProxy(
	media: MediaMetadata,
	previewQuality: 'auto' | 'full'
): boolean {
	if (media.videoCodecSupported === false) return true;
	return previewQuality === 'auto' && isAutomaticProxyCandidate(media);
}

/** The cached proxy blob for a media id, if one has been generated. */
export function cachedProxy(mediaId: string): Blob | null {
	return cache.get(mediaId)?.blob ?? null;
}

async function getProxy(
	media: MediaMetadata,
	onProgress?: (progress: number) => void,
	signal?: AbortSignal
): Promise<Blob> {
	if (signal?.aborted) throw new DOMException('Proxy generation aborted', 'AbortError');
	const existing = cache.get(media.id);
	if (existing?.blob) return existing.blob;
	if (!inflight.has(media.id)) {
		const restored = await restorePersistedProxy(media);
		if (restored) return restored;
		if (signal?.aborted) throw new DOMException('Proxy generation aborted', 'AbortError');
	}
	let job = inflight.get(media.id);
	if (!job || job.controller.signal.aborted) {
		const controller = new AbortController();
		const waiters: ProxyJob['waiters'] = new Map();
		const promise = encodeProxy(
			media,
			(progress) => {
				for (const report of waiters.values()) report?.(progress);
			},
			controller.signal
		).finally(() => {
			if (inflight.get(media.id)?.controller === controller) inflight.delete(media.id);
		});
		job = { controller, promise, waiters };
		inflight.set(media.id, job);
	}
	return waitForProxy(job, onProgress, signal);
}

/** Serialize background proxy work so heavy clips do not compete for decoders. */
export function getAutomaticProxy(
	media: MediaMetadata,
	onProgress?: (progress: number) => void,
	signal?: AbortSignal
): Promise<Blob> {
	if (signal?.aborted) {
		return Promise.reject(new DOMException('Proxy generation aborted', 'AbortError'));
	}
	const existing = cache.get(media.id);
	if (existing?.blob) return Promise.resolve(existing.blob);
	const pending = automaticInflight.get(media.id);
	const job =
		pending && !pending.controller.signal.aborted ? pending : startAutomaticProxyJob(media);
	return waitForProxy(job, onProgress, signal);
}

function startAutomaticProxyJob(media: MediaMetadata): ProxyJob {
	const taskId = mediaTaskId('proxy', media.id);
	const taskController = new AbortController();
	const waiters = new Map<symbol, ((progress: number) => void) | undefined>();
	const taskRevision = mediaTasks.start({
		id: taskId,
		kind: 'proxy',
		mediaId: media.id,
		label: media.fileName,
		stage: 'queued',
		status: 'queued',
		progress: 0,
		onCancel: () => taskController.abort()
	});
	const onAbort = () => mediaTasks.finish(taskId, taskRevision);
	taskController.signal.addEventListener('abort', onAbort, { once: true });
	const previousJobs = automaticQueue;
	// A proxy from an earlier session skips the encode queue.
	const request = restorePersistedProxy(media)
		.then((restored) => restored ?? previousJobs.catch(() => undefined).then(() => null))
		.then((restored) => {
			if (restored) return restored;
			if (taskController.signal.aborted) {
				throw new DOMException('Proxy generation aborted', 'AbortError');
			}
			mediaTasks.update(taskId, { stage: 'encoding', status: 'running' }, taskRevision);
			return getProxy(
				media,
				(progress) => {
					mediaTasks.update(taskId, { progress }, taskRevision);
					for (const onProgress of waiters.values()) onProgress?.(progress);
				},
				taskController.signal
			);
		})
		.finally(() => {
			taskController.signal.removeEventListener('abort', onAbort);
			if (automaticInflight.get(media.id)?.promise === request) {
				automaticInflight.delete(media.id);
			}
			mediaTasks.finish(taskId, taskRevision);
		});
	const job: ProxyJob = { controller: taskController, promise: request, waiters };
	automaticInflight.set(media.id, job);
	automaticQueue = request.then(
		() => undefined,
		() => undefined
	);
	return job;
}

function waitForProxy(
	job: ProxyJob,
	onProgress?: (progress: number) => void,
	signal?: AbortSignal
): Promise<Blob> {
	const waiter = Symbol('proxy-waiter');
	job.waiters.set(waiter, onProgress);
	return new Promise((resolve, reject) => {
		const release = () => {
			job.waiters.delete(waiter);
			signal?.removeEventListener('abort', abort);
			job.controller.signal.removeEventListener('abort', onJobAbort);
		};
		const onJobAbort = () => {
			release();
			reject(new DOMException('Proxy generation aborted', 'AbortError'));
		};
		const abort = () => {
			onJobAbort();
			if (job.waiters.size === 0) job.controller.abort();
		};
		signal?.addEventListener('abort', abort, { once: true });
		job.controller.signal.addEventListener('abort', onJobAbort, { once: true });
		if (signal?.aborted) abort();
		else if (job.controller.signal.aborted) onJobAbort();
		job.promise.then(
			(blob) => {
				release();
				resolve(blob);
			},
			(error) => {
				release();
				reject(error);
			}
		);
	});
}

const runningWorkers = new Set<Worker>();
let pauses = 0;

function tellWorkers(paused: boolean): void {
	for (const worker of runningWorkers) worker.postMessage({ paused } satisfies ProxyPauseMessage);
}

/** Pauses preview copies while an export needs the decoder and graphics. Returns what resumes them. */
export function pauseProxies(): () => void {
	pauses += 1;
	if (pauses === 1) tellWorkers(true);
	let resumed = false;
	return () => {
		if (resumed) return;
		resumed = true;
		pauses -= 1;
		if (pauses === 0) tellWorkers(false);
	};
}

function encodeProxy(
	media: MediaMetadata,
	onProgress: (progress: number) => void,
	signal: AbortSignal
): Promise<Blob> {
	const finishProfile = startProfileSpan('Media', 'Generate proxy');
	return new Promise<Blob>((resolve, reject) => {
		let worker: Worker | undefined;
		let settled = false;
		const finish = (callback: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener('abort', abort);
			if (worker) {
				worker.onmessage = null;
				worker.onerror = null;
				worker.onmessageerror = null;
				worker.terminate();
				runningWorkers.delete(worker);
			}
			finishProfile?.();
			callback();
		};
		const abort = () =>
			finish(() => reject(new DOMException('Proxy generation aborted', 'AbortError')));
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) {
			abort();
			return;
		}
		void (async () => {
			const { resolveMediaBlob } = await import('./resolve-media-blob');
			const file = await resolveMediaBlob(media, { signal });
			// Native file reads may finish after cancellation. Never start their worker.
			signal.throwIfAborted();
			worker = new Worker(new URL('./proxy-worker.ts', import.meta.url), { type: 'module' });
			worker.onmessage = (event: MessageEvent<ProxyWorkerResponse>) => {
				const message = event.data;
				if (message.type === 'complete') {
					finish(() => {
						rememberProxy(media.id, message.blob);
						persistProxy(media, message.blob);
						resolve(message.blob);
					});
				} else if (message.type === 'progress') {
					onProgress(message.progress);
				} else finish(() => reject(new Error(message.message ?? 'Proxy generation failed')));
			};
			worker.onerror = (event) =>
				finish(() => reject(new Error(event.message || 'Proxy worker failed')));
			worker.onmessageerror = () =>
				finish(() => reject(new Error('Proxy worker response could not be read')));
			worker.postMessage({ file, maxHeight: PROXY_MAX_HEIGHT } satisfies ProxyRequest);
			runningWorkers.add(worker);
			if (pauses > 0) worker.postMessage({ paused: true } satisfies ProxyPauseMessage);
		})().catch((error) => finish(() => reject(error)));
	});
}

/** Total bytes currently held by in-memory proxy blobs. */
export function proxyCacheBytes(): number {
	return cache.sizeBytes;
}

/** Drop one session proxy and prevent an older in-flight encode from restoring it. */
export function clearProxyCache(mediaId: string): boolean {
	const existed = cachedProxy(mediaId) !== null;
	cache.delete(mediaId);
	generations.set(mediaId, (generations.get(mediaId) ?? 0) + 1);
	restoring.delete(mediaId);
	const removal = removeOpfsEntry(PROXY_CACHE_KIND, mediaId).finally(() => {
		if (removing.get(mediaId) === removal) removing.delete(mediaId);
	});
	removing.set(mediaId, removal);
	const automatic = automaticInflight.get(mediaId);
	automaticInflight.delete(mediaId);
	automatic?.controller.abort();
	const encoding = inflight.get(mediaId);
	inflight.delete(mediaId);
	encoding?.controller.abort();
	return existed;
}
