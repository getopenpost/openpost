import { isAbortError } from '@openpost/editor-shared/abort';
import { configureProfiling } from '#lib/performance/profiling.ts';
import type {
	RenderExportWorkerRequest,
	RenderExportWorkerResponse,
	WorkerAudioStart,
	WorkerImageSequenceRenderStart,
	WorkerRenderStartBase,
	WorkerSequenceBatchFrame,
	WorkerVideoSegmentsStart
} from './render-export-worker.types';
import type { TextFontFace } from '../typography/text-fonts.svelte';
import { SPLICE_FALLBACK_TO_ENCODER, type VideoSegment } from './render-segments';

type WorkerGlobalWithWindow = typeof globalThis & {
	window?: typeof globalThis;
};
// SAFETY: dedicated-worker globalThis accepts the optional compatibility alias declared above.
const workerGlobal = globalThis as WorkerGlobalWithWindow;
if (workerGlobal.window === undefined) {
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: globalThis
	});
}

const activeRequests = new Map<string, AbortController>();
const batchAcks = new Map<string, () => void>();
const segmentEncoders = new Map<string, (segment: VideoSegment) => void>();
let warmupPromise: Promise<void> | null = null;
let registeredFontSignature: string | null = null;

function fontSignature(faces: readonly TextFontFace[]): string {
	let sig = `${faces.length}:`;
	for (const face of faces) {
		const src = face.source instanceof Blob ? `blob:${face.source.size}` : face.source;
		sig += `${face.family}|${face.descriptors.weight ?? ''}|${face.descriptors.style ?? ''}|${src};`;
	}
	return sig;
}

function registerFontsOnce(
	faces: readonly TextFontFace[],
	registerFontFaces: (list: readonly TextFontFace[]) => void
): void {
	if (faces.length === 0) return;
	const sig = fontSignature(faces);
	if (sig === registeredFontSignature) return;
	registeredFontSignature = sig;
	registerFontFaces(faces);
}

async function warmWorker(fonts: readonly TextFontFace[]): Promise<void> {
	try {
		const [{ warmPlanarKernel }, { warmAudioKernel }, { registerFontFaces }] = await Promise.all([
			import('./planar-kernel/kernel'),
			import('../audio/audio-kernel/kernel'),
			import('../typography/text-fonts.svelte'),
			import('./render-export')
		]);
		warmPlanarKernel();
		warmAudioKernel();
		registerFontsOnce(fonts, registerFontFaces);
		try {
			new OffscreenCanvas(16, 16).getContext('2d')?.measureText('Hg');
		} catch {
			// Ignore environments where OffscreenCanvas 2D is unavailable.
		}
	} catch {
		// Warmup errors are non-fatal; any real fault surfaces when `start` runs.
	}
}

function batchKey(requestId: string, batchId: number): string {
	return `${requestId}:${batchId}`;
}

function waitForBatchAck(requestId: string, batchId: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.reject(new DOMException('Export cancelled.', 'AbortError'));
	return new Promise<void>((resolve, reject) => {
		const key = batchKey(requestId, batchId);
		const onAbort = (): void => {
			batchAcks.delete(key);
			reject(new DOMException('Export cancelled.', 'AbortError'));
		};
		batchAcks.set(key, () => {
			signal.removeEventListener('abort', onAbort);
			batchAcks.delete(key);
			resolve();
		});
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

function respond(message: RenderExportWorkerResponse, transfer: Transferable[] = []): void {
	self.postMessage(message, { transfer });
}

function fallbackError(error: Error | string): string {
	const message = error instanceof Error ? error.message : String(error);
	if (
		error instanceof ReferenceError &&
		/\b(document|navigator|HTML\w*Element|AudioContext|OfflineAudioContext)\b/.test(message)
	) {
		return `WORKER_REQUIRES_MAIN_THREAD:dom-dependency:${message}`;
	}
	return message;
}

function respondError(requestId: string, cause: unknown): void {
	const error = cause instanceof Error ? cause : String(cause);
	respond(
		isAbortError(error)
			? { type: 'cancelled', requestId }
			: { type: 'error', requestId, error: fallbackError(error) }
	);
}

async function openMedia(message: WorkerRenderStartBase): Promise<void> {
	const { setWorkspaceRoot } = await import('@openpost/editor-shared/workspace');
	const { mediaPool } = await import('./pool.svelte');
	setWorkspaceRoot(message.workspaceRoot);
	mediaPool.loadAll(message.media);
}

/** Returns whether every font of the project loaded. */
async function openProject(message: WorkerRenderStartBase): Promise<boolean> {
	if (warmupPromise) await warmupPromise;
	await openMedia(message);
	if (message.project.definitions?.length) {
		const [{ prepareDefinitions }, { readDefinitions }] = await Promise.all([
			import('../definitions/runtime'),
			import('../definitions/schema')
		]);
		await prepareDefinitions(readDefinitions(message.project.definitions), {
			skipTiming: message.vettedDefinitions ? new Set(message.vettedDefinitions) : undefined
		});
	}
	const { loadTextFonts, registerFontFaces } = await import('../typography/text-fonts.svelte');
	registerFontsOnce(message.fonts, registerFontFaces);
	return loadTextFonts(message.project);
}

async function renderSequence(
	message: WorkerImageSequenceRenderStart,
	signal: AbortSignal
): Promise<void> {
	const { IMAGE_SEQUENCE_BATCH_SIZE, renderImageSequenceFrames } =
		await import('./image-sequence-export');
	const { requestId } = message;
	let batch: WorkerSequenceBatchFrame[] = [];
	let batchId = 0;
	let totalBytes = 0;
	let frameCount = 0;
	const send = async (): Promise<void> => {
		respond({ type: 'sequence-batch', requestId, batchId, frames: batch });
		await waitForBatchAck(requestId, batchId, signal);
		batchId += 1;
		batch = [];
	};
	for await (const frame of renderImageSequenceFrames(message.project, {
		...message.options,
		signal,
		onProgress: (progress) => respond({ type: 'progress', requestId, progress })
	})) {
		batch.push(frame);
		totalBytes += frame.blob.size;
		frameCount += 1;
		if (batch.length >= IMAGE_SEQUENCE_BATCH_SIZE) await send();
	}
	if (batch.length > 0) await send();
	respond({ type: 'sequence-complete', requestId, frameCount, totalBytes });
}

/** Encode the segments the page asks for, one at a time, until it ends this worker. */
async function serveSegments(
	message: WorkerVideoSegmentsStart,
	fontsLoaded: boolean
): Promise<void> {
	const { TimelineSegmentRenderer } = await import('./render-export');
	const { requestId } = message;
	const controller = new AbortController();
	activeRequests.set(requestId, controller);
	const renderer = new TimelineSegmentRenderer(message.project, message.settings);
	segmentEncoders.set(requestId, (segment) => {
		void renderer
			.encode(segment, () => respond({ type: 'segment-frame', requestId }), controller.signal)
			.then(
				(encoded) =>
					respond(
						{
							type: 'segment-encoded',
							requestId,
							segment: fontsLoaded ? encoded : { ...encoded, fallbackFonts: true }
						},
						encoded.packets.map((packet) => packet.data.buffer)
					),
				(error) => {
					if (error instanceof Error && error.message.startsWith(SPLICE_FALLBACK_TO_ENCODER)) {
						respond({
							type: 'segment-splice-fallback',
							requestId,
							segmentIndex: segment.index
						});
						return;
					}
					respondError(requestId, error);
				}
			);
	});
	respond({ type: 'segment-ready', requestId });
}

/** Mix and encode the sound, one part ahead of what the page has written, until it is done. */
async function encodeAudio({ requestId, job }: WorkerAudioStart): Promise<void> {
	const [{ encodeMixedAudio }, { warmAudioKernel }] = await Promise.all([
		import('./export-audio'),
		import('../audio/audio-kernel/kernel')
	]);
	warmAudioKernel();
	const controller = new AbortController();
	activeRequests.set(requestId, controller);
	let batchId = 0;
	let written = Promise.resolve();
	try {
		for await (const part of encodeMixedAudio(job, controller.signal)) {
			await written;
			written = waitForBatchAck(requestId, batchId, controller.signal);
			respond(
				{ type: 'audio-part', requestId, batchId, part },
				part.packets.map((packet) => packet.data.buffer)
			);
			batchId += 1;
		}
		await written;
		respond({ type: 'audio-complete', requestId });
	} finally {
		activeRequests.delete(requestId);
	}
}

async function closeProject(requestId: string): Promise<void> {
	for (const key of batchAcks.keys()) {
		if (key.startsWith(`${requestId}:`)) batchAcks.delete(key);
	}
	try {
		const { setWorkspaceRoot } = await import('@openpost/editor-shared/workspace');
		const { mediaPool } = await import('./pool.svelte');
		mediaPool.clear();
		setWorkspaceRoot(null);
	} catch {
		// A failed module load left no worker-owned workspace state to clear.
	}
}

self.onmessage = async (event: MessageEvent<RenderExportWorkerRequest>) => {
	const message = event.data;
	if (message && message.type === 'warmup') {
		warmupPromise = warmWorker(message.fonts);
		return;
	}
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Worker messages cross a structured-clone boundary.
	if (!message || typeof message.requestId !== 'string') return;
	if (message.type === 'batch-ack') {
		if (!Number.isSafeInteger(message.batchId)) return;
		const acknowledge = batchAcks.get(batchKey(message.requestId, message.batchId));
		// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate the callback selected by a worker message before calling it.
		if (typeof acknowledge === 'function') acknowledge();
		return;
	}
	if (message.type === 'encode-segment') {
		segmentEncoders.get(message.requestId)?.(message.segment);
		return;
	}
	if (message.type === 'cancel') {
		activeRequests.get(message.requestId)?.abort();
		return;
	}
	if (message.type === 'probe-hardware') {
		void import('./hardware-export-probe')
			.then(({ runHardwareProbeInCurrentThread }) => runHardwareProbeInCurrentThread(message.input))
			.then(
				(capabilities) =>
					respond({
						type: 'hardware-probe-result',
						requestId: message.requestId,
						capabilities
					}),
				(error) => respondError(message.requestId, error)
			);
		return;
	}
	if (message.type !== 'start') return;

	configureProfiling({ enabled: message.profiling === true });
	if (message.mode === 'video-segments') {
		try {
			await serveSegments(message, await openProject(message));
		} catch (error) {
			respondError(message.requestId, error);
		}
		return;
	}
	if (message.mode === 'audio') {
		try {
			await openMedia(message);
			await encodeAudio(message);
		} catch (error) {
			respondError(message.requestId, error);
		}
		return;
	}
	const controller = new AbortController();
	activeRequests.set(message.requestId, controller);
	try {
		await openProject(message);
		await renderSequence(message, controller.signal);
	} catch (error) {
		respondError(message.requestId, error);
	} finally {
		activeRequests.delete(message.requestId);
		await closeProject(message.requestId);
	}
};

export {};
