import type { EngineTranscriptWord } from '@openpost/editor-shared/transcript';
import {
	ParakeetGreedyDecoder,
	type DisposableTensor,
	type ParakeetVocab
} from '../lib/parakeet-decode';

type OrtWasmModule = typeof import('onnxruntime-web/wasm');

interface OrtWasmSessionLike {
	run(
		feeds: Record<string, DisposableTensor>,
		fetches?: readonly string[]
	): Promise<Record<string, DisposableTensor>>;
	release(): Promise<void>;
}

/** Request only the tensors greedy TDT decoding reads, skipping TopK/LogSumExp subgraphs. */
const DECODER_FETCHES = ['outputs', 'output_states_1', 'output_states_2'] as const;

type InitMessage = {
	type: 'init';
	decoderBytes: ArrayBuffer;
	vocabEntries: Array<[number, string]>;
	vocabSize: number;
	blankIdx: number;
	wasmUrl?: string;
};

type DecodeMessage = {
	type: 'decode';
	id: number;
	transposed: Float32Array;
	D: number;
	frames: number;
	timestamp: number;
};

type WorkerRequest = InitMessage | DecodeMessage | { type: 'dispose' };

type WorkerResponse =
	| { type: 'ready' }
	| { type: 'decoded'; id: number; words: EngineTranscriptWord[]; steps: number; ms: number }
	| { type: 'error'; id?: number; message: string };

let ortPromise: Promise<OrtWasmModule> | null = null;
let session: OrtWasmSessionLike | null = null;
let greedy: ParakeetGreedyDecoder<DisposableTensor> | null = null;
let vocab: ParakeetVocab | null = null;

function getOrt(wasmUrl?: string): Promise<OrtWasmModule> {
	if (!ortPromise) {
		ortPromise = import('onnxruntime-web/wasm').then((module) => {
			module.env.wasm.numThreads = 1;
			if (wasmUrl) module.env.wasm.wasmPaths = { wasm: wasmUrl };
			return module;
		});
	}
	return ortPromise;
}

function post(message: WorkerResponse): void {
	self.postMessage(message);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
	const msg = event.data;
	try {
		if (msg.type === 'init') {
			const ort = await getOrt(msg.wasmUrl);
			vocab = {
				idToToken: new Map(msg.vocabEntries),
				vocabSize: msg.vocabSize,
				blankIdx: msg.blankIdx
			};
			if (!session) {
				// SAFETY: ORT InferenceSession supports 2-arg run(feeds, fetches) at runtime.
				session = (await ort.InferenceSession.create(new Uint8Array(msg.decoderBytes), {
					executionProviders: ['wasm'],
					graphOptimizationLevel: 'all'
				})) as unknown as OrtWasmSessionLike;
				greedy = new ParakeetGreedyDecoder<DisposableTensor>({
					createFloat32(data, dims) {
						// SAFETY: ORT Tensor matches DisposableTensor contract at runtime.
						return new ort.Tensor('float32', data, dims) as unknown as DisposableTensor;
					},
					createInt32(data, dims) {
						// SAFETY: ORT Tensor accepts Int32Array + dims at runtime; narrow local .d.ts omits 'int32'.
						const tensor: unknown = Reflect.construct(ort.Tensor, ['int32', data, dims]);
						return tensor as DisposableTensor;
					},
					async runStep(feeds) {
						if (!session) throw new Error('Decoder session is not ready');
						const out = await session.run(feeds, DECODER_FETCHES);
						return {
							outputs: out.outputs!,
							output_states_1: out.output_states_1!,
							output_states_2: out.output_states_2!
						};
					}
				});
			}
			post({ type: 'ready' });
			return;
		}

		if (msg.type === 'decode') {
			if (!greedy || !vocab) throw new Error('Parakeet decoder worker is not initialized');
			const t0 = performance.now();
			const { words, steps } = await greedy.decodeTransposed(
				msg.transposed,
				msg.D,
				msg.frames,
				msg.timestamp,
				vocab
			);
			post({
				type: 'decoded',
				id: msg.id,
				words,
				steps,
				ms: performance.now() - t0
			});
			return;
		}

		if (msg.type === 'dispose') {
			greedy?.dispose();
			greedy = null;
			await session?.release();
			session = null;
			vocab = null;
		}
	} catch (error) {
		post({
			type: 'error',
			...(msg.type === 'decode' && { id: msg.id }),
			message: error instanceof Error ? error.message : String(error)
		});
	}
};
