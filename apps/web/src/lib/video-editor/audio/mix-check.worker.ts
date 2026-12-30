/**
 * Dedicated cancellable Web Worker for parallel audio mix measurement and
 * clip pre-normalization loudness analysis. Holds zero whole-file PCM; returns
 * only compact per-stretch metrics (~1.5 KB per 15 s stretch).
 */
import { isAbortError } from '@openpost/editor-shared/abort';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { MixEntry } from '../media/render-plan';
import type { SerializedVoiceProfile } from './bounded-audio-mixer';
import type { MixStretchMetrics, StretchBounds } from './mix-check-cache';

type WorkerGlobalWithWindow = typeof globalThis & { window?: typeof globalThis };
// SAFETY: dedicated-worker globalThis accepts the optional compatibility alias declared above.
const workerGlobal = globalThis as WorkerGlobalWithWindow;
if (workerGlobal.window === undefined) {
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: globalThis
	});
}

export type MixCheckWorkerRequest =
	| {
			type: 'measure-loudness';
			requestId: string;
			workspaceRoot: FileSystemDirectoryHandle | null;
			media: MediaMetadata[];
			items: Array<{ key: string; entry: MixEntry }>;
			voiceProfiles?: SerializedVoiceProfile[];
	  }
	| {
			type: 'measure-stretches';
			requestId: string;
			workspaceRoot: FileSystemDirectoryHandle | null;
			media: MediaMetadata[];
			entries: MixEntry[];
			totalSamples: number;
			stretches: StretchBounds[];
			voiceProfiles?: SerializedVoiceProfile[];
	  }
	| {
			type: 'cancel';
			requestId: string;
	  };

export type MixCheckWorkerResponse =
	| {
			type: 'loudness-result';
			requestId: string;
			results: Array<{ key: string; lufs: number }>;
	  }
	| {
			type: 'stretches-result';
			requestId: string;
			results: Array<{ index: number; metrics: MixStretchMetrics }>;
	  }
	| {
			type: 'cancelled';
			requestId: string;
	  }
	| {
			type: 'error';
			requestId: string;
			error: string;
	  };

const activeRequests = new Map<string, AbortController>();
let kernelWarmed = false;
let sharedInputs: import('./mix-sources').SharedInputCache | null = null;
let inputIdleTimer: ReturnType<typeof setTimeout> | null = null;
const WORKER_INPUT_IDLE_MS = 25_000;

function touchInputCache(): void {
	if (inputIdleTimer !== null) {
		clearTimeout(inputIdleTimer);
		inputIdleTimer = null;
	}
}

function scheduleInputCacheDispose(): void {
	if (activeRequests.size > 0 || !sharedInputs) return;
	touchInputCache();
	inputIdleTimer = setTimeout(() => {
		inputIdleTimer = null;
		if (activeRequests.size === 0 && sharedInputs) {
			void sharedInputs.disposeAll();
		}
	}, WORKER_INPUT_IDLE_MS);
}

async function prepareEnvironment(
	workspaceRoot: FileSystemDirectoryHandle | null,
	media: MediaMetadata[]
): Promise<import('./mix-sources').SharedInputCache> {
	touchInputCache();
	if (!kernelWarmed) {
		kernelWarmed = true;
		const { warmAudioKernel } = await import('./audio-kernel/kernel');
		warmAudioKernel();
	}
	const [{ setWorkspaceRoot }, { mediaPool }, { SharedInputCache }] = await Promise.all([
		import('@openpost/editor-shared/workspace'),
		import('../media/pool.svelte'),
		import('./mix-sources')
	]);
	setWorkspaceRoot(workspaceRoot);
	mediaPool.loadAll(media);
	sharedInputs ??= new SharedInputCache();
	return sharedInputs;
}

function respond(message: MixCheckWorkerResponse, transfer: Transferable[] = []): void {
	self.postMessage(message, { transfer });
}

self.onmessage = async (event: MessageEvent<MixCheckWorkerRequest>) => {
	const message = event.data;
	if (!message || typeof message.requestId !== 'string') return;
	if (message.type === 'cancel') {
		activeRequests.get(message.requestId)?.abort();
		return;
	}

	const controller = new AbortController();
	activeRequests.set(message.requestId, controller);
	try {
		const inputCache = await prepareEnvironment(message.workspaceRoot, message.media);
		if (message.type === 'measure-loudness') {
			const { measureMixEntriesLoudnessBatch, seedSerializedVoiceProfiles } =
				await import('./bounded-audio-mixer');
			seedSerializedVoiceProfiles(message.voiceProfiles);
			const results = await measureMixEntriesLoudnessBatch(
				message.items,
				controller.signal,
				inputCache
			);
			respond({ type: 'loudness-result', requestId: message.requestId, results });
			return;
		}
		if (message.type === 'measure-stretches') {
			const { measureContiguousStretches } = await import('./mix-check-cache');
			const results = await measureContiguousStretches(
				message.entries,
				message.totalSamples,
				message.stretches,
				controller.signal,
				inputCache,
				message.voiceProfiles,
				true
			);
			const transfers: Transferable[] = [];
			for (const item of results) {
				transfers.push(item.metrics.stepEnergy.buffer, item.metrics.roomBlocks.buffer);
			}
			respond({ type: 'stretches-result', requestId: message.requestId, results }, transfers);
		}
	} catch (error) {
		if (isAbortError(error) || controller.signal.aborted) {
			respond({ type: 'cancelled', requestId: message.requestId });
		} else {
			respond({
				type: 'error',
				requestId: message.requestId,
				error: error instanceof Error ? error.message : String(error)
			});
		}
	} finally {
		activeRequests.delete(message.requestId);
		scheduleInputCacheDispose();
	}
};

export {};
