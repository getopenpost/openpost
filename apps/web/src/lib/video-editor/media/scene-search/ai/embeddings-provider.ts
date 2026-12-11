// Ported from FreeCut (MIT).
import { createEmbeddingRuntime } from './embedding-runtime';
import type { EmbeddingsOptions, EmbeddingsProvider } from './embedding-types';
import type { TextEmbedRequest } from './embeddings-worker';

export { EMBEDDING_MODEL_ID, EMBEDDING_MODEL_DIM } from './embedding-types';

const runtime = createEmbeddingRuntime<TextEmbedRequest>({
	id: 'semantic-search',
	label: 'Semantic search',
	createWorker: () =>
		new Worker(new URL('./embeddings-worker.ts', import.meta.url), { type: 'module' }),
	logger: 'EmbeddingsProvider',
	workerName: 'Embeddings',
	initTimeoutMs: 60_000,
	initAborted: 'Embedding init aborted',
	embedName: 'Embedding',
	resultType: 'embeddings'
});

function embedBatch(texts: string[], options?: EmbeddingsOptions): Promise<Float32Array[]> {
	return texts.length ? runtime.embed({ type: 'embed', texts }, options) : Promise.resolve([]);
}

export const embeddingsProvider: EmbeddingsProvider = {
	ensureReady: runtime.ensureReady,
	async embed(text, options) {
		const [vector] = await embedBatch([text], options);
		if (!vector) throw new Error('Embedding returned no vector');
		return vector;
	},
	embedBatch,
	dispose: runtime.dispose
};
