// Ported from FreeCut (MIT).
import type { ClipEmbedRequest } from './clip-worker';
import { createEmbeddingRuntime } from './embedding-runtime';
import type { EmbeddingsOptions } from './embedding-types';

export const CLIP_MODEL_ID = 'Xenova/clip-vit-base-patch32';

const runtime = createEmbeddingRuntime<ClipEmbedRequest>({
	id: 'visual-search',
	label: 'Visual search',
	createWorker: () => new Worker(new URL('./clip-worker.ts', import.meta.url), { type: 'module' }),
	logger: 'ClipProvider',
	workerName: 'CLIP',
	initTimeoutMs: 120_000,
	initAborted: 'CLIP init aborted',
	embedName: 'CLIP embed',
	resultType: 'vectors'
});

// CLIP was trained on captions. Average natural phrasing with the original query to reduce short-query noise.
const CLIP_QUERY_TEMPLATES = [
	(q: string) => `a photo of ${q}`,
	(q: string) => `a picture of ${q}`,
	(q: string) => `a scene showing ${q}`,
	(q: string) => q
];

function averageAndNormalize(vectors: Float32Array[]): Float32Array {
	const dim = vectors[0]!.length;
	const out = new Float32Array(dim);
	for (const v of vectors) {
		for (let i = 0; i < dim; i += 1) out[i] = (out[i] ?? 0) + (v[i] ?? 0);
	}
	let sum = 0;
	for (let i = 0; i < dim; i += 1) sum += out[i]! * out[i]!;
	const norm = Math.sqrt(sum) || 1;
	for (let i = 0; i < dim; i += 1) out[i] = (out[i] ?? 0) / norm;
	return out;
}

function embedTextForImages(texts: string[], options?: EmbeddingsOptions): Promise<Float32Array[]> {
	return texts.length ? runtime.embed({ type: 'embed-text', texts }, options) : Promise.resolve([]);
}

export const clipProvider = {
	ensureReady: runtime.ensureReady,
	dispose: runtime.dispose,
	isLoaded: runtime.isLoaded,
	embedTextForImages,

	embedImages(blobs: Blob[], options?: EmbeddingsOptions): Promise<Float32Array[]> {
		return blobs.length
			? runtime.embed({ type: 'embed-images', blobs }, options)
			: Promise.resolve([]);
	},

	async embedQueryForImages(
		query: string,
		options?: EmbeddingsOptions
	): Promise<Float32Array | null> {
		const trimmed = query.trim();
		if (!trimmed) return null;
		const templates = CLIP_QUERY_TEMPLATES.map((t) => t(trimmed));
		const vectors = await embedTextForImages(templates, options);
		if (vectors.length === 0) return null;
		return averageAndNormalize(vectors);
	}
};
