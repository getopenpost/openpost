/**
 * One cache API over the storage backends local models use: Cache Storage buckets
 * (transformers.js and `model-files.ts`) and the ACE-Step asset store. Editor settings > Models
 * reads and removes models only through this module, with entries from `model-manifest.ts`.
 */
import { aceStepMusicService, inspectMusicGenerationSupport } from './music/ace-step-service';
import {
	LOCAL_MODELS,
	ONNX_MODEL_CACHE_NAME,
	TRANSFORMERS_CACHE_NAME,
	type LocalModelEntry
} from './model-manifest';
import { unloadLocalAiRuntime } from './runtime-registry';

export interface LocalModelCacheSummary {
	entry: LocalModelEntry;
	supported: boolean;
	downloaded: boolean;
	entryCount: number;
	totalBytes: number;
	sizeStatus: 'exact' | 'partial' | 'unavailable';
	inspectionState: 'ready' | 'timed-out' | 'error';
}

/** Storage of models the editor no longer offers, removed when Models is opened. */
const RETIRED_OPFS_DIRECTORIES = ['nano-reader-browser-model-store'] as const;
const RETIRED_CACHE_ENTRIES = [
	{
		cacheName: ONNX_MODEL_CACHE_NAME,
		fragments: ['/parakeet-tdt-0.6b-v3-smoothquant-onnx/', '/parakeet-tdt-0.6b-v3-optimized-onnx/']
	},
	{ cacheName: TRANSFORMERS_CACHE_NAME, fragments: ['/onnx-community/whisper-tiny_timestamped/'] },
	// CLAP scored filler words for the old cleanup dialog; fillers now come from the transcript.
	{ cacheName: TRANSFORMERS_CACHE_NAME, fragments: ['/xenova/clap-htsat-unfused/'] }
] as const;

const OPERATION_TIMEOUT_MS = 1500;
const MATCH_TIMEOUT_MS = 150;

function cacheStorage(): CacheStorage | null {
	if (!('caches' in globalThis)) return null;
	try {
		return globalThis.caches;
	} catch {
		return null;
	}
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs = OPERATION_TIMEOUT_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((_, reject) => {
				timer = setTimeout(() => reject(new Error('Model cache inspection timed out')), timeoutMs);
			})
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function matches(fragments: readonly string[], request: Request): boolean {
	const url = request.url.toLowerCase();
	return fragments.some((fragment) => url.includes(fragment));
}

function unavailable(
	entry: LocalModelEntry,
	state: LocalModelCacheSummary['inspectionState'],
	supported = true
): LocalModelCacheSummary {
	return {
		entry,
		supported,
		downloaded: false,
		entryCount: 0,
		totalBytes: 0,
		sizeStatus: 'unavailable',
		inspectionState: state
	};
}

async function cachedRequests(
	cacheName: string,
	fragments: readonly string[]
): Promise<{ cache: Cache; requests: Request[] } | null> {
	const storage = cacheStorage();
	if (!storage) return null;
	const names = await withTimeout(storage.keys());
	if (!names.includes(cacheName)) return null;
	const cache = await withTimeout(storage.open(cacheName));
	const requests = (await withTimeout(cache.keys())).filter((request) =>
		matches(fragments, request)
	);
	return { cache, requests };
}

export async function inspectLocalModelCache(
	entry: LocalModelEntry
): Promise<LocalModelCacheSummary> {
	const storage = entry.storage;
	if (storage.kind === 'ace-step') {
		try {
			const [support, inventory] = await Promise.all([
				inspectMusicGenerationSupport(),
				aceStepMusicService.inspectCache()
			]);
			return {
				entry,
				supported: support.supported,
				downloaded: inventory.storedBytes > 0,
				entryCount: inventory.models.reduce(
					(sum, model) => sum + model.assets.filter((asset) => asset.cached).length,
					0
				),
				totalBytes: inventory.storedBytes,
				sizeStatus: 'exact',
				inspectionState: 'ready'
			};
		} catch {
			return unavailable(entry, 'error');
		}
	}
	if (!cacheStorage()) return unavailable(entry, 'error', false);
	try {
		const found = await cachedRequests(storage.cacheName, storage.matchPathFragments);
		if (!found || found.requests.length === 0) return unavailable(entry, 'ready');
		const sizes = await Promise.allSettled(
			found.requests.map(async (request) => {
				const response = await withTimeout(found.cache.match(request), MATCH_TIMEOUT_MS);
				const raw = response?.headers.get('content-length');
				const size = raw ? Number(raw) : Number.NaN;
				return Number.isFinite(size) && size >= 0 ? size : null;
			})
		);
		let totalBytes = 0;
		let measured = 0;
		for (const result of sizes) {
			if (result.status === 'fulfilled' && result.value !== null) {
				totalBytes += result.value;
				measured += 1;
			}
		}
		return {
			entry,
			supported: true,
			downloaded: true,
			entryCount: found.requests.length,
			totalBytes,
			sizeStatus:
				measured === 0 ? 'unavailable' : measured === found.requests.length ? 'exact' : 'partial',
			inspectionState: 'ready'
		};
	} catch (error) {
		return unavailable(
			entry,
			error instanceof Error && error.message.includes('timed out') ? 'timed-out' : 'error'
		);
	}
}

export function inspectAllLocalModelCaches(): Promise<LocalModelCacheSummary[]> {
	void removeRetiredModelStorage();
	return Promise.all(LOCAL_MODELS.map(inspectLocalModelCache));
}

const clearOperations = new Map<string, Promise<boolean>>();

async function performClearLocalModelCache(entry: LocalModelEntry): Promise<boolean> {
	const storage = entry.storage;
	if (storage.kind === 'ace-step') return aceStepMusicService.clearCache();
	await unloadLocalAiRuntime(entry.runtimeId);
	const found = await cachedRequests(storage.cacheName, storage.matchPathFragments);
	if (!found) return false;
	const removed = await Promise.allSettled(
		found.requests.map((request) => withTimeout(found.cache.delete(request), MATCH_TIMEOUT_MS))
	);
	const failures = removed.filter(
		(result): result is PromiseRejectedResult => result.status === 'rejected'
	);
	if (failures.length > 0) {
		throw new AggregateError(
			failures.map((failure) => failure.reason),
			`Failed to remove ${failures.length} local model cache entries`
		);
	}
	return removed.some((result) => result.status === 'fulfilled' && result.value);
}

/** Remove one model's files. Concurrent calls for the same model share one removal. */
export function clearLocalModelCache(entry: LocalModelEntry): Promise<boolean> {
	const existing = clearOperations.get(entry.id);
	if (existing) return existing;
	const operation = performClearLocalModelCache(entry).finally(() => {
		if (clearOperations.get(entry.id) === operation) clearOperations.delete(entry.id);
	});
	clearOperations.set(entry.id, operation);
	return operation;
}

/** Free the space held by models from earlier versions that no feature can use any more. */
async function removeRetiredModelStorage(): Promise<void> {
	for (const retired of RETIRED_CACHE_ENTRIES) {
		const found = await cachedRequests(retired.cacheName, retired.fragments).catch(() => null);
		await Promise.allSettled(found?.requests.map((request) => found.cache.delete(request)) ?? []);
	}
	try {
		const root = await navigator.storage?.getDirectory?.();
		if (!root) return;
		for (const name of RETIRED_OPFS_DIRECTORIES) {
			await root.removeEntry(name, { recursive: true }).catch(() => undefined);
		}
	} catch {
		// Blocked site storage holds nothing to free.
	}
}
