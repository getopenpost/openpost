// Ported from FreeCut (MIT).
import { pipeline, env, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { createProgressReporter, listenForEmbeddingMessages } from './embedding-worker-messages';

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

env.useBrowserCache = true;
env.allowLocalModels = false;
if (!globalThis.crossOriginIsolated && env.backends.onnx.wasm) {
	env.backends.onnx.wasm.numThreads = 1;
}

let extractor: FeatureExtractionPipeline | null = null;
let loading = false;
let disposed = false;
let loadGeneration = 0;
let embeddingDim = 384;

type EmbeddingsReadyMessage = { type: 'ready'; dim: number };
type EmbeddingsProgressMessage = { type: 'progress'; percent: number };
type EmbeddingsResultMessage = { type: 'embeddings'; id: number; vectors: Float32Array[] };
type EmbeddingsErrorMessage = { type: 'error'; id?: number; message: string };
export type EmbeddingsOutboundMessage =
	| EmbeddingsReadyMessage
	| EmbeddingsProgressMessage
	| EmbeddingsResultMessage
	| EmbeddingsErrorMessage;

export type TextEmbedRequest = { type: 'embed'; texts: string[] };

function post(msg: EmbeddingsOutboundMessage): void {
	self.postMessage(msg);
}

async function loadModel(): Promise<void> {
	if (extractor) {
		post({ type: 'ready', dim: embeddingDim });
		return;
	}
	if (loading) return;
	loading = true;
	disposed = false;
	const thisGen = ++loadGeneration;

	try {
		const loaded = await pipeline('feature-extraction', MODEL_ID, {
			dtype: 'q8',
			progress_callback: createProgressReporter(post)
		});

		if (disposed || thisGen !== loadGeneration) {
			return;
		}

		// SAFETY: transformers.js pipeline returns an untyped feature extractor; runtime validates `feature-extraction` capability.
		extractor = loaded as FeatureExtractionPipeline;
		// Probe dimension with a one-token warmup so the first real query isn't
		// the one that pays the shape-inference cost.
		const warmup = await extractor('probe', { pooling: 'mean', normalize: true });
		embeddingDim = Array.isArray(warmup.dims) ? Number(warmup.dims[warmup.dims.length - 1]) : 384;

		post({ type: 'ready', dim: embeddingDim });
	} catch (error) {
		post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		loading = false;
	}
}

async function embedBatch(id: number, texts: string[]): Promise<void> {
	if (!extractor) {
		post({ type: 'error', id, message: 'Embeddings worker not ready' });
		return;
	}
	try {
		// Mean-pool + L2-normalize so cosine similarity becomes a dot product
		// at the ranking site - no per-row normalization needed downstream.
		const tensor = await extractor(texts, { pooling: 'mean', normalize: true });
		// SAFETY: transformers.js feature extractor exposes `.data` as a Float32Array buffer; validated via extractor presence.
		const flat = tensor.data as Float32Array;
		const dim = embeddingDim;
		const vectors: Float32Array[] = [];
		for (let i = 0; i < texts.length; i += 1) {
			vectors.push(flat.slice(i * dim, (i + 1) * dim));
		}
		post({ type: 'embeddings', id, vectors });
	} catch (error) {
		post({ type: 'error', id, message: error instanceof Error ? error.message : String(error) });
	}
}

listenForEmbeddingMessages({
	init: loadModel,
	textCommand: 'embed',
	embedText: embedBatch,
	dispose() {
		disposed = true;
		extractor = null;
		loading = false;
	}
});
