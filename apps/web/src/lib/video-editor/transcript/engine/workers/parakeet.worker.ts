import {
	PARAKEET_MODEL_BASE,
	PARAKEET_FILES,
	PARAKEET_FILE_BYTES,
	selectParakeetBackend
} from '../parakeet-model';
import {
	ONNX_MODEL_CACHE_NAME,
	transcriptionDownloadBytes
} from '../../../local-ai/model-manifest';
import type {
	EngineTranscriptWord,
	PCMChunk,
	TranscriptionWorkerMessage
} from '@openpost/editor-shared/transcript';
import { getChunkStartProgress, transcribingProgressEvent } from '../lib/chunk-progress';
import { RecentWordFilter } from '../pcm-transcription-queue';
import {
	ParakeetGreedyDecoder,
	transposeEncoderItem,
	type DisposableTensor,
	type ParakeetVocab
} from '../lib/parakeet-decode';
import { postMain } from './transcription-worker';
import { fetchOnnxModelBytes, fetchOnnxModelText } from '../../../local-ai/model-files';

// Parakeet Ultra (Moondream / NVIDIA, CC BY 4.0) on-device ASR.
// nemo128 log-mel preprocessor -> WebGPU FastConformer encoder -> overlapped pool of
// lightweight WASM decoder workers -> chronological reorder + overlap dedupe.

const logger = console;

const HF_BASE = PARAKEET_MODEL_BASE;
const {
	encoderFp16: ENCODER_FP16,
	encoderInt8: ENCODER_INT8,
	decoder: DECODER_INT8,
	preprocessor: PREPROCESSOR,
	vocabulary: VOCAB_FILE
} = PARAKEET_FILES;

/** Fetch only the tensors greedy TDT decode reads, skipping TopK and LogSumExp outputs. */
const DECODER_FETCHES = ['outputs', 'output_states_1', 'output_states_2'] as const;
const MODEL_FETCH_RETRY_DELAYS_MS = [0, 500] as const;

const ESTIMATED_BYTES = {
	webgpu: transcriptionDownloadBytes('parakeet-tdt-v3', 'hybrid', 'webgpu'),
	wasm: transcriptionDownloadBytes('parakeet-tdt-v3', 'hybrid', 'wasm')
};
const APPROX_FILE_BYTES_BY_NAME = new Map(Object.entries(PARAKEET_FILE_BYTES));

type OrtModule = typeof import('onnxruntime-web');
type OrtTensor = InstanceType<OrtModule['Tensor']> & { dispose?: () => void };
type OrtSession = Awaited<ReturnType<OrtModule['InferenceSession']['create']>> & {
	run(
		feeds: Record<string, OrtTensor>,
		fetches?: readonly string[]
	): Promise<Record<string, OrtTensor>>;
};

type ParakeetControlMessage = TranscriptionWorkerMessage | { type: 'cancel' };
type DecoderWorkerResponse =
	| { type: 'ready' }
	| { type: 'decoded'; id: number; words: EngineTranscriptWord[]; steps: number; ms: number }
	| { type: 'error'; id?: number; message: string };

interface DecoderSlot {
	worker: Worker;
	busy: boolean;
}

interface PendingDecode {
	generation: number;
	seq: number;
	chunk: PCMChunk;
	transposed: Float32Array;
	D: number;
	frames: number;
}

let ortPromise: Promise<OrtModule> | null = null;
let wasmDecoderUrlPromise: Promise<string | undefined> | null = null;
let preproc: OrtSession | null = null;
let encoder: OrtSession | null = null;
let fallbackDecoder: OrtSession | null = null;
let fallbackGreedy: ParakeetGreedyDecoder<DisposableTensor> | null = null;
let decoderPool: DecoderSlot[] = [];
let vocab: ParakeetVocab | null = null;
let activeBackend: 'webgpu' | 'wasm' = 'wasm';

// Job & overlapped pipeline state.
let port: MessagePort | undefined;
let ready = false;
let paused = false;
let initialization = Promise.resolve();
let jobGeneration = 0;
let nextSeq = 0;
let nextEmitSeq = 0;
let inFlightChunks = 0;
let encoderBusy = false;
let nextDecodeId = 1;
const pendingChunks: Array<{ seq: number; chunk: PCMChunk }> = [];
const decodeQueue: PendingDecode[] = [];
const inflightDecodes = new Map<
	number,
	{ slot: DecoderSlot; generation: number; seq: number; chunk: PCMChunk }
>();
const completedBySeq = new Map<number, { chunk: PCMChunk; words: EngineTranscriptWord[] }>();
const recentWords = new RecentWordFilter();

function reportError(message: string): void {
	postMain({ type: 'error', message });
}

function reportDepth(): void {
	port?.postMessage(pendingChunks.length + inFlightChunks);
}

self.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
	reportError(
		event.reason instanceof Error
			? `${event.reason.name}: ${event.reason.message}`
			: String(event.reason)
	);
	event.preventDefault();
});
self.addEventListener('error', (event: ErrorEvent) => {
	reportError(
		event.message || (event.error instanceof Error ? event.error.message : 'Worker error')
	);
});

function getOrt(): Promise<OrtModule> {
	if (!ortPromise) {
		ortPromise = import('onnxruntime-web').then((module) => {
			module.env.wasm.numThreads = 1;
			return module;
		});
	}
	return ortPromise;
}

function getWasmDecoderUrl(): Promise<string | undefined> {
	if (!wasmDecoderUrlPromise) {
		wasmDecoderUrlPromise = import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url')
			.then((mod) => mod.default)
			.catch(() => undefined);
	}
	return wasmDecoderUrlPromise;
}

async function openModelCache(): Promise<Cache | null> {
	if (!('caches' in globalThis)) return null;
	try {
		return await caches.open(ONNX_MODEL_CACHE_NAME);
	} catch {
		return null;
	}
}

function canRetryStatus(status: number): boolean {
	return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function streamSingleBuffer(
	response: Response,
	onBytes: (received: number, total: number, fromCache: boolean) => void,
	fromCache: boolean
): Promise<Uint8Array> {
	const total = Number(response.headers.get('content-length')) || 0;
	if (!response.body) {
		const buf = new Uint8Array(await response.arrayBuffer());
		onBytes(buf.byteLength, total || buf.byteLength, fromCache);
		return buf;
	}
	const reader = response.body.getReader();
	if (total > 0) {
		const out = new Uint8Array(total);
		let offset = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (offset + value.byteLength <= out.byteLength) {
				out.set(value, offset);
				offset += value.byteLength;
			} else {
				const grown = new Uint8Array(offset + value.byteLength);
				grown.set(out.subarray(0, offset), 0);
				grown.set(value, offset);
				offset += value.byteLength;
				onBytes(offset, offset, fromCache);
				return grown;
			}
			onBytes(offset, total, fromCache);
		}
		return offset === total ? out : out.subarray(0, offset);
	}
	const chunks: Uint8Array[] = [];
	let received = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		received += value.byteLength;
		onBytes(received, total, fromCache);
	}
	const merged = new Uint8Array(received);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged;
}

type ModelSourceHandle = { source: string | Uint8Array | null; release: () => void };

async function acquireLargeModelSource(
	url: string,
	onBytes: (received: number, total: number, fromCache: boolean) => void
): Promise<ModelSourceHandle> {
	const cache = await openModelCache();
	const cached = await cache?.match(url).catch(() => undefined);
	if (cached) {
		const blob = await cached.blob();
		onBytes(blob.size, blob.size, true);
		const blobUrl = URL.createObjectURL(blob);
		const handle: ModelSourceHandle = {
			source: blobUrl,
			release: () => {
				URL.revokeObjectURL(blobUrl);
				handle.source = null;
			}
		};
		return handle;
	}

	let lastError: unknown;
	let downloaded: { bytes: Uint8Array; contentType: string } | null = null;
	for (let attempt = 0; attempt <= MODEL_FETCH_RETRY_DELAYS_MS.length; attempt += 1) {
		try {
			const response = await fetch(url);
			if (!response.ok) {
				const err = new Error(
					`Failed to fetch ${new URL(url).pathname.split('/').at(-1) ?? 'model asset'} (${response.status})`
				);
				if (!canRetryStatus(response.status)) throw err;
				throw err;
			}
			downloaded = {
				bytes: await streamSingleBuffer(response, onBytes, false),
				contentType: response.headers.get('content-type') ?? 'application/octet-stream'
			};
			break;
		} catch (error) {
			lastError = error;
			const delay = MODEL_FETCH_RETRY_DELAYS_MS[attempt];
			if (delay === undefined) break;
			if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
	if (!downloaded) {
		const detail = lastError instanceof Error ? lastError.message : String(lastError);
		throw new Error(`Model download failed: ${detail}`, { cause: lastError });
	}
	if (cache) {
		// SAFETY: Copy slice to standalone ArrayBuffer for Cache Storage persistence.
		const body = downloaded.bytes.buffer.slice(
			downloaded.bytes.byteOffset,
			downloaded.bytes.byteOffset + downloaded.bytes.byteLength
		) as ArrayBuffer;
		const stored = await cache
			.put(
				url,
				new Response(body, {
					headers: {
						'content-type': downloaded.contentType,
						'content-length': String(downloaded.bytes.byteLength)
					}
				})
			)
			.then(() => true)
			.catch(() => false);
		if (stored) {
			const reread = await cache.match(url).catch(() => undefined);
			if (reread) {
				const blob = await reread.blob();
				downloaded = null;
				const blobUrl = URL.createObjectURL(blob);
				const handle: ModelSourceHandle = {
					source: blobUrl,
					release: () => {
						URL.revokeObjectURL(blobUrl);
						handle.source = null;
					}
				};
				return handle;
			}
		}
	}
	const handle: ModelSourceHandle = {
		source: downloaded.bytes,
		release: () => {
			handle.source = null;
		}
	};
	return handle;
}

async function loadVocab(): Promise<ParakeetVocab> {
	const text = await fetchOnnxModelText(`${HF_BASE}/${VOCAB_FILE}`);
	const idToToken = new Map<number, string>();
	let blankIdx = -1;
	for (const rawLine of text.split('\n')) {
		const line = rawLine.replace(/\r$/, '');
		if (!line) continue;
		const sep = line.lastIndexOf(' ');
		if (sep < 0) continue;
		const token = line.slice(0, sep);
		const id = Number(line.slice(sep + 1));
		if (!Number.isFinite(id)) continue;
		idToToken.set(id, token.replace(/▁/g, ' '));
		if (token === '<blk>') blankIdx = id;
	}
	if (blankIdx < 0) throw new Error('Parakeet vocab is missing the <blk> token');
	return { idToToken, vocabSize: idToToken.size, blankIdx };
}

function sessionOptions(backend: 'webgpu' | 'wasm') {
	return {
		executionProviders: [backend],
		graphOptimizationLevel: 'all' as const
	};
}

class DownloadProgress {
	private readonly totals = new Map<string, number>();
	private readonly loaded = new Map<string, number>();
	private sawNetwork = false;

	constructor(
		files: string[],
		private readonly restarted = false
	) {
		for (const file of files) {
			this.totals.set(file, APPROX_FILE_BYTES_BY_NAME.get(file) ?? 0);
			this.loaded.set(file, 0);
		}
	}

	track(file: string): (received: number, total: number, fromCache: boolean) => void {
		return (received, total, fromCache) => {
			if (!fromCache) this.sawNetwork = true;
			if (total > 0) this.totals.set(file, total);
			this.loaded.set(file, received);

			let receivedBytes = 0;
			let totalBytes = 0;
			for (const [name, fileTotal] of this.totals) {
				totalBytes += fileTotal;
				receivedBytes += this.loaded.get(name) ?? 0;
			}

			postMain({
				type: 'progress',
				event: {
					stage: 'downloading',
					progress: totalBytes > 0 ? Math.min(receivedBytes / totalBytes, 1) : 0,
					receivedBytes,
					totalBytes,
					fromCache: !this.sawNetwork,
					...(this.restarted && { restarted: true })
				}
			});
		};
	}
}

async function initDecoderPool(
	decoderBytes: ArrayBuffer,
	loadedVocab: ParakeetVocab
): Promise<void> {
	if (decoderPool.length > 0 || typeof Worker === 'undefined') return;
	const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
	const count = Math.max(2, Math.min(4, Math.floor(cores / 2)));
	const wasmUrl = await getWasmDecoderUrl();
	const vocabEntries = [...loadedVocab.idToToken.entries()];
	const created: DecoderSlot[] = [];
	try {
		await Promise.all(
			Array.from({ length: count }, async () => {
				const worker = new Worker(new URL('./parakeet-decoder.worker.ts', import.meta.url), {
					type: 'module'
				});
				const slot: DecoderSlot = { worker, busy: false };
				created.push(slot);
				await new Promise<void>((resolve, reject) => {
					const onMsg = (event: MessageEvent<DecoderWorkerResponse>) => {
						const msg = event.data;
						if (msg.type === 'ready') {
							worker.removeEventListener('message', onMsg);
							worker.removeEventListener('error', onErr);
							resolve();
						} else if (msg.type === 'error') {
							worker.removeEventListener('message', onMsg);
							worker.removeEventListener('error', onErr);
							reject(new Error(msg.message));
						}
					};
					const onErr = (err: ErrorEvent) => {
						worker.removeEventListener('message', onMsg);
						worker.removeEventListener('error', onErr);
						reject(new Error(err.message || 'Decoder worker init failed'));
					};
					worker.addEventListener('message', onMsg);
					worker.addEventListener('error', onErr);
					const copy = decoderBytes.slice(0);
					worker.postMessage(
						{
							type: 'init',
							decoderBytes: copy,
							vocabEntries,
							vocabSize: loadedVocab.vocabSize,
							blankIdx: loadedVocab.blankIdx,
							wasmUrl
						},
						[copy]
					);
				});
				worker.onmessage = (event: MessageEvent<DecoderWorkerResponse>) =>
					handleDecoderMessage(slot, event.data);
				worker.onerror = (event: ErrorEvent) =>
					handleDecoderCrash(slot, event.message || 'Parakeet decoder worker crashed');
			})
		);
		decoderPool = created;
	} catch (error) {
		logger.warn(
			`Parallel decoder pool unavailable, falling back to in-worker decoder: ${error instanceof Error ? error.message : String(error)}`
		);
		for (const slot of created) slot.worker.terminate();
		decoderPool = [];
	}
}

async function initPipeline(): Promise<void> {
	if (!encoder || (decoderPool.length === 0 && !fallbackGreedy)) {
		await loadModel();
	}
	postMain({
		type: 'runtime',
		info: { backend: activeBackend, estimatedBytes: ESTIMATED_BYTES[activeBackend] }
	});
}

async function loadModel(): Promise<void> {
	postMain({ type: 'progress', event: { stage: 'downloading', progress: 0 } });
	const [ort, loadedVocab, preferredBackend] = await Promise.all([
		getOrt(),
		loadVocab(),
		selectParakeetBackend()
	]);
	vocab = loadedVocab;

	const webgpuAvailable = preferredBackend === 'webgpu';
	const encoderFile = webgpuAvailable ? ENCODER_FP16 : ENCODER_INT8;

	const download = new DownloadProgress([PREPROCESSOR, encoderFile, DECODER_INT8]);
	const preprocBytes = await fetchOnnxModelBytes(
		`${HF_BASE}/${PREPROCESSOR}`,
		download.track(PREPROCESSOR)
	);
	const encoderHandle = await acquireLargeModelSource(
		`${HF_BASE}/${encoderFile}`,
		download.track(encoderFile)
	);
	const decoderBytes = await fetchOnnxModelBytes(
		`${HF_BASE}/${DECODER_INT8}`,
		download.track(DECODER_INT8)
	);

	postMain({ type: 'progress', event: { stage: 'preparing', progress: 0 } });

	const decoderPoolInit = initDecoderPool(decoderBytes, loadedVocab);

	// SAFETY: ORT InferenceSession supports 2-arg run(feeds, fetches) at runtime.
	preproc = (await ort.InferenceSession.create(
		new Uint8Array(preprocBytes),
		sessionOptions('wasm')
	)) as OrtSession;

	let encoderBackend: 'webgpu' | 'wasm' = 'wasm';
	try {
		if (webgpuAvailable) {
			try {
				// SAFETY: ORT InferenceSession accepts Blob URLs and supports 2-arg run at runtime.
				encoder = (await ort.InferenceSession.create(
					encoderHandle.source!,
					sessionOptions('webgpu')
				)) as OrtSession;
				encoderBackend = 'webgpu';
			} catch (error) {
				logger.warn(
					`WebGPU encoder init failed, falling back to WASM int8: ${error instanceof Error ? error.message : String(error)}`
				);
				encoder = null;
			}
		} else {
			// SAFETY: ORT InferenceSession accepts Blob URLs and supports 2-arg run at runtime.
			encoder = (await ort.InferenceSession.create(
				encoderHandle.source!,
				sessionOptions('wasm')
			)) as OrtSession;
			encoderBackend = 'wasm';
		}
	} finally {
		encoderHandle.release();
	}

	if (!encoder && webgpuAvailable) {
		const fallbackDownload = new DownloadProgress([ENCODER_INT8], true);
		const fallbackHandle = await acquireLargeModelSource(
			`${HF_BASE}/${ENCODER_INT8}`,
			fallbackDownload.track(ENCODER_INT8)
		);
		postMain({ type: 'progress', event: { stage: 'preparing', progress: 0 } });
		try {
			// SAFETY: ORT InferenceSession accepts Blob URLs and supports 2-arg run at runtime.
			encoder = (await ort.InferenceSession.create(
				fallbackHandle.source!,
				sessionOptions('wasm')
			)) as OrtSession;
			encoderBackend = 'wasm';
		} finally {
			fallbackHandle.release();
		}
	}

	await decoderPoolInit;
	if (decoderPool.length === 0) {
		// SAFETY: ORT InferenceSession supports 2-arg run(feeds, fetches) at runtime.
		fallbackDecoder = (await ort.InferenceSession.create(
			new Uint8Array(decoderBytes),
			sessionOptions('wasm')
		)) as OrtSession;
		fallbackGreedy = new ParakeetGreedyDecoder<DisposableTensor>({
			createFloat32(data, dims) {
				// SAFETY: ORT Tensor matches DisposableTensor contract at runtime.
				return new ort.Tensor('float32', data, dims) as unknown as DisposableTensor;
			},
			createInt32(data, dims) {
				// SAFETY: Narrow local onnxruntime-web.d.ts omits int32 constructor overload.
				const tensor: unknown = Reflect.construct(ort.Tensor, [data, dims]);
				if (!(tensor instanceof ort.Tensor)) {
					throw new Error('ORT failed to construct an int32 tensor.');
				}
				return tensor as unknown as DisposableTensor;
			},
			async runStep(feeds) {
				if (!fallbackDecoder) throw new Error('Parakeet decoder is not ready');
				// SAFETY: Fetches skip unused TopK and LogSumExp subgraphs.
				const out = await fallbackDecoder.run(
					feeds as unknown as Record<string, OrtTensor>,
					DECODER_FETCHES
				);
				return {
					outputs: out.outputs! as unknown as DisposableTensor,
					output_states_1: out.output_states_1! as unknown as DisposableTensor,
					output_states_2: out.output_states_2! as unknown as DisposableTensor
				};
			}
		});
	}

	activeBackend = encoderBackend;
}

function resetJobState(): void {
	jobGeneration += 1;
	pendingChunks.length = 0;
	decodeQueue.length = 0;
	completedBySeq.clear();
	nextSeq = 0;
	nextEmitSeq = 0;
	inFlightChunks = 0;
	paused = false;
	recentWords.reset();
}

function completeChunk(
	generation: number,
	seq: number,
	chunk: PCMChunk,
	words: EngineTranscriptWord[]
): void {
	if (generation !== jobGeneration) return;
	inFlightChunks = Math.max(0, inFlightChunks - 1);
	reportDepth();
	completedBySeq.set(seq, { chunk, words });

	while (completedBySeq.has(nextEmitSeq)) {
		const item = completedBySeq.get(nextEmitSeq)!;
		completedBySeq.delete(nextEmitSeq);
		nextEmitSeq += 1;
		if (item.chunk.samples.length > 0) {
			const accepted = recentWords.accept(item.words);
			const first = accepted[0];
			const last = accepted.at(-1);
			if (first && last) {
				postMain({
					type: 'segment',
					segment: {
						text: accepted
							.map((word) => word.text)
							.join(' ')
							.trim(),
						start: first.start,
						end: last.end,
						words: accepted
					}
				});
			}
		}
		postMain({ type: 'progress', event: transcribingProgressEvent(item.chunk) });
		if (item.chunk.final) {
			postMain({ type: 'done' });
		}
	}
	schedulePipeline();
}

function handleDecoderMessage(slot: DecoderSlot, msg: DecoderWorkerResponse): void {
	if (msg.type === 'ready') return;
	if (msg.type === 'error') {
		slot.busy = false;
		const inflight = msg.id !== undefined ? inflightDecodes.get(msg.id) : undefined;
		if (msg.id !== undefined) inflightDecodes.delete(msg.id);
		if (!inflight || inflight.generation === jobGeneration) reportError(msg.message);
		dispatchDecoders();
		schedulePipeline();
		return;
	}
	if (msg.type === 'decoded') {
		slot.busy = false;
		const inflight = inflightDecodes.get(msg.id);
		inflightDecodes.delete(msg.id);
		if (inflight && inflight.generation === jobGeneration) {
			completeChunk(inflight.generation, inflight.seq, inflight.chunk, msg.words);
		}
		dispatchDecoders();
	}
}

function handleDecoderCrash(slot: DecoderSlot, message: string): void {
	slot.busy = false;
	for (const [id, entry] of inflightDecodes) {
		if (entry.slot === slot) {
			inflightDecodes.delete(id);
			if (entry.generation === jobGeneration) reportError(message);
		}
	}
}

function dispatchDecoders(): void {
	while (decodeQueue.length > 0) {
		const task = decodeQueue[0]!;
		if (task.generation !== jobGeneration) {
			decodeQueue.shift();
			continue;
		}
		const idleSlot = decoderPool.find((slot) => !slot.busy);
		if (!idleSlot) break;
		decodeQueue.shift();
		idleSlot.busy = true;
		const id = nextDecodeId++;
		inflightDecodes.set(id, {
			slot: idleSlot,
			generation: task.generation,
			seq: task.seq,
			chunk: task.chunk
		});
		idleSlot.worker.postMessage(
			{
				type: 'decode',
				id,
				transposed: task.transposed,
				D: task.D,
				frames: task.frames,
				timestamp: task.chunk.timestamp
			},
			[task.transposed.buffer]
		);
	}
}

function schedulePipeline(): void {
	if (!ready || paused || encoderBusy || pendingChunks.length === 0) return;
	// Empty chunks (silence skip progress or final marker) bypass encoder immediately.
	if (pendingChunks[0]!.chunk.samples.length === 0) {
		const empty = pendingChunks.shift()!;
		inFlightChunks += 1;
		completeChunk(jobGeneration, empty.seq, empty.chunk, []);
		return;
	}
	// Bound queued encoder outputs ahead of CPU decoder workers.
	if (
		decoderPool.length > 0 &&
		decodeQueue.length + inflightDecodes.size >= decoderPool.length * 2
	) {
		return;
	}
	void encodeNextChunk();
}

async function encodeNextChunk(): Promise<void> {
	if (!ready || paused || encoderBusy || !preproc || !encoder || !vocab) return;
	const next = pendingChunks.shift();
	if (!next) return;
	const generation = jobGeneration;
	encoderBusy = true;
	inFlightChunks += 1;
	reportDepth();

	const startProgress = getChunkStartProgress(next.chunk);
	if (startProgress !== null) {
		postMain({ type: 'progress', event: { stage: 'transcribing', progress: startProgress } });
	}

	try {
		const ort = await getOrt();
		const waveTensor = new ort.Tensor('float32', next.chunk.samples, [
			1,
			next.chunk.samples.length
		]) as OrtTensor;
		const waveLenTensor = new ort.Tensor(
			'int64',
			BigInt64Array.from([BigInt(next.chunk.samples.length)]),
			[1]
		) as OrtTensor;
		let preOut: Record<string, OrtTensor>;
		try {
			preOut = await preproc.run({ waveforms: waveTensor, waveforms_lens: waveLenTensor });
		} finally {
			waveTensor.dispose?.();
			waveLenTensor.dispose?.();
		}

		const features = preOut.features!;
		const featuresLens = preOut.features_lens!;
		let encOut: Record<string, OrtTensor>;
		try {
			encOut = await encoder.run({ audio_signal: features, length: featuresLens });
		} finally {
			features.dispose?.();
			featuresLens.dispose?.();
		}

		const encoded = encOut.outputs!;
		const encodedLengths = encOut.encoded_lengths!;
		let transposed: Float32Array;
		let D = 0;
		let frames = 0;
		try {
			const encDims = encoded.dims;
			D = encDims[1] ?? 0;
			const T = encDims[2] ?? 0;
			// SAFETY: Encoder output data is Float32Array and lengths is BigInt64Array.
			const encData = encoded.data as Float32Array;
			const lenData = encodedLengths.data as BigInt64Array;
			frames = Math.min(Number(lenData[0] ?? T), T);
			transposed = transposeEncoderItem(encData, 0, D, T, frames);
		} finally {
			encoded.dispose?.();
			encodedLengths.dispose?.();
		}

		if (generation !== jobGeneration) return;
		if (frames <= 0 || D <= 0) {
			completeChunk(generation, next.seq, next.chunk, []);
			return;
		}

		if (decoderPool.length > 0) {
			decodeQueue.push({
				generation,
				seq: next.seq,
				chunk: next.chunk,
				transposed,
				D,
				frames
			});
			dispatchDecoders();
		} else if (fallbackGreedy) {
			const { words } = await fallbackGreedy.decodeTransposed(
				transposed,
				D,
				frames,
				next.chunk.timestamp,
				vocab,
				() => generation !== jobGeneration
			);
			completeChunk(generation, next.seq, next.chunk, words);
		}
	} catch (error) {
		if (generation === jobGeneration) {
			reportError(error instanceof Error ? error.message : String(error));
		}
	} finally {
		encoderBusy = false;
		schedulePipeline();
	}
}

self.onmessage = ({ data }: MessageEvent<ParakeetControlMessage>) => {
	switch (data.type) {
		case 'port':
			port?.close();
			port = data.port;
			port.onmessage = (event: MessageEvent<PCMChunk>) => {
				pendingChunks.push({ seq: nextSeq++, chunk: event.data });
				reportDepth();
				schedulePipeline();
			};
			break;
		case 'init':
			ready = false;
			resetJobState();
			initialization = initialization.then(async () => {
				try {
					await initPipeline();
				} catch (error) {
					reportError(
						`Failed to initialize Parakeet model: ${error instanceof Error ? error.message : String(error)}`
					);
					return;
				}
				ready = true;
				postMain({ type: 'progress', event: { stage: 'preparing', progress: 1 } });
				postMain({ type: 'ready' });
				schedulePipeline();
			});
			break;
		case 'pause':
			paused = true;
			break;
		case 'resume':
			if (!paused) return;
			paused = false;
			schedulePipeline();
			break;
		case 'cancel':
			resetJobState();
			port?.close();
			port = undefined;
			break;
	}
};
