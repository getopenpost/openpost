/**
 * Ported from FreeCut (MIT) — timeline/services/filmstrip-cache.ts,
 * trimmed to OpenPost's needs:
 * - Managed worker pool + warm preboot (kept).
 * - Memory budget with LRU eviction via SizedAccessedMemoryCache (kept;
 *   FreeCut's FilmstripMemoryState is the same shape).
 * - Idle eviction of entries with no subscribers (kept).
 * - Concurrency limits by core count + queue scored by remaining frames (kept).
 * - Throttled progressive notify (kept).
 * - OPFS frame and index persistence with ImageBitmap hydration (adapted).
 * - Viewport-exact target refinement is adapted to Svelte's shared timeline
 *   viewport rather than React's per-clip hooks.
 */

import { startProfileSpan } from '#lib/performance/profiling.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	buildTargetIndices,
	FILMSTRIP_EXTRACT_HEIGHT,
	FILMSTRIP_EXTRACT_WIDTH,
	FILMSTRIP_FRAME_RATE,
	prioritizeFilmstripTargetIndices,
	type FrameRange
} from './filmstrip-plan';
import { SizedAccessedMemoryCache } from '@openpost/editor-shared/media';
import { createManagedWorkerPool } from './managed-worker-pool';
import type {
	FilmstripExtractRequest,
	FilmstripWorkerResponse
} from './filmstrip-extraction.worker';
import {
	openPersistedFilmstrip,
	saveFilmstripFrame,
	saveFilmstripIndex,
	type PersistedFilmstripStore
} from './filmstrip-persistence';
import { removeOpfsEntry } from './opfs-cache';
import { mediaTaskId, mediaTasks } from './media-tasks.svelte';

export interface FilmstripFrame {
	index: number;
	url: string | null;
	bitmap?: ImageBitmap;
}

export interface Filmstrip {
	frames: FilmstripFrame[];
	isComplete: boolean;
	isExtracting: boolean;
	progress: number;
}

interface FilmstripCacheEntry {
	sizeBytes: number;
	lastAccessed: number;
	filmstrip: Filmstrip;
	availableIndices: Set<number>;
}

type FilmstripUpdateCallback = (filmstrip: Filmstrip) => void;

export interface FilmstripRequestOptions {
	priorityRange?: FrameRange;
	targetFrameIndices?: readonly number[];
	onProgress?: (progress: number) => void;
	allowExtraction?: boolean;
}

const MEMORY_SOFT_LIMIT_BYTES = 256 * 1024 * 1024;
const CACHE_EVICT_IDLE_MS = 15_000;
const PROGRESS_NOTIFY_INTERVAL_MS = 200;
const MAX_IDLE_WORKERS = 2;
const HIGH_CORE_THRESHOLD = 12;
const MAX_CONCURRENT_EXTRACTIONS_BASE = 1;
const MAX_CONCURRENT_EXTRACTIONS_HIGH_CORE = 2;
/** Rough decoded cost of one extracted thumbnail, for LRU accounting. */
const ESTIMATED_FRAME_BYTES = FILMSTRIP_EXTRACT_WIDTH * FILMSTRIP_EXTRACT_HEIGHT * 4;

function estimatedFilmstripBytes(filmstrip: Filmstrip): number {
	return filmstrip.frames.length * ESTIMATED_FRAME_BYTES;
}

function hardwareCoreCount(): number {
	const cores = globalThis.navigator?.hardwareConcurrency;
	return cores > 0 ? cores : 4;
}

function getMaxConcurrentExtractions(): number {
	return hardwareCoreCount() >= HIGH_CORE_THRESHOLD
		? MAX_CONCURRENT_EXTRACTIONS_HIGH_CORE
		: MAX_CONCURRENT_EXTRACTIONS_BASE;
}

class FilmstripCacheService {
	private cache = new SizedAccessedMemoryCache<FilmstripCacheEntry>(MEMORY_SOFT_LIMIT_BYTES, {
		onEvict: (_mediaId, entry) => revokeFrames(entry.filmstrip),
		isPinned: (mediaId) => this.isPinned(mediaId)
	});
	private pendingExtractions = new Map<
		string,
		{ requestId: string; targetIndices: number[]; frames: Map<number, string | null> }
	>();
	private loadingPromises = new Map<string, Promise<Filmstrip>>();
	private updateCallbacks = new Map<string, Set<FilmstripUpdateCallback>>();
	private extractionQueue: string[] = [];
	private pendingQueueStarts = new Map<string, () => void>();
	private activeExtractions = new Set<string>();
	private requestSeq = 0;
	private lastMemoryCheckAt = 0;
	private prewarmStarted = false;
	private cancelPrewarm?: () => void;
	private idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private lastNotifyAt = new Map<string, number>();
	private cacheVersions = new Map<string, number>();
	private pendingPersistence = new Map<string, Promise<void>>();
	private taskRevisions = new Map<string, number>();
	private cancelExtractions = new Map<string, () => void>();
	private cancelRequested = new Map<string, number>();
	private persistedStores = new Map<string, PersistedFilmstripStore | null>();

	private readonly workerPool = createManagedWorkerPool({
		createWorker: () =>
			new Worker(new URL('./filmstrip-extraction.worker.ts', import.meta.url), { type: 'module' }),
		resetWorker: (worker) => {
			worker.onmessage = null;
			worker.onerror = null;
		}
	});

	/** Eagerly boot one extraction worker so the first extraction skips boot latency. */
	prewarm(): void {
		if (this.prewarmStarted) return;
		this.prewarmStarted = true;
		try {
			const worker = this.workerPool.acquireWorker();
			const requestId = `warm-${++this.requestSeq}`;
			const controller = new AbortController();
			const { signal } = controller;
			const finish = (ready: boolean) => {
				controller.abort();
				clearTimeout(timer);
				this.cancelPrewarm = undefined;
				this.prewarmStarted = ready;
				if (ready) this.workerPool.releaseWorker(worker, { maxIdleWorkers: MAX_IDLE_WORKERS });
				else this.workerPool.terminateWorker(worker);
			};
			const cancel = () => finish(false);
			const timer = setTimeout(cancel, 15_000);
			this.cancelPrewarm = cancel;
			worker.addEventListener(
				'message',
				(event: MessageEvent<FilmstripWorkerResponse>) => {
					if (event.data.type === 'warmed' && event.data.requestId === requestId) finish(true);
				},
				{ signal }
			);
			worker.addEventListener('error', cancel, { signal });
			worker.addEventListener('messageerror', cancel, { signal });
			worker.postMessage({ type: 'warm', requestId });
		} catch {
			this.cancelPrewarm?.();
			this.prewarmStarted = false;
		}
	}

	cachedFilmstrip(mediaId: string): Filmstrip | null {
		return this.cache.get(mediaId)?.filmstrip ?? null;
	}

	hasPendingExtraction(mediaId: string): boolean {
		return this.pendingExtractions.has(mediaId) || this.loadingPromises.has(mediaId);
	}

	/** Stop queued or active derived-frame work without dropping completed frames. */
	abort(mediaId: string): void {
		this.requestCancel(mediaId);
	}

	subscribe(mediaId: string, callback: FilmstripUpdateCallback): () => void {
		this.prewarm();
		this.clearIdleTimer(mediaId);
		let callbacks = this.updateCallbacks.get(mediaId);
		if (!callbacks) {
			callbacks = new Set();
			this.updateCallbacks.set(mediaId, callbacks);
		}
		callbacks.add(callback);

		const current = this.cachedFilmstrip(mediaId);
		if (current) callback(current);

		return () => {
			const set = this.updateCallbacks.get(mediaId);
			if (!set) return;
			set.delete(callback);
			if (set.size === 0) {
				this.updateCallbacks.delete(mediaId);
				this.scheduleIdleEviction(mediaId);
			}
		};
	}

	async getFilmstrip(
		media: MediaMetadata,
		options: FilmstripRequestOptions = {}
	): Promise<Filmstrip> {
		this.clearIdleTimer(media.id);

		const totalFrames = Math.max(1, Math.ceil(media.duration * FILMSTRIP_FRAME_RATE));
		const targetIndices = prioritizeFilmstripTargetIndices(
			buildTargetIndices(
				totalFrames,
				options.priorityRange ?? null,
				undefined,
				options.targetFrameIndices
			),
			options.targetFrameIndices
		);

		const version = this.cacheVersions.get(media.id) ?? 0;
		const loading = this.loadingPromises.get(media.id);
		if (loading) {
			return loading.then((loaded) => {
				if (!this.cacheIsCurrent(media.id, version)) return emptyFilmstrip();
				const currentEntry = this.cache.get(media.id);
				const currentStore = this.persistedStores.get(media.id);
				const current = currentEntry?.filmstrip ?? loaded;
				const missingPersistedNow =
					currentStore &&
					this.selectPersistedIndices(
						currentStore,
						options.targetFrameIndices,
						currentEntry?.availableIndices
					).length > 0;
				if (
					missingPersistedNow ||
					((options.allowExtraction ?? true) &&
						this.missingTargetIndices(currentEntry, currentStore, targetIndices).length > 0)
				) {
					return this.getFilmstrip(media, options);
				}
				return current;
			});
		}

		const allowExtraction = options.allowExtraction ?? true;
		const cachedEntry = this.cache.get(media.id);
		const cached = cachedEntry?.filmstrip ?? null;
		const persistedStore = this.persistedStores.get(media.id);
		const hasPersistedStore = this.persistedStores.has(media.id);
		const missingPersisted =
			persistedStore &&
			this.selectPersistedIndices(
				persistedStore,
				options.targetFrameIndices,
				cachedEntry?.availableIndices
			).length > 0;
		const missingToExtract = this.missingTargetIndices(cachedEntry, persistedStore, targetIndices);
		if (
			cached &&
			!missingPersisted &&
			(!allowExtraction || (cached.isComplete && missingToExtract.length === 0))
		) {
			return cached;
		}
		if (!allowExtraction && hasPersistedStore && !missingPersisted) {
			return cached ?? emptyFilmstrip();
		}

		const finishProfile = startProfileSpan('Media', 'Load filmstrip');
		const promise = this.loadPersistedOrExtract(
			media,
			targetIndices,
			options.targetFrameIndices,
			options.onProgress,
			allowExtraction,
			version
		);
		this.loadingPromises.set(media.id, promise);
		try {
			return await promise;
		} finally {
			finishProfile?.();
			const current = this.loadingPromises.get(media.id);
			if (current === promise) {
				this.loadingPromises.delete(media.id);
				this.scheduleIdleEviction(media.id);
			}
		}
	}

	private selectPersistedIndices(
		store: PersistedFilmstripStore,
		requestedTargets: readonly number[] | undefined,
		alreadyLoaded: ReadonlySet<number> | undefined
	): number[] {
		const sorted = store.sortedIndices;
		if (sorted.length === 0) return [];
		if (!requestedTargets || requestedTargets.length === 0) {
			if (!alreadyLoaded || alreadyLoaded.size === 0) return [...sorted];
			return sorted.filter((index) => !alreadyLoaded.has(index));
		}
		const needed = new Set<number>();
		// Keep the first persisted frame hydrated for media thumbnail fallback.
		const first = sorted[0]!;
		if (!alreadyLoaded?.has(first)) needed.add(first);
		for (let i = 0; i < requestedTargets.length; i++) {
			const target = requestedTargets[i]!;
			let low = 0;
			let high = sorted.length - 1;
			while (low < high) {
				const mid = (low + high) >>> 1;
				if (sorted[mid]! < target) low = mid + 1;
				else high = mid;
			}
			const upper = sorted[low]!;
			if (!alreadyLoaded?.has(upper)) needed.add(upper);
			if (low > 0) {
				const lower = sorted[low - 1]!;
				if (!alreadyLoaded?.has(lower)) needed.add(lower);
			}
		}
		return [...needed];
	}

	private async loadPersistedOrExtract(
		media: MediaMetadata,
		targetIndices: number[],
		requestedTargets: readonly number[] | undefined,
		onProgress: ((progress: number) => void) | undefined,
		allowExtraction: boolean,
		version: number
	): Promise<Filmstrip> {
		if (!this.persistedStores.has(media.id)) {
			const store = await openPersistedFilmstrip(media.id);
			if (!this.cacheIsCurrent(media.id, version)) return emptyFilmstrip();
			this.persistedStores.set(media.id, store);
		}
		const persistedStore = this.persistedStores.get(media.id) ?? null;
		if (persistedStore) {
			const existingEntry = this.cache.get(media.id);
			const toLoad = this.selectPersistedIndices(
				persistedStore,
				requestedTargets,
				existingEntry?.availableIndices
			);
			if (toLoad.length > 0) {
				const loaded = await persistedStore.loadFrames(toLoad);
				if (!this.cacheIsCurrent(media.id, version)) {
					revokeFrames({ frames: loaded });
					return emptyFilmstrip();
				}
				if (loaded.length > 0) {
					const existingFrames = this.cache.get(media.id)?.filmstrip.frames ?? [];
					const mergedByIndex = new Map<number, FilmstripFrame>();
					for (let i = 0; i < existingFrames.length; i++) {
						const frame = existingFrames[i]!;
						mergedByIndex.set(frame.index, frame);
					}
					for (let i = 0; i < loaded.length; i++) {
						const frame = loaded[i]!;
						mergedByIndex.set(frame.index, frame);
					}
					const mergedFrames = [...mergedByIndex.values()].sort((a, b) => a.index - b.index);
					const filmstrip: Filmstrip = {
						frames: mergedFrames,
						isComplete: true,
						isExtracting: false,
						progress: 100
					};
					this.storeAndNotify(media.id, filmstrip, true);
				}
			}
			const stored = this.cache.get(media.id);
			const missing = this.missingTargetIndices(stored, persistedStore, targetIndices);
			if (stored && (!allowExtraction || missing.length === 0)) {
				return stored.filmstrip;
			}
			if (!allowExtraction) return this.cachedFilmstrip(media.id) ?? emptyFilmstrip();
			return this.loadAndExtract(media, missing, persistedStore, onProgress, version);
		}
		if (!allowExtraction) return this.cachedFilmstrip(media.id) ?? emptyFilmstrip();
		const missing = this.missingTargetIndices(this.cache.get(media.id), null, targetIndices);
		if (missing.length === 0) return this.cachedFilmstrip(media.id) ?? emptyFilmstrip();
		return this.loadAndExtract(media, missing, null, onProgress, version);
	}

	/** Clear one media item's derived filmstrip without deleting source media. */
	async clearMedia(mediaId: string): Promise<void> {
		this.cacheVersions.set(mediaId, (this.cacheVersions.get(mediaId) ?? 0) + 1);
		this.requestCancel(mediaId);
		this.persistedStores.delete(mediaId);
		mediaTasks.finish(mediaTaskId('filmstrip', mediaId));
		this.dropEntry(mediaId);
		this.notifyThrottled(mediaId, emptyFilmstrip(), true);
		await this.pendingPersistence.get(mediaId)?.catch(() => undefined);
		await removeOpfsEntry('filmstrips', mediaId);
	}

	clearAll(): void {
		for (const mediaId of this.loadingPromises.keys()) {
			this.cacheVersions.set(mediaId, (this.cacheVersions.get(mediaId) ?? 0) + 1);
		}
		for (const mediaId of this.taskRevisions.keys()) {
			this.requestCancel(mediaId);
			mediaTasks.finish(mediaTaskId('filmstrip', mediaId));
		}
		for (const mediaId of this.cache.keys()) {
			this.dropEntry(mediaId);
		}
		this.cache.clear();
		for (const mediaId of [...this.idleTimers.keys()]) {
			this.clearIdleTimer(mediaId);
		}
		this.pendingExtractions.clear();
		this.loadingPromises.clear();
		this.extractionQueue = [];
		this.activeExtractions.clear();
		this.lastNotifyAt.clear();
		this.taskRevisions.clear();
		this.cancelExtractions.clear();
		this.cancelRequested.clear();
		this.persistedStores.clear();
		this.cancelPrewarm?.();
		this.workerPool.terminateAll();
		this.prewarmStarted = false;
	}

	__resetForTesting(): void {
		this.clearAll();
	}

	// ── internals ───────────────────────────────────────────────────────────

	private missingTargetIndices(
		entry: FilmstripCacheEntry | null | undefined,
		persistedStore: PersistedFilmstripStore | null | undefined,
		targetIndices: readonly number[]
	): number[] {
		const available = entry?.availableIndices;
		const persisted = persistedStore?.indexSet;
		const missing: number[] = [];
		for (let i = 0; i < targetIndices.length; i++) {
			const index = targetIndices[i]!;
			if (available?.has(index) || persisted?.has(index)) continue;
			missing.push(index);
		}
		return missing;
	}

	private async loadAndExtract(
		media: MediaMetadata,
		targetIndices: number[],
		persistedStore: PersistedFilmstripStore | null,
		onProgress: ((progress: number) => void) | undefined,
		version: number
	): Promise<Filmstrip> {
		const cached = this.cachedFilmstrip(media.id);
		const frames = new Map<number, string | null>();
		const bitmaps = new Map<number, ImageBitmap>();
		for (const frame of cached?.frames ?? []) {
			frames.set(frame.index, frame.url);
			if (frame.bitmap) bitmaps.set(frame.index, frame.bitmap);
		}

		const initial: Filmstrip = {
			frames: sortFrames(frames, bitmaps),
			isComplete: false,
			isExtracting: true,
			progress: cached?.progress ?? 0
		};
		this.storeAndNotify(media.id, initial, true);
		const taskId = mediaTaskId('filmstrip', media.id);
		const taskRevision = mediaTasks.start({
			id: taskId,
			kind: 'filmstrip',
			mediaId: media.id,
			label: media.fileName,
			stage: 'queued',
			status: 'queued',
			progress: Math.max(0, Math.min(1, (cached?.progress ?? 0) / 100)),
			onCancel: () => this.requestCancel(media.id)
		});
		this.taskRevisions.set(media.id, taskRevision);

		let blob: Blob;
		try {
			blob = await resolveMediaBlobForFilmstrip(media);
		} catch (error) {
			this.finishTask(media.id, taskRevision);
			throw error;
		}
		if (!this.cacheIsCurrent(media.id, version)) {
			this.finishTask(media.id, taskRevision);
			throw new DOMException('Filmstrip extraction cancelled', 'AbortError');
		}
		if (this.consumeCancelRequest(media.id, taskRevision)) {
			this.finishTask(media.id, taskRevision);
			this.markExtractionStopped(media.id);
			throw new DOMException('Filmstrip extraction cancelled', 'AbortError');
		}

		return new Promise<Filmstrip>((resolve, reject) => {
			const requestId = `extract-${++this.requestSeq}`;
			let settled = false;
			const cancelQueued = () => {
				if (settled) return;
				settled = true;
				this.pendingQueueStarts.delete(media.id);
				this.pendingExtractions.delete(media.id);
				this.extractionQueue = this.extractionQueue.filter((id) => id !== media.id);
				this.cancelExtractions.delete(media.id);
				this.finishTask(media.id, taskRevision);
				this.markExtractionStopped(media.id);
				reject(new DOMException('Filmstrip extraction cancelled', 'AbortError'));
				this.pumpQueue();
			};
			this.pendingExtractions.set(media.id, { requestId, targetIndices, frames });
			this.cancelExtractions.set(media.id, cancelQueued);
			this.pendingQueueStarts.set(media.id, () => {
				if (settled) return;
				settled = true;
				void this.runExtraction(
					media,
					blob,
					requestId,
					targetIndices,
					persistedStore,
					frames,
					bitmaps,
					onProgress,
					version,
					taskRevision,
					resolve,
					reject
				);
			});
			if (this.consumeCancelRequest(media.id, taskRevision)) {
				cancelQueued();
				return;
			}
			this.enqueueExtraction(media.id);
		});
	}

	private enqueueExtraction(mediaId: string): void {
		if (this.activeExtractions.has(mediaId)) return;
		if (this.activeExtractions.size >= getMaxConcurrentExtractions()) {
			this.extractionQueue.push(mediaId);
			this.extractionQueue.sort((a, b) => this.getQueueScore(a) - this.getQueueScore(b));
			return;
		}
		const start = this.pendingQueueStarts.get(mediaId);
		if (!start) return;
		this.pendingQueueStarts.delete(mediaId);
		this.activeExtractions.add(mediaId);
		start();
	}

	private pumpQueue(): void {
		if (this.activeExtractions.size >= getMaxConcurrentExtractions()) return;
		while (this.extractionQueue.length > 0) {
			const nextMediaId = this.extractionQueue.shift();
			if (!nextMediaId) return;
			const pending = this.pendingExtractions.get(nextMediaId);
			const loading = this.pendingQueueStarts.get(nextMediaId);
			if (!pending || !loading) continue;
			this.activeExtractions.add(nextMediaId);
			loading();
			this.pendingQueueStarts.delete(nextMediaId);
			return;
		}
	}

	private getQueueScore(mediaId: string): number {
		const pending = this.pendingExtractions.get(mediaId);
		if (!pending) return Number.POSITIVE_INFINITY;
		return pending.targetIndices.length - pending.frames.size;
	}

	private async runExtraction(
		media: MediaMetadata,
		blob: Blob,
		requestId: string,
		targetIndices: number[],
		persistedStore: PersistedFilmstripStore | null,
		frames: Map<number, string | null>,
		bitmaps: Map<number, ImageBitmap>,
		onProgress: ((progress: number) => void) | undefined,
		version: number,
		taskRevision: number,
		resolve: (filmstrip: Filmstrip) => void,
		reject: (error: Error) => void
	): Promise<void> {
		const worker = this.workerPool.acquireWorker();
		const taskId = mediaTaskId('filmstrip', media.id);
		mediaTasks.update(taskId, { stage: 'extracting', status: 'running' }, taskRevision);
		let settled = false;

		const cleanup = (terminateWorker = false): boolean => {
			if (settled) return false;
			settled = true;
			this.finishTask(media.id, taskRevision);
			worker.removeEventListener('message', onMessage);
			worker.removeEventListener('error', onError);
			this.pendingExtractions.delete(media.id);
			this.activeExtractions.delete(media.id);
			this.pendingQueueStarts.delete(media.id);
			this.cancelExtractions.delete(media.id);
			if (terminateWorker) this.workerPool.terminateWorker(worker);
			else this.workerPool.releaseWorker(worker, { maxIdleWorkers: MAX_IDLE_WORKERS });
			this.pumpQueue();
			return true;
		};
		const cancelActive = () => {
			if (!cleanup(true)) return;
			this.markExtractionStopped(media.id);
			reject(new DOMException('Filmstrip extraction cancelled', 'AbortError'));
		};
		this.cancelExtractions.set(media.id, cancelActive);

		const onMessage = (event: MessageEvent<FilmstripWorkerResponse>) => {
			const message = event.data;
			if (message.requestId !== requestId) return;
			const current = this.cacheIsCurrent(media.id, version);

			if (message.type === 'progress') {
				if (!current) {
					for (const transferred of message.bitmapFrames) transferred.bitmap.close();
					return;
				}
				for (const transferred of message.bitmapFrames) {
					bitmaps.get(transferred.index)?.close();
					bitmaps.set(transferred.index, transferred.bitmap);
				}
				for (const saved of message.savedFrames) {
					frames.set(saved.index, URL.createObjectURL(saved.blob));
					void this.queuePersistence(media.id, () =>
						saveFilmstripFrame(media.id, saved.index, saved.blob)
					);
				}
				onProgress?.(message.progress);
				mediaTasks.update(taskId, { progress: message.progress / 100 }, taskRevision);
				const filmstrip: Filmstrip = {
					frames: sortFrames(frames, bitmaps),
					isComplete: false,
					isExtracting: true,
					progress: message.progress
				};
				const shouldPaintFirstFrame =
					(this.cachedFilmstrip(media.id)?.frames.length ?? 0) === 0 && filmstrip.frames.length > 0;
				this.storeEntry(media.id, filmstrip);
				this.notifyThrottled(media.id, filmstrip, shouldPaintFirstFrame);
				this.enforceMemoryBudget();
				return;
			}

			if (message.type === 'complete') {
				if (!cleanup()) return;
				if (!current) {
					resolve(emptyFilmstrip());
					return;
				}
				for (const index of message.unavailableIndices ?? []) {
					frames.delete(index);
					bitmaps.delete(index);
				}
				const filmstrip: Filmstrip = {
					frames: sortFrames(frames, bitmaps),
					isComplete: true,
					isExtracting: false,
					progress: 100
				};
				this.storeEntry(media.id, filmstrip);
				const mergedIndices = [
					...new Set([
						...(persistedStore?.sortedIndices ?? []),
						...filmstrip.frames.map((frame) => frame.index)
					])
				].sort((a, b) => a - b);
				void this.queuePersistence(media.id, async () => {
					await saveFilmstripIndex(media.id, mergedIndices);
					if (this.cacheIsCurrent(media.id, version)) {
						this.persistedStores.delete(media.id);
					}
				});
				this.notifyThrottled(media.id, filmstrip, true);
				this.enforceMemoryBudget();
				resolve(filmstrip);
				return;
			}

			if (message.type === 'error') {
				if (!cleanup()) return;
				this.markExtractionStopped(media.id);
				reject(new Error(message.error));
			}
		};

		const onError = (event: ErrorEvent) => {
			if (!cleanup()) return;
			this.markExtractionStopped(media.id);
			reject(new Error(event.message));
		};

		worker.addEventListener('message', onMessage);
		worker.addEventListener('error', onError);
		if (this.consumeCancelRequest(media.id, taskRevision)) {
			cancelActive();
			return;
		}

		const request: FilmstripExtractRequest = {
			type: 'extract',
			requestId,
			blob,
			durationSeconds: media.duration,
			targetIndices
		};
		worker.postMessage(request);
	}

	private requestCancel(mediaId: string): void {
		const revision = this.taskRevisions.get(mediaId);
		if (revision === undefined) return;
		const cancel = this.cancelExtractions.get(mediaId);
		if (cancel) cancel();
		else this.cancelRequested.set(mediaId, revision);
	}

	private consumeCancelRequest(mediaId: string, revision: number): boolean {
		if (this.cancelRequested.get(mediaId) !== revision) return false;
		this.cancelRequested.delete(mediaId);
		return true;
	}

	private finishTask(mediaId: string, revision: number): void {
		this.consumeCancelRequest(mediaId, revision);
		mediaTasks.finish(mediaTaskId('filmstrip', mediaId), revision);
		if (this.taskRevisions.get(mediaId) === revision) this.taskRevisions.delete(mediaId);
	}

	private markExtractionStopped(mediaId: string): void {
		const current = this.cachedFilmstrip(mediaId);
		if (!current) return;
		const stopped = { ...current, isExtracting: false };
		this.storeEntry(mediaId, stopped);
		this.notifyThrottled(mediaId, stopped, true);
	}

	private storeAndNotify(mediaId: string, filmstrip: Filmstrip, force: boolean): void {
		this.storeEntry(mediaId, filmstrip);
		this.notifyThrottled(mediaId, filmstrip, force);
		this.enforceMemoryBudget();
	}

	private cacheIsCurrent(mediaId: string, version: number): boolean {
		return (this.cacheVersions.get(mediaId) ?? 0) === version;
	}

	private queuePersistence(mediaId: string, write: () => Promise<void>): Promise<void> {
		const pending = this.pendingPersistence.get(mediaId) ?? Promise.resolve();
		const next = pending
			.catch(() => undefined)
			.then(write)
			.catch(() => undefined);
		this.pendingPersistence.set(mediaId, next);
		void next.then(() => {
			if (this.pendingPersistence.get(mediaId) === next) this.pendingPersistence.delete(mediaId);
		});
		return next;
	}

	private storeEntry(mediaId: string, filmstrip: Filmstrip): void {
		const previous = this.cache.get(mediaId);
		if (previous) {
			closeReplacedFrames(previous.filmstrip, filmstrip);
		}
		const availableIndices = new Set<number>();
		for (const frame of filmstrip.frames) availableIndices.add(frame.index);
		this.cache.add(mediaId, {
			sizeBytes: estimatedFilmstripBytes(filmstrip),
			lastAccessed: Date.now(),
			filmstrip,
			availableIndices
		});
	}

	private notifyThrottled(mediaId: string, filmstrip: Filmstrip, force = false): void {
		const now = Date.now();
		const last = this.lastNotifyAt.get(mediaId) ?? 0;
		if (!force && now - last < PROGRESS_NOTIFY_INTERVAL_MS) return;
		this.lastNotifyAt.set(mediaId, now);

		const callbacks = this.updateCallbacks.get(mediaId);
		if (callbacks) {
			for (const callback of callbacks) callback(filmstrip);
		}
	}

	private dropEntry(mediaId: string): void {
		this.persistedStores.delete(mediaId);
		this.cache.delete(mediaId);
	}

	private enforceMemoryBudget(force = false): void {
		const now = Date.now();
		if (!force && now - this.lastMemoryCheckAt < 500) return;
		this.lastMemoryCheckAt = now;

		while (this.cache.sizeBytes > MEMORY_SOFT_LIMIT_BYTES && this.cache.keys().length > 0) {
			const evictable = this.cache.keys().filter((mediaId) => !this.isPinned(mediaId));
			if (evictable.length === 0) break;
			// Retry the budget after extraction releases entries that were pinned
			// during insertion. Reading timestamps must not change their LRU order.
			let oldestId: string | null = null;
			let oldestTime = Number.POSITIVE_INFINITY;
			for (const mediaId of evictable) {
				const accessed = this.cache.peek(mediaId)?.lastAccessed ?? 0;
				if (accessed < oldestTime) {
					oldestTime = accessed;
					oldestId = mediaId;
				}
			}
			if (!oldestId) break;
			this.dropEntry(oldestId);
		}
	}

	private hasSubscribers(mediaId: string): boolean {
		const callbacks = this.updateCallbacks.get(mediaId);
		return !!callbacks && callbacks.size > 0;
	}

	private isPinned(mediaId: string): boolean {
		return (
			this.hasSubscribers(mediaId) ||
			this.loadingPromises.has(mediaId) ||
			this.pendingExtractions.has(mediaId)
		);
	}

	private scheduleIdleEviction(mediaId: string): void {
		this.clearIdleTimer(mediaId);
		if (this.isPinned(mediaId)) return;
		if (!this.cache.get(mediaId)) return;
		this.idleTimers.set(
			mediaId,
			setTimeout(() => {
				this.idleTimers.delete(mediaId);
				if (this.isPinned(mediaId)) return;
				this.dropEntry(mediaId);
			}, CACHE_EVICT_IDLE_MS)
		);
	}

	private clearIdleTimer(mediaId: string): void {
		const timer = this.idleTimers.get(mediaId);
		if (timer) {
			clearTimeout(timer);
			this.idleTimers.delete(mediaId);
		}
	}
}

function emptyFilmstrip(): Filmstrip {
	return { frames: [], isComplete: false, isExtracting: false, progress: 0 };
}

async function resolveMediaBlobForFilmstrip(media: MediaMetadata): Promise<Blob> {
	const { resolveMediaBlob } = await import('./resolve-media-blob');
	return resolveMediaBlob(media);
}

function sortFrames(
	frames: Map<number, string | null>,
	bitmaps: Map<number, ImageBitmap> = new Map()
): FilmstripFrame[] {
	return [...new Set([...frames.keys(), ...bitmaps.keys()])]
		.sort((a, b) => a - b)
		.map((index) => ({ index, url: frames.get(index) ?? null, bitmap: bitmaps.get(index) }));
}

function closeReplacedFrames(previous: Filmstrip, next: Filmstrip): void {
	const retained = new Set(next.frames.map((frame) => frame.url));
	const retainedBitmaps = new Set(next.frames.map((frame) => frame.bitmap));
	for (const frame of previous.frames) {
		if (frame.url && !retained.has(frame.url)) URL.revokeObjectURL(frame.url);
		if (frame.bitmap && !retainedBitmaps.has(frame.bitmap)) frame.bitmap.close();
	}
}

function revokeFrames(filmstrip: Pick<Filmstrip, 'frames'>): void {
	for (const frame of filmstrip.frames) {
		if (frame.url) URL.revokeObjectURL(frame.url);
		frame.bitmap?.close();
	}
}

export const filmstripCache = new FilmstripCacheService();
