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
import type { EngineTranscriptWord, PCMChunk } from '@openpost/editor-shared/transcript';
import {
	ParakeetGreedyDecoder,
	transposeEncoderItem,
	type DisposableTensor,
	type ParakeetVocab
} from '../lib/parakeet-decode';
import { installTranscriptionWorker, postMain } from './transcription-worker';
import { fetchOnnxModelBytes, fetchOnnxModelText } from '../../../local-ai/model-files';

// Parakeet Ultra (Moondream / NVIDIA, CC BY 4.0) on-device ASR. Clean-room ORT-web pipeline
// (nemo128 log-mel preprocessor -> FastConformer encoder -> token-and-duration greedy
// decode -> BPE detokenize), authored from the published onnx-asr algorithm. The encoder
// runs on WebGPU (fp16) while the tiny autoregressive joint runs on WASM/CPU. Implements the
// same worker message protocol as whisper.worker.ts so the Bridge can drive either engine.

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

let ortPromise: Promise<OrtModule> | null = null;
let preproc: OrtSession | null = null;
let encoder: OrtSession | null = null;
let decoder: OrtSession | null = null;
let greedy: ParakeetGreedyDecoder<DisposableTensor> | null = null;
let vocab: ParakeetVocab | null = null;
let activeBackend: 'webgpu' | 'wasm' = 'wasm';

installTranscriptionWorker({
	name: 'Parakeet',
	initialize: initPipeline,
	transcribe: transcribeChunk,
	join: (words) => words.join(' ').trim()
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

/** Stream into a single pre-allocated buffer when Content-Length is known, avoiding 2x peak RAM. */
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

type ModelSourceHandle = {
	source: string | Uint8Array | null;
	release: () => void;
};

/**
 * Acquire a large ONNX file without holding duplicate gigabyte JS buffers:
 * cache hits stream through a disk-backed Blob URL; cache misses fill one buffer,
 * persist to Cache Storage, and re-open as a Blob URL before session creation.
 */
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
		idToToken.set(id, token.replace(/▁/g, ' ')); // ▁ -> space
		if (token === '<blk>') blankIdx = id;
	}
	if (blankIdx < 0) {
		throw new Error('Parakeet vocab is missing the <blk> token');
	}
	return { idToToken, vocabSize: idToToken.size, blankIdx };
}

function sessionOptions(backend: 'webgpu' | 'wasm') {
	return {
		executionProviders: [backend],
		graphOptimizationLevel: 'all' as const
	};
}

/**
 * Aggregates byte progress across every model file so the bar tracks the whole transfer.
 * Totals are seeded up front from `APPROX_FILE_BYTES`: were the denominator to grow as each
 * transfer began, the fraction would lurch backward, and `mergeTranscriptionProgress` would
 * discard those events as non-monotonic, freezing the bar for the rest of the download.
 */
class DownloadProgress {
	private readonly totals = new Map<string, number>();
	private readonly loaded = new Map<string, number>();
	private sawNetwork = false;

	/** `restarted` marks a transfer opened after `preparing` began. See the fp16 fallback. */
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

async function initPipeline(): Promise<void> {
	if (!decoder) await loadModel();
	postMain({
		type: 'runtime',
		info: { backend: activeBackend, estimatedBytes: ESTIMATED_BYTES[activeBackend] }
	});
}

async function loadModel(): Promise<void> {
	postMain({ type: 'progress', event: { stage: 'downloading', progress: 0 } });
	const ort = await getOrt();
	vocab = await loadVocab();

	// The heavy encoder prefers WebGPU (fp16) and falls back to the int8 WASM encoder.
	const webgpuAvailable = (await selectParakeetBackend()) === 'webgpu';
	const encoderFile = webgpuAvailable ? ENCODER_FP16 : ENCODER_INT8;

	// Pass 1: fetch every weight file under a single aggregate byte counter.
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

	// Pass 2: compile sessions and release the large encoder handle immediately afterward.
	postMain({ type: 'progress', event: { stage: 'preparing', progress: 0 } });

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

	// SAFETY: ORT InferenceSession supports 2-arg run(feeds, fetches) at runtime.
	decoder = (await ort.InferenceSession.create(
		new Uint8Array(decoderBytes),
		sessionOptions('wasm')
	)) as OrtSession;

	greedy = new ParakeetGreedyDecoder<DisposableTensor>({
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
			if (!decoder) throw new Error('Parakeet decoder is not ready');
			// SAFETY: Feeds match Parakeet decoder_joint inputs; fetches skip unused TopK/LSE subgraphs.
			const out = await decoder.run(feeds as unknown as Record<string, OrtTensor>, DECODER_FETCHES);
			return {
				outputs: out.outputs! as unknown as DisposableTensor,
				output_states_1: out.output_states_1! as unknown as DisposableTensor,
				output_states_2: out.output_states_2! as unknown as DisposableTensor
			};
		}
	});

	activeBackend = encoderBackend;
}

function f32(ort: OrtModule, data: Float32Array, dims: number[]): OrtTensor {
	return new ort.Tensor('float32', data, dims) as OrtTensor;
}
function i64(ort: OrtModule, values: number[], dims: number[]): OrtTensor {
	return new ort.Tensor(
		'int64',
		BigInt64Array.from(values.map((v) => BigInt(v))),
		dims
	) as OrtTensor;
}

async function transcribeChunk(chunk: PCMChunk): Promise<EngineTranscriptWord[]> {
	if (!preproc || !encoder || !greedy || !vocab) throw new Error('Parakeet is not ready');
	const ort = await getOrt();

	// 1. Log-mel features: waveforms [1,N] + waveforms_lens [1] -> features [1,128,T].
	const waveTensor = f32(ort, chunk.samples, [1, chunk.samples.length]);
	const waveLenTensor = i64(ort, [chunk.samples.length], [1]);
	let preOut: Record<string, OrtTensor>;
	try {
		preOut = await preproc.run({ waveforms: waveTensor, waveforms_lens: waveLenTensor });
	} finally {
		waveTensor.dispose?.();
		waveLenTensor.dispose?.();
	}

	// 2. Encoder: audio_signal [1,128,T] + length [1] -> outputs [1,D,T'] + encoded_lengths.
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

	// 3. Greedy token-and-duration decode over contiguous encoder frames.
	const { words } = await greedy.decodeTransposed(transposed, D, frames, chunk.timestamp, vocab);
	return words;
}
