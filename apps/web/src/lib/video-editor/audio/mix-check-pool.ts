/**
 * Cancellable Web Worker pool for parallel clip loudness measurement and
 * per-stretch mix analysis. Reuses warm workers across rapid re-checks with an
 * idle timeout, terminates cancelled work immediately, and falls back in-thread
 * when Workers are unavailable (e.g. Node unit tests).
 */
import { abortError, throwIfAborted } from '@openpost/editor-shared/abort';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { mediaPool } from '../media/pool.svelte';
import type { MixEntry } from '../media/render-plan';
import {
	applyResolvedRecordingLevels,
	clipLoudnessCacheKey,
	collectUnmeasuredLoudnessEntries,
	getCachedClipLoudness,
	measureMixEntriesLoudnessBatch,
	seedSerializedVoiceProfiles,
	setCachedClipLoudness,
	type SerializedVoiceProfile
} from './bounded-audio-mixer';
import {
	measureContiguousStretches,
	selectEntriesForStretchBatch,
	type MixStretchMetrics,
	type StretchBounds
} from './mix-check-cache';
import type { MixCheckWorkerRequest, MixCheckWorkerResponse } from './mix-check.worker';

const IDLE_TTL_MS = 30_000;
const MAX_POOL_WORKERS = 8;

interface PooledWorker {
	worker: Worker;
	busy: boolean;
	idleTimer: ReturnType<typeof setTimeout> | null;
}

const pool: PooledWorker[] = [];

export function mixCheckWorkerLimit(): number {
	const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
	return Math.min(MAX_POOL_WORKERS, Math.max(2, Math.floor(cores / 2)));
}

function canUseWorkers(): boolean {
	return typeof Worker !== 'undefined';
}

function isTransferableToWorker(
	media: readonly MediaMetadata[],
	workspaceRoot: FileSystemDirectoryHandle | null
): boolean {
	if (
		workspaceRoot !== null &&
		typeof FileSystemDirectoryHandle !== 'undefined' &&
		!(workspaceRoot instanceof FileSystemDirectoryHandle)
	) {
		return false;
	}
	for (const item of media) {
		if (
			item.fileHandle !== undefined &&
			typeof FileSystemFileHandle !== 'undefined' &&
			!(item.fileHandle instanceof FileSystemFileHandle)
		) {
			return false;
		}
	}
	return true;
}

function isDataCloneError(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'DataCloneError';
}

function cloneMedia(media: MediaMetadata): MediaMetadata {
	const { fileHandle, ...serializable } = media;
	return {
		// SAFETY: every MediaMetadata field except the structured-cloned FileSystemFileHandle is JSON data.
		...(JSON.parse(JSON.stringify(serializable)) as Omit<MediaMetadata, 'fileHandle'>),
		fileHandle
	};
}

function collectReferencedMedia(entries: readonly MixEntry[]): MediaMetadata[] {
	const ids = new Set<string>();
	for (const entry of entries) {
		if (!entry.tone && entry.mediaId) ids.add(entry.mediaId);
	}
	const list: MediaMetadata[] = [];
	for (const id of ids) {
		const media = mediaPool.get(id);
		if (media) list.push(cloneMedia(media));
	}
	return list;
}

function removeFromPool(slot: PooledWorker): void {
	if (slot.idleTimer !== null) {
		clearTimeout(slot.idleTimer);
		slot.idleTimer = null;
	}
	const idx = pool.indexOf(slot);
	if (idx >= 0) pool.splice(idx, 1);
	slot.worker.terminate();
}

function acquireWorker(): PooledWorker | null {
	for (const slot of pool) {
		if (!slot.busy) {
			slot.busy = true;
			if (slot.idleTimer !== null) {
				clearTimeout(slot.idleTimer);
				slot.idleTimer = null;
			}
			return slot;
		}
	}
	if (pool.length >= mixCheckWorkerLimit()) return null;
	try {
		const worker = new Worker(new URL('./mix-check.worker.ts', import.meta.url), {
			type: 'module'
		});
		const slot: PooledWorker = { worker, busy: true, idleTimer: null };
		pool.push(slot);
		return slot;
	} catch {
		return null;
	}
}

function releaseWorker(slot: PooledWorker): void {
	slot.busy = false;
	if (!pool.includes(slot)) return;
	slot.idleTimer = setTimeout(() => {
		if (!slot.busy) removeFromPool(slot);
	}, IDLE_TTL_MS);
}

/** Terminate all idle and active mix-check workers (for tests and teardown). */
export function disposeMixCheckPool(): void {
	for (const slot of [...pool]) removeFromPool(slot);
}

function dispatchToWorker<T extends MixCheckWorkerResponse>(
	slot: PooledWorker,
	request: Exclude<MixCheckWorkerRequest, { type: 'cancel' }>,
	expectedType: T['type'],
	signal?: AbortSignal
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		if (signal?.aborted) {
			releaseWorker(slot);
			reject(abortError('Mix check cancelled.'));
			return;
		}
		const { requestId } = request;
		let settled = false;
		const cleanup = (): void => {
			slot.worker.removeEventListener('message', onMessage);
			slot.worker.removeEventListener('error', onError);
			slot.worker.removeEventListener('messageerror', onMessageError);
			signal?.removeEventListener('abort', onAbort);
		};
		const onMessage = (event: MessageEvent<MixCheckWorkerResponse>): void => {
			const response = event.data;
			if (!response || response.requestId !== requestId || settled) return;
			settled = true;
			cleanup();
			releaseWorker(slot);
			if (response.type === expectedType) {
				// SAFETY: discriminated by response.type === expectedType.
				resolve(response as T);
			} else if (response.type === 'cancelled') {
				reject(abortError('Mix check cancelled.'));
			} else if (response.type === 'error') {
				reject(new Error(response.error));
			} else {
				reject(new Error(`Unexpected mix-check worker response: ${response.type}`));
			}
		};
		const onError = (event: ErrorEvent): void => {
			if (settled) return;
			settled = true;
			cleanup();
			removeFromPool(slot);
			reject(new Error(event.message || 'Mix check worker failed.'));
		};
		const onMessageError = (): void => {
			if (settled) return;
			settled = true;
			cleanup();
			removeFromPool(slot);
			reject(new Error('Mix check worker message deserialization failed.'));
		};
		const onAbort = (): void => {
			if (settled) return;
			settled = true;
			cleanup();
			try {
				slot.worker.postMessage({ type: 'cancel', requestId } satisfies MixCheckWorkerRequest);
			} catch {
				// Ignore postMessage failure while terminating.
			}
			// Terminate immediately so cancelled analysis releases CPU and decoders right away.
			removeFromPool(slot);
			reject(abortError('Mix check cancelled.'));
		};

		slot.worker.addEventListener('message', onMessage);
		slot.worker.addEventListener('error', onError);
		slot.worker.addEventListener('messageerror', onMessageError);
		signal?.addEventListener('abort', onAbort, { once: true });

		try {
			slot.worker.postMessage(request);
		} catch (error) {
			settled = true;
			cleanup();
			removeFromPool(slot);
			reject(error);
		}
	});
}

/**
 * Partition items into `batchCount` contiguous chunks weighted by `entry.durationSeconds`
 * so every worker decodes a contiguous stretch of each recording sequentially.
 */
function partitionLoudnessBatches(
	items: ReadonlyArray<{ key: string; entry: MixEntry }>,
	maxBatches: number
): Array<Array<{ key: string; entry: MixEntry }>> {
	if (items.length === 0) return [];
	const totalDuration = items.reduce(
		(sum, item) => sum + Math.max(0.1, item.entry.durationSeconds),
		0
	);
	const desiredBatches = Math.min(
		maxBatches,
		items.length,
		Math.max(1, Math.floor(totalDuration / 8))
	);
	if (desiredBatches <= 1) return [[...items]];

	const targetPerBatch = totalDuration / desiredBatches;
	const batches: Array<Array<{ key: string; entry: MixEntry }>> = [];
	let current: Array<{ key: string; entry: MixEntry }> = [];
	let currentDur = 0;

	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		const dur = Math.max(0.1, item.entry.durationSeconds);
		const remainingItems = items.length - i;
		const remainingBatches = desiredBatches - batches.length - 1;
		if (
			current.length > 0 &&
			remainingBatches > 0 &&
			(currentDur >= targetPerBatch || remainingItems <= remainingBatches)
		) {
			batches.push(current);
			current = [];
			currentDur = 0;
		}
		current.push(item);
		currentDur += dur;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}

/**
 * Group missed stretches into contiguous runs, then split runs across up to `maxWorkers`
 * balanced contiguous batches so adjacent stretches share decoder and meter state.
 */
function partitionStretchBatches(
	missed: readonly StretchBounds[],
	maxWorkers: number
): StretchBounds[][] {
	if (missed.length === 0) return [];
	const sorted = [...missed].sort((a, b) => a.index - b.index);
	const runs: StretchBounds[][] = [];
	let run: StretchBounds[] = [sorted[0]!];
	for (let i = 1; i < sorted.length; i++) {
		const item = sorted[i]!;
		const prev = run[run.length - 1]!;
		if (item.startSample === prev.endSample) {
			run.push(item);
		} else {
			runs.push(run);
			run = [item];
		}
	}
	runs.push(run);

	const totalStretches = sorted.length;
	const targetWorkers = Math.min(maxWorkers, totalStretches);
	const batches: StretchBounds[][] = [];
	for (const r of runs) {
		const share = Math.max(1, Math.round((r.length / totalStretches) * targetWorkers));
		const chunks = Math.min(r.length, share);
		const baseSize = Math.floor(r.length / chunks);
		const extra = r.length % chunks;
		let offset = 0;
		for (let c = 0; c < chunks; c++) {
			const size = baseSize + (c < extra ? 1 : 0);
			batches.push(r.slice(offset, offset + size));
			offset += size;
		}
	}
	return batches;
}

async function runWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<void>,
	signal?: AbortSignal
): Promise<void> {
	if (items.length === 0) return;
	const maxWorkers = Math.max(1, Math.min(limit, items.length));
	let nextIndex = 0;
	const runOne = async (): Promise<void> => {
		while (nextIndex < items.length) {
			throwIfAborted(signal, 'Mix check cancelled.');
			const index = nextIndex++;
			await worker(items[index]!);
		}
	};
	await Promise.all(Array.from({ length: maxWorkers }, () => runOne()));
}

const inFlightLoudness = new Map<string, Promise<number>>();

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(abortError('Mix check cancelled.'));
	return new Promise<T>((resolve, reject) => {
		const onAbort = (): void => reject(abortError('Mix check cancelled.'));
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			}
		);
	});
}

/**
 * Measure pre-normalization loudness for any uncached `items` in parallel across the worker pool,
 * deduplicating concurrent in-flight measurements across `loudnessAnalysis`, `checkMix`, and export.
 */
export async function measureClipLoudnessItemsParallel(
	items: ReadonlyArray<{ key: string; entry: MixEntry }>,
	signal?: AbortSignal,
	voiceProfiles?: readonly SerializedVoiceProfile[]
): Promise<Map<string, number>> {
	throwIfAborted(signal, 'Mix check cancelled.');
	seedSerializedVoiceProfiles(voiceProfiles);
	const results = new Map<string, number>();
	const toAwait: Array<{ key: string; promise: Promise<number> }> = [];
	const toMeasure: Array<{ key: string; entry: MixEntry }> = [];
	const seen = new Set<string>();

	for (const item of items) {
		if (seen.has(item.key)) continue;
		seen.add(item.key);
		const cached = getCachedClipLoudness(item.key);
		if (cached !== undefined) {
			results.set(item.key, cached);
			continue;
		}
		const pending = inFlightLoudness.get(item.key);
		if (pending) {
			toAwait.push({ key: item.key, promise: pending });
			continue;
		}
		toMeasure.push(item);
	}

	if (toMeasure.length > 0) {
		const resolvers = new Map<string, PromiseWithResolvers<number>>();
		for (const item of toMeasure) {
			const deferred = Promise.withResolvers<number>();
			deferred.promise.catch(() => undefined);
			resolvers.set(item.key, deferred);
			inFlightLoudness.set(item.key, deferred.promise);
		}

		const workerLimit = mixCheckWorkerLimit();
		const batches = partitionLoudnessBatches(toMeasure, workerLimit);
		const workspaceRoot = getWorkspaceRoot();
		const allMedia = collectReferencedMedia(toMeasure.map((u) => u.entry));
		const clonedProfiles = voiceProfiles ? [...voiceProfiles] : undefined;

		const recordBatch = (measured: ReadonlyArray<{ key: string; lufs: number }>): void => {
			for (const item of measured) {
				setCachedClipLoudness(item.key, item.lufs);
				results.set(item.key, item.lufs);
				resolvers.get(item.key)?.resolve(item.lufs);
				resolvers.delete(item.key);
				inFlightLoudness.delete(item.key);
			}
		};

		try {
			if (!canUseWorkers() || !isTransferableToWorker(allMedia, workspaceRoot)) {
				recordBatch(await measureMixEntriesLoudnessBatch(toMeasure, signal));
			} else {
				await runWithConcurrency(
					batches,
					workerLimit,
					async (batch) => {
						throwIfAborted(signal, 'Mix check cancelled.');
						const slot = acquireWorker();
						if (!slot) {
							recordBatch(await measureMixEntriesLoudnessBatch(batch, signal));
							return;
						}
						const requestId = crypto.randomUUID();
						try {
							const response = await dispatchToWorker<
								Extract<MixCheckWorkerResponse, { type: 'loudness-result' }>
							>(
								slot,
								{
									type: 'measure-loudness',
									requestId,
									workspaceRoot,
									media: collectReferencedMedia(batch.map((b) => b.entry)),
									items: batch,
									voiceProfiles: clonedProfiles
								},
								'loudness-result',
								signal
							);
							recordBatch(response.results);
						} catch (error) {
							if (!isDataCloneError(error)) throw error;
							recordBatch(await measureMixEntriesLoudnessBatch(batch, signal));
						}
					},
					signal
				);
			}
		} catch (error) {
			for (const [key, deferred] of resolvers) {
				inFlightLoudness.delete(key);
				deferred.reject(error);
			}
			throw error;
		} finally {
			for (const [key, deferred] of resolvers) {
				inFlightLoudness.delete(key);
				deferred.reject(abortError('Mix check cancelled.'));
			}
		}
	}

	if (toAwait.length > 0) {
		const awaited = await awaitWithAbort(
			Promise.all(toAwait.map(async ({ key, promise }) => ({ key, lufs: await promise }))),
			signal
		);
		for (const item of awaited) results.set(item.key, item.lufs);
	}

	return results;
}

/**
 * Measure pre-normalization loudness for arbitrary `MixEntry` clips (e.g. background preview
 * analysis) in one bounded parallel worker pass.
 */
export async function measureEntriesLoudnessParallel(
	entries: readonly MixEntry[],
	signal?: AbortSignal,
	voiceProfiles?: readonly SerializedVoiceProfile[]
): Promise<Map<string, number>> {
	const items = entries.map((entry) => ({ key: clipLoudnessCacheKey(entry), entry }));
	return measureClipLoudnessItemsParallel(items, signal, voiceProfiles);
}

/**
 * Resolve any missing `recordingLufs` across `entries`, measuring uncached clips in parallel
 * across the worker pool (or in-thread when Workers are unavailable).
 */
export async function resolveEntriesRecordingLevelsParallel(
	entries: readonly MixEntry[],
	signal?: AbortSignal,
	voiceProfiles?: readonly SerializedVoiceProfile[]
): Promise<MixEntry[]> {
	throwIfAborted(signal, 'Mix check cancelled.');
	const unmeasured = collectUnmeasuredLoudnessEntries(entries);
	if (unmeasured.length === 0) return applyResolvedRecordingLevels(entries);
	const measuredByKey = await measureClipLoudnessItemsParallel(unmeasured, signal, voiceProfiles);
	return applyResolvedRecordingLevels(entries, measuredByKey);
}

/**
 * Measure missed stretches in parallel across the cancellable worker pool (or in-thread fallback).
 */
export async function measureStretchesParallel(
	entries: MixEntry[],
	totalSamples: number,
	missed: readonly StretchBounds[],
	signal?: AbortSignal,
	voiceProfiles?: readonly SerializedVoiceProfile[]
): Promise<Map<number, MixStretchMetrics>> {
	throwIfAborted(signal, 'Mix check cancelled.');
	const results = new Map<number, MixStretchMetrics>();
	if (missed.length === 0) return results;

	const workerLimit = mixCheckWorkerLimit();
	const batches = partitionStretchBatches(missed, workerLimit);
	const workspaceRoot = getWorkspaceRoot();
	const clonedProfiles = voiceProfiles ? [...voiceProfiles] : undefined;

	if (!canUseWorkers() || !isTransferableToWorker(collectReferencedMedia(entries), workspaceRoot)) {
		for (const batch of batches) {
			throwIfAborted(signal, 'Mix check cancelled.');
			const batchEntries = selectEntriesForStretchBatch(
				entries,
				totalSamples,
				batch[0]!.startSample,
				batch[batch.length - 1]!.endSample
			);
			const measured = await measureContiguousStretches(
				batchEntries,
				totalSamples,
				batch,
				signal,
				undefined,
				clonedProfiles,
				true
			);
			for (const item of measured) results.set(item.index, item.metrics);
		}
		return results;
	}

	await runWithConcurrency(
		batches,
		workerLimit,
		async (batch) => {
			throwIfAborted(signal, 'Mix check cancelled.');
			const batchEntries = selectEntriesForStretchBatch(
				entries,
				totalSamples,
				batch[0]!.startSample,
				batch[batch.length - 1]!.endSample
			);
			const slot = acquireWorker();
			if (!slot) {
				const measured = await measureContiguousStretches(
					batchEntries,
					totalSamples,
					batch,
					signal,
					undefined,
					clonedProfiles,
					true
				);
				for (const item of measured) results.set(item.index, item.metrics);
				return;
			}
			const requestId = crypto.randomUUID();
			try {
				const response = await dispatchToWorker<
					Extract<MixCheckWorkerResponse, { type: 'stretches-result' }>
				>(
					slot,
					{
						type: 'measure-stretches',
						requestId,
						workspaceRoot,
						media: collectReferencedMedia(batchEntries),
						entries: batchEntries,
						totalSamples,
						stretches: batch,
						voiceProfiles: clonedProfiles
					},
					'stretches-result',
					signal
				);
				for (const item of response.results) results.set(item.index, item.metrics);
			} catch (error) {
				if (!isDataCloneError(error)) throw error;
				const measured = await measureContiguousStretches(
					batchEntries,
					totalSamples,
					batch,
					signal,
					undefined,
					clonedProfiles,
					true
				);
				for (const item of measured) results.set(item.index, item.metrics);
			}
		},
		signal
	);
	return results;
}
