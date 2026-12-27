/**
 * Ported from FreeCut (MIT) — waveform service client. Caches peak arrays
 * per mediaId so timeline rerenders reuse decoded audio.
 *
 * Memory tier ported from FreeCut's waveform-cache.ts: a size-bounded
 * least-recently-accessed cache replaces the unbounded Map, so long sessions
 * evict stale peaks instead of growing without limit.
 */

import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { WaveformData } from '@openpost/editor-shared/media';
import type { WaveformWorkerResponse } from './waveform-worker';
import { SizedAccessedMemoryCache } from '@openpost/editor-shared/media';
import { createManagedWorkerPool } from './managed-worker-pool';
import { loadWaveform, saveWaveform } from './waveform-persistence';
import { parseWaveformKey, waveformKey } from './waveform-key';
import { removeOpfsEntry } from './opfs-cache';
import { mediaTaskId, mediaTasks } from './media-tasks.svelte';

// `WaveformData` lives in the shared package; re-export it so existing
// `from './waveform-client'` type imports keep working.
export type { WaveformData };

interface WaveformMetadata {
	data: WaveformData | null;
	error?: string;
	sizeBytes: number;
	lastAccessed: number;
}

const cache = new SizedAccessedMemoryCache<WaveformMetadata>(128 * 1024 * 1024);
const inflight = new Map<string, Promise<WaveformData>>();
const cacheVersions = new Map<string, number>();
const pendingPersistence = new Map<string, Promise<void>>();
const subscribers = new Map<string, Set<(data: WaveformData) => void>>();

const SAMPLES_PER_SECOND = 500;
const MAX_CONCURRENT_WAVEFORMS = 2;
const MAX_IDLE_WAVEFORM_WORKERS = 2;

const waveformWorkerPool = createManagedWorkerPool({
	createWorker: () =>
		new Worker(new URL('./waveform-worker.ts', import.meta.url), { type: 'module' }),
	resetWorker: (worker) => {
		worker.onmessage = null;
		worker.onerror = null;
	}
});

let activeWaveformDecodes = 0;
const waveformWaitQueue: Array<{ grant: () => void; cancelled: boolean }> = [];

function acquireWaveformSlot(onCancelReady?: (cancelWait: () => void) => void): Promise<void> {
	if (activeWaveformDecodes < MAX_CONCURRENT_WAVEFORMS) {
		activeWaveformDecodes += 1;
		return Promise.resolve();
	}
	return new Promise<void>((resolve, reject) => {
		const entry = {
			cancelled: false,
			grant: () => {
				activeWaveformDecodes += 1;
				resolve();
			}
		};
		waveformWaitQueue.push(entry);
		onCancelReady?.(() => {
			if (entry.cancelled) return;
			entry.cancelled = true;
			const idx = waveformWaitQueue.indexOf(entry);
			if (idx >= 0) waveformWaitQueue.splice(idx, 1);
			reject(new DOMException('Waveform decoding cancelled', 'AbortError'));
		});
	});
}

function releaseWaveformSlot(): void {
	activeWaveformDecodes = Math.max(0, activeWaveformDecodes - 1);
	while (activeWaveformDecodes < MAX_CONCURRENT_WAVEFORMS && waveformWaitQueue.length > 0) {
		const next = waveformWaitQueue.shift()!;
		if (next.cancelled) continue;
		next.grant();
		return;
	}
}

function publish(mediaId: string, data: WaveformData): void {
	cache.add(mediaId, {
		data,
		sizeBytes: data.peaks.byteLength,
		lastAccessed: Date.now()
	});
	for (const subscriber of subscribers.get(mediaId) ?? []) subscriber(data);
}

export function subscribeWaveform(
	mediaId: string,
	subscriber: (data: WaveformData) => void
): () => void {
	const callbacks = subscribers.get(mediaId) ?? new Set<(data: WaveformData) => void>();
	callbacks.add(subscriber);
	subscribers.set(mediaId, callbacks);
	const existing = cachedWaveform(mediaId);
	if (existing) subscriber(existing);
	return () => {
		callbacks.delete(subscriber);
		if (callbacks.size === 0) subscribers.delete(mediaId);
	};
}

export function cachedWaveform(key: string): WaveformData | null {
	return cache.get(key)?.data ?? null;
}

export async function getWaveform(
	media: MediaMetadata,
	audioStreamIndex?: number
): Promise<WaveformData> {
	const key = waveformKey(media.id, audioStreamIndex);
	const existing = cache.get(key);
	if (existing?.data?.isComplete) return existing.data;
	const pending = inflight.get(key);
	if (pending) return pending;
	if (existing && !existing.data) {
		throw new Error(existing.error ?? 'Waveform unavailable');
	}
	const version = cacheVersions.get(media.id) ?? 0;
	const promise = loadOrDecode(media, key, version);
	inflight.set(key, promise);
	const clearInflight = () => {
		if (inflight.get(key) === promise) inflight.delete(key);
	};
	void promise.then(clearInflight, clearInflight);
	return promise;
}

function cacheIsCurrent(mediaId: string, version: number): boolean {
	return (cacheVersions.get(mediaId) ?? 0) === version;
}

async function loadOrDecode(
	media: MediaMetadata,
	key: string,
	version: number
): Promise<WaveformData> {
	const persisted = await loadWaveform(key);
	if (persisted) {
		if (cacheIsCurrent(media.id, version)) {
			publish(key, persisted);
		}
		return persisted;
	}
	const decoded = await decode(media, key, version);
	if (cacheIsCurrent(media.id, version)) {
		void queueWaveformPersistence(key, media.id, version, decoded);
	}
	return decoded;
}

function queueWaveformPersistence(
	key: string,
	mediaId: string,
	version: number,
	data: WaveformData
): Promise<void> {
	const pending = pendingPersistence.get(key) ?? Promise.resolve();
	const next = pending
		.catch(() => undefined)
		.then(async () => {
			if (!cacheIsCurrent(mediaId, version)) return;
			await saveWaveform(key, data);
		})
		.catch(() => undefined);
	pendingPersistence.set(key, next);
	void next.then(() => {
		if (pendingPersistence.get(key) === next) pendingPersistence.delete(key);
	});
	return next;
}

async function decode(media: MediaMetadata, key: string, version: number): Promise<WaveformData> {
	const taskId = mediaTaskId('waveform', media.id);
	const requestId = `waveform-${media.id}-${crypto.randomUUID()}`;
	let worker: Worker | null = null;
	let cancelled = false;
	let slotAcquired = false;
	let cancelQueueWait: (() => void) | null = null;
	let rejectDecode: ((error: DOMException) => void) | null = null;
	const cancel = () => {
		cancelled = true;
		cancelQueueWait?.();
		if (worker) {
			worker.postMessage({ type: 'abort', requestId });
			waveformWorkerPool.terminateWorker(worker);
			worker = null;
		}
		rejectDecode?.(new DOMException('Waveform decoding cancelled', 'AbortError'));
	};
	const taskRevision = mediaTasks.start({
		id: taskId,
		kind: 'waveform',
		mediaId: media.id,
		label: media.fileName,
		stage: 'queued',
		status: 'queued',
		progress: 0,
		onCancel: cancel
	});
	let workerErrored = false;
	try {
		await acquireWaveformSlot((cancelWait) => {
			cancelQueueWait = cancelWait;
		});
		cancelQueueWait = null;
		slotAcquired = true;
		if (cancelled) throw new DOMException('Waveform decoding cancelled', 'AbortError');
		mediaTasks.update(taskId, { stage: 'decoding', status: 'running' }, taskRevision);
		const { resolveMediaBlob } = await import('./resolve-media-blob');
		const file = await resolveMediaBlob(media);
		if (cancelled) throw new DOMException('Waveform decoding cancelled', 'AbortError');
		const activeWorker = waveformWorkerPool.acquireWorker();
		worker = activeWorker;
		return await new Promise<WaveformData>((resolve, reject) => {
			rejectDecode = reject;
			let data: WaveformData | null = null;
			if (cancelled) {
				reject(new DOMException('Waveform decoding cancelled', 'AbortError'));
				return;
			}
			activeWorker.onmessage = (event: MessageEvent<WaveformWorkerResponse>) => {
				const message = event.data;
				if (message.requestId !== requestId) return;
				if (message.type === 'progress') {
					mediaTasks.update(taskId, { progress: message.progress }, taskRevision);
					return;
				}
				if (message.type === 'init') {
					data = {
						peaks: new Float32Array(message.totalSamples),
						durationSeconds: message.durationSeconds,
						samplesPerSecond: SAMPLES_PER_SECOND,
						loadedSamples: 0,
						isComplete: false
					};
					if (cacheIsCurrent(media.id, version)) publish(key, data);
					return;
				}
				if (message.type === 'chunk') {
					if (!data) return;
					data.peaks.set(message.peaks, message.startIndex);
					data = {
						...data,
						loadedSamples: Math.max(data.loadedSamples, message.startIndex + message.peaks.length)
					};
					if (cacheIsCurrent(media.id, version)) publish(key, data);
					return;
				}
				if (message.type === 'complete') {
					if (!data) {
						reject(new Error('Waveform worker completed before initialization'));
						return;
					}
					data = {
						...data,
						loadedSamples: data.peaks.length,
						isComplete: true
					};
					if (cacheIsCurrent(media.id, version)) {
						publish(key, data);
					}
					resolve(data);
					return;
				}
				if (cacheIsCurrent(media.id, version)) {
					cache.add(key, {
						data: null,
						error: message.message || 'decode failed',
						sizeBytes: 0,
						lastAccessed: Date.now()
					});
				}
				reject(new Error(message.message || 'Waveform decoding failed'));
			};
			activeWorker.onerror = (event) => {
				workerErrored = true;
				reject(new Error(event.message));
			};
			activeWorker.postMessage({
				type: 'generate',
				requestId,
				file,
				samplesPerSecond: SAMPLES_PER_SECOND,
				trackIndex: parseWaveformKey(key).audioStreamIndex
			});
		});
	} catch (error) {
		const wasCancelled = error instanceof Error && error.name === 'AbortError';
		if (!wasCancelled && cacheIsCurrent(media.id, version)) {
			cache.add(key, {
				data: null,
				error: error instanceof Error ? error.message : String(error),
				sizeBytes: 0,
				lastAccessed: Date.now()
			});
		}
		throw error;
	} finally {
		rejectDecode = null;
		cancelQueueWait = null;
		mediaTasks.finish(taskId, taskRevision);
		if (worker) {
			if (cancelled || workerErrored) waveformWorkerPool.terminateWorker(worker);
			else waveformWorkerPool.releaseWorker(worker, { maxIdleWorkers: MAX_IDLE_WAVEFORM_WORKERS });
			worker = null;
		}
		if (slotAcquired) releaseWaveformSlot();
	}
}

/** Clear one media item's derived waveform without touching source bytes. */
export async function clearWaveformCache(mediaId: string): Promise<void> {
	const taskId = mediaTaskId('waveform', mediaId);
	mediaTasks.cancel(taskId);
	mediaTasks.finish(taskId);
	cacheVersions.set(mediaId, (cacheVersions.get(mediaId) ?? 0) + 1);
	for (const key of cache.keys()) {
		if (parseWaveformKey(key).mediaId === mediaId) cache.delete(key);
	}
	for (const key of [...inflight.keys()]) {
		if (parseWaveformKey(key).mediaId === mediaId) inflight.delete(key);
	}
	const pending: Promise<void>[] = [];
	for (const [key, promise] of pendingPersistence) {
		if (parseWaveformKey(key).mediaId === mediaId) pending.push(promise);
	}
	await Promise.allSettled(pending);
	await removeOpfsEntry('waveforms', mediaId);
}
