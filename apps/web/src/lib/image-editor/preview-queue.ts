import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import type { ImageEditorDocument, ImageEditorPage } from './types';
import { imageEditorPageDimensions } from './page-dimensions';
import { onImageEditorSessionChange } from './session-caches';
import { renderImageEditorPreview } from './static-renderer';

const MAX_CONCURRENT_PREVIEWS = 2;

let pagePreviewCache = new WeakMap<ImageEditorPage, Map<string, Blob>>();
let previewCacheGeneration = 0;
let previewCacheHits = 0;
let previewCacheMisses = 0;

function pagePreviewDimensionKey(document: ImageEditorDocument, page: ImageEditorPage): string {
	const { width, height } = imageEditorPageDimensions(document, page);
	return `${width}x${height}`;
}

export function cachedImageEditorPreview(
	document: ImageEditorDocument,
	page: ImageEditorPage
): Blob | undefined {
	return pagePreviewCache.get(page)?.get(pagePreviewDimensionKey(document, page));
}

export interface ImageEditorPreviewCacheStats {
	hits: number;
	misses: number;
}

export function imageEditorPreviewCacheStats(): ImageEditorPreviewCacheStats {
	return { hits: previewCacheHits, misses: previewCacheMisses };
}

export function resetImageEditorPreviewCacheStats(): void {
	previewCacheHits = 0;
	previewCacheMisses = 0;
}

export function clearImageEditorPreviewCache(): void {
	previewCacheGeneration += 1;
	pagePreviewCache = new WeakMap();
	retainedPreviews.clear();
}

export function createImageEditorPreviewQueue(
	render: (
		document: ImageEditorDocument,
		page: ImageEditorPage,
		signal: AbortSignal
	) => Promise<Blob>
): (
	document: ImageEditorDocument,
	page: ImageEditorPage,
	signal: AbortSignal,
	previewKey: symbol
) => Promise<Blob> {
	let activePreviews = 0;
	const pendingPreviews: Array<{
		document: ImageEditorDocument;
		page: ImageEditorPage;
		signal: AbortSignal;
		previewKey: symbol;
		removeAbortListener: () => void;
		resolve: (blob: Blob) => void;
		reject: (error: Error) => void;
	}> = [];

	function startPendingPreviews(): void {
		while (activePreviews < MAX_CONCURRENT_PREVIEWS && pendingPreviews.length > 0) {
			const pending = pendingPreviews.shift()!;
			pending.removeAbortListener();
			if (pending.signal.aborted) {
				pending.reject(new DOMException('Preview canceled', 'AbortError'));
				continue;
			}
			const dimKey = pagePreviewDimensionKey(pending.document, pending.page);
			const cached = pagePreviewCache.get(pending.page)?.get(dimKey);
			if (cached) {
				previewCacheHits += 1;
				pending.resolve(cached);
				continue;
			}
			previewCacheMisses += 1;
			activePreviews++;
			const generation = previewCacheGeneration;
			void render(pending.document, pending.page, pending.signal)
				.then((blob) => {
					if (generation === previewCacheGeneration) {
						let byDimension = pagePreviewCache.get(pending.page);
						if (!byDimension) {
							byDimension = new Map();
							pagePreviewCache.set(pending.page, byDimension);
						}
						byDimension.set(dimKey, blob);
					}
					if (pending.signal.aborted)
						pending.reject(new DOMException('Preview canceled', 'AbortError'));
					else pending.resolve(blob);
				})
				.catch((error: Error) => pending.reject(error))
				.finally(() => {
					activePreviews--;
					startPendingPreviews();
				});
		}
	}

	return (document, page, signal, previewKey) => {
		if (signal.aborted) {
			return Promise.reject(new DOMException('Preview canceled', 'AbortError'));
		}
		const cached = cachedImageEditorPreview(document, page);
		if (cached) {
			previewCacheHits += 1;
			return Promise.resolve(cached);
		}
		return new Promise((resolve, reject) => {
			for (let index = pendingPreviews.length - 1; index >= 0; index--) {
				const pending = pendingPreviews[index];
				if (pending.previewKey !== previewKey) continue;
				pendingPreviews.splice(index, 1);
				pending.removeAbortListener();
				pending.reject(new DOMException('Preview superseded', 'AbortError'));
			}
			const cancel = () => {
				const index = pendingPreviews.indexOf(pending);
				if (index !== -1) pendingPreviews.splice(index, 1);
				pending.removeAbortListener();
				reject(new DOMException('Preview canceled', 'AbortError'));
			};
			const pending = {
				document,
				page,
				signal,
				previewKey,
				resolve,
				reject,
				removeAbortListener: () => signal.removeEventListener('abort', cancel)
			};
			signal.addEventListener('abort', cancel, { once: true });
			pendingPreviews.push(pending);
			startPendingPreviews();
		});
	};
}

export const queueImageEditorPreview = createImageEditorPreviewQueue(renderImageEditorPreview);
onImageEditorSessionChange(() => clearImageEditorPreviewCache());

const MAX_RETAINED_PREVIEWS = 120;
const retainedPreviews = new Map<string, Blob>();

/** The last preview rendered under this key, shown while a fresh render is pending. */
export function retainedImageEditorPreview(key: string): Blob | undefined {
	return retainedPreviews.get(key);
}

export function retainImageEditorPreview(key: string, blob: Blob): void {
	retainedPreviews.delete(key);
	retainedPreviews.set(key, blob);
	for (const oldest of retainedPreviews.keys()) {
		if (retainedPreviews.size <= MAX_RETAINED_PREVIEWS) break;
		retainedPreviews.delete(oldest);
	}
}

export type ImageEditorLastPreview = { blob: Blob } | { url: string };

/** What this page looked like last time: the preview drawn here, or the one saved with it. */
export function lastImageEditorPreview(
	document: ImageEditorDocument,
	page: ImageEditorPage
): ImageEditorLastPreview | undefined {
	const { width, height } = imageEditorPageDimensions(document, page);
	const blob =
		cachedImageEditorPreview(document, page) ??
		retainedImageEditorPreview(`${page.id}:${width}:${height}`);
	if (blob) return { blob };
	if (!page.preview_media_id) return undefined;
	return { url: getAuthenticatedMediaURL(`/media/${page.preview_media_id}`) };
}
