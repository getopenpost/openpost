import { encodeImageCanvas } from '#lib/media/image-encode.ts';
import { abortable } from '#lib/abortable.ts';
import { startProfileSpan } from '#lib/performance/profiling.ts';
import { Zip, ZipPassThrough } from 'fflate';
import { downloadBlob } from '@openpost/editor-shared/download-blob';
import type { ImageEditorDocument, ImageEditorPage } from './types';
import { OpenPostFabricAdapter } from './fabric-adapter';
import { m } from '#lib/paraglide/messages.js';
import {
	imageEditorArchiveFilename,
	imageEditorPageFilename,
	imageEditorPdfFilename
} from './export-names';
import { IMAGE_EDITOR_EXPORT_WORKING_MEMORY_LIMIT } from './export-budget';
import { imageEditorPageDimensions } from './page-dimensions';
import { onImageEditorSessionChange } from './session-caches';

const ARCHIVE_YIELD_BYTES = 4 * 1024 * 1024;

export interface ImageEditorRenderedPage {
	page: ImageEditorPage;
	filename: string;
	blob: Blob;
}

export interface ImageEditorExportCanvasCacheEntry {
	page: ImageEditorPage;
	scale: 1 | 2;
	canvas: HTMLCanvasElement;
}

export interface RenderImageEditorPagesOptions {
	formatOverride?: 'png' | 'jpeg' | 'webp';
	canvasCache?: Map<string, ImageEditorExportCanvasCacheEntry>;
	maxCachePixels?: number;
}

const DEFAULT_EXPORT_CANVAS_CACHE_MAX_PIXELS = 32_000_000;

export function clearImageEditorExportCanvasCache(
	cache: Map<string, ImageEditorExportCanvasCacheEntry>
): void {
	for (const entry of cache.values()) {
		entry.canvas.width = 0;
		entry.canvas.height = 0;
	}
	cache.clear();
}

function resolveStillExportFormat(
	document: ImageEditorDocument,
	override?: 'png' | 'jpeg' | 'webp'
): 'image/png' | 'image/jpeg' | 'image/webp' {
	const selected = override ?? document.export_defaults.format;
	if (selected === 'jpeg') return 'image/jpeg';
	if (selected === 'webp') return 'image/webp';
	return 'image/png';
}

function scaleCanvas(source: HTMLCanvasElement, scale: 1 | 2): HTMLCanvasElement {
	if (scale <= 1) return source;
	const scaled = globalThis.document.createElement('canvas');
	scaled.width = Math.max(1, Math.round(source.width * scale));
	scaled.height = Math.max(1, Math.round(source.height * scale));
	const ctx = scaled.getContext('2d');
	if (!ctx) return source;
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(source, 0, 0, scaled.width, scaled.height);
	return scaled;
}

function copyCanvasForCache(source: HTMLCanvasElement): HTMLCanvasElement | null {
	const copy = globalThis.document.createElement('canvas');
	copy.width = source.width;
	copy.height = source.height;
	const ctx = copy.getContext('2d');
	if (!ctx) {
		copy.width = copy.height = 0;
		return null;
	}
	ctx.drawImage(source, 0, 0);
	return copy;
}

export async function renderImageEditorPages(
	imageEditorDocument: ImageEditorDocument,
	pageIDs: string[] = imageEditorDocument.pages.map((page) => page.id),
	onProgress?: (completed: number, total: number) => void,
	signal?: AbortSignal,
	scale: 1 | 2 = 1,
	options?: RenderImageEditorPagesOptions
): Promise<ImageEditorRenderedPage[]> {
	const pages = imageEditorDocument.pages.filter((page) => pageIDs.includes(page.id));
	const results: ImageEditorRenderedPage[] = [];
	const maxPixels = pages.reduce((largest, page) => {
		const { width, height } = imageEditorPageDimensions(imageEditorDocument, page);
		return Math.max(largest, width * scale * height * scale);
	}, 0);
	const isGif = !options?.formatOverride && imageEditorDocument.export_defaults.format === 'gif';
	const format = resolveStillExportFormat(imageEditorDocument, options?.formatOverride);
	const quality = imageEditorDocument.export_defaults.quality;
	const matteColor = imageEditorDocument.export_defaults.matte_color || '#ffffff';
	const canvasCache = options?.canvasCache;
	const maxCachePixels = options?.maxCachePixels ?? DEFAULT_EXPORT_CANVAS_CACHE_MAX_PIXELS;

	let retainedBytes = 0;
	let sharedCanvas: HTMLCanvasElement | null = null;
	let sharedAdapter: OpenPostFabricAdapter | null = null;
	let cachedPixels = 0;
	if (canvasCache) {
		for (const entry of canvasCache.values()) {
			cachedPixels += entry.canvas.width * entry.canvas.height;
		}
	}

	if (!isGif && pages.length > 0) {
		signal?.throwIfAborted();
		await waitForDocumentFonts(signal);
		signal?.throwIfAborted();
	}

	try {
		for (let index = 0; index < pages.length; index++) {
			signal?.throwIfAborted();
			const page = pages[index];
			const pageIndex = imageEditorDocument.pages.indexOf(page);
			let renderedPage: ImageEditorRenderedPage;
			if (isGif) {
				renderedPage = await renderImageEditorPage(
					imageEditorDocument,
					page,
					pageIndex,
					signal,
					scale
				);
			} else {
				const cachedEntry = canvasCache?.get(page.id);
				const cacheHit =
					cachedEntry && cachedEntry.page === page && cachedEntry.scale === scale
						? cachedEntry.canvas
						: null;
				let outputCanvas: HTMLCanvasElement;
				let ownedOutputCanvas = false;
				if (cacheHit) {
					outputCanvas = cacheHit;
				} else {
					const finishProfile = startProfileSpan('Image Editor', 'Render page');
					try {
						if (!sharedAdapter || !sharedCanvas) {
							sharedCanvas = globalThis.document.createElement('canvas');
							sharedAdapter = new OpenPostFabricAdapter({
								signal,
								canvas: sharedCanvas,
								document: imageEditorDocument,
								page,
								readOnly: true,
								staticCanvas: true,
								onMissingMedia() {
									throw new Error(m.image_editor_export_missing_media());
								}
							});
							await sharedAdapter.mount();
						} else {
							await sharedAdapter.sync(imageEditorDocument, page);
						}
						signal?.throwIfAborted();
						outputCanvas = scaleCanvas(sharedCanvas, scale);
						ownedOutputCanvas = outputCanvas !== sharedCanvas;
						if (canvasCache) {
							const prev = canvasCache.get(page.id);
							if (prev) {
								cachedPixels = Math.max(0, cachedPixels - prev.canvas.width * prev.canvas.height);
								prev.canvas.width = prev.canvas.height = 0;
								canvasCache.delete(page.id);
							}
							const needed = outputCanvas.width * outputCanvas.height;
							if (cachedPixels + needed <= maxCachePixels) {
								const stored = ownedOutputCanvas ? outputCanvas : copyCanvasForCache(outputCanvas);
								if (stored) {
									canvasCache.set(page.id, { page, scale, canvas: stored });
									cachedPixels += needed;
									if (stored === outputCanvas) ownedOutputCanvas = false;
								}
							}
						}
					} finally {
						finishProfile?.();
					}
				}
				try {
					const blob = await encodeImageCanvas(outputCanvas, format, quality, matteColor);
					signal?.throwIfAborted();
					renderedPage = {
						page,
						filename: imageEditorPageFilename(
							imageEditorDocument.title,
							page.name,
							pageIndex,
							extensionForFormat(format)
						),
						blob
					};
				} finally {
					if (ownedOutputCanvas) {
						outputCanvas.width = 0;
						outputCanvas.height = 0;
					}
				}
			}
			results.push(renderedPage);
			retainedBytes += renderedPage.blob.size;
			if (
				maxPixels * 9 + retainedBytes * (pages.length > 1 ? 3 : 1) >
				IMAGE_EDITOR_EXPORT_WORKING_MEMORY_LIMIT
			) {
				throw new Error('The rendered pages exceed the browser export memory limit.');
			}
			onProgress?.(index + 1, pages.length);
			signal?.throwIfAborted();
			if (index + 1 < pages.length) await yieldExport(signal);
		}
		return results;
	} finally {
		sharedAdapter?.dispose();
		if (sharedCanvas) {
			sharedCanvas.width = 0;
			sharedCanvas.height = 0;
		}
	}
}

export async function renderImageEditorPage(
	imageEditorDocument: ImageEditorDocument,
	page: ImageEditorPage,
	pageIndex: number,
	signal?: AbortSignal,
	scale: 1 | 2 = 1
): Promise<ImageEditorRenderedPage> {
	signal?.throwIfAborted();
	await waitForDocumentFonts(signal);
	signal?.throwIfAborted();
	if (imageEditorDocument.export_defaults.format === 'gif') {
		const { renderImageEditorGif } = await import('./gif-export');
		return {
			page,
			filename: imageEditorPageFilename(imageEditorDocument.title, page.name, pageIndex, 'gif'),
			blob: await renderImageEditorGif(imageEditorDocument, page, signal)
		};
	}
	const canvas = globalThis.document.createElement('canvas');
	const adapter = new OpenPostFabricAdapter({
		signal,
		canvas,
		document: imageEditorDocument,
		page,
		readOnly: true,
		staticCanvas: true,
		onMissingMedia() {
			throw new Error(m.image_editor_export_missing_media());
		}
	});
	const finishProfile = startProfileSpan('Image Editor', 'Render page');
	try {
		await adapter.mount();
		signal?.throwIfAborted();
		const format =
			imageEditorDocument.export_defaults.format === 'jpeg'
				? 'image/jpeg'
				: imageEditorDocument.export_defaults.format === 'webp'
					? 'image/webp'
					: 'image/png';
		let outputCanvas: HTMLCanvasElement = canvas;
		if (scale > 1) {
			const scaled = globalThis.document.createElement('canvas');
			scaled.width = Math.max(1, Math.round(canvas.width * scale));
			scaled.height = Math.max(1, Math.round(canvas.height * scale));
			const ctx = scaled.getContext('2d');
			if (ctx) {
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = 'high';
				ctx.drawImage(canvas, 0, 0, scaled.width, scaled.height);
				outputCanvas = scaled;
			}
		}
		const blob = await encodeImageCanvas(
			outputCanvas,
			format,
			imageEditorDocument.export_defaults.quality,
			imageEditorDocument.export_defaults.matte_color || '#ffffff'
		);
		signal?.throwIfAborted();
		return {
			page,
			filename: imageEditorPageFilename(
				imageEditorDocument.title,
				page.name,
				pageIndex,
				extensionForFormat(format)
			),
			blob
		};
	} finally {
		adapter.dispose();
		finishProfile?.();
	}
}

async function waitForDocumentFonts(signal?: AbortSignal): Promise<void> {
	const ready = globalThis.document.fonts?.ready;
	if (signal)
		await abortable(
			Promise.resolve(ready),
			signal,
			() => new DOMException('Rendering cancelled.', 'AbortError')
		);
	else await ready;
}

async function yieldExport(signal?: AbortSignal): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const task = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, 0);
	});
	try {
		if (signal)
			await abortable(task, signal, () => new DOMException('Export cancelled.', 'AbortError'));
		else await task;
	} finally {
		clearTimeout(timer);
	}
}

interface PreviewAdapterSlot {
	canvas: HTMLCanvasElement;
	adapter: OpenPostFabricAdapter;
	renderScale: number;
	idleTimer?: ReturnType<typeof setTimeout>;
}

const MAX_PREVIEW_POOL_SIZE = 2;
const PREVIEW_POOL_IDLE_MS = 8_000;
const previewAdapterPool: PreviewAdapterSlot[] = [];

function disposePreviewSlot(slot: PreviewAdapterSlot): void {
	if (slot.idleTimer) clearTimeout(slot.idleTimer);
	slot.idleTimer = undefined;
	slot.adapter.dispose();
	slot.canvas.width = slot.canvas.height = 0;
}

function acquirePreviewSlot(renderScale: number): PreviewAdapterSlot | null {
	const index = previewAdapterPool.findIndex(
		(slot) => Math.abs(slot.renderScale - renderScale) < 1e-4
	);
	if (index === -1) return null;
	const [slot] = previewAdapterPool.splice(index, 1);
	if (slot.idleTimer) {
		clearTimeout(slot.idleTimer);
		slot.idleTimer = undefined;
	}
	return slot;
}

function releasePreviewSlot(slot: PreviewAdapterSlot): void {
	if (previewAdapterPool.length >= MAX_PREVIEW_POOL_SIZE) {
		const evicted = previewAdapterPool.shift();
		if (evicted) disposePreviewSlot(evicted);
	}
	slot.idleTimer = setTimeout(() => {
		const index = previewAdapterPool.indexOf(slot);
		if (index !== -1) previewAdapterPool.splice(index, 1);
		disposePreviewSlot(slot);
	}, PREVIEW_POOL_IDLE_MS);
	previewAdapterPool.push(slot);
}

export function disposeImageEditorPreviewPool(): void {
	while (previewAdapterPool.length > 0) {
		const slot = previewAdapterPool.pop();
		if (slot) disposePreviewSlot(slot);
	}
}

onImageEditorSessionChange(() => disposeImageEditorPreviewPool());

export async function withImageEditorScaledPageCanvas<T>(
	imageEditorDocument: ImageEditorDocument,
	page: ImageEditorPage,
	maxLongEdge: number,
	consume: (canvas: HTMLCanvasElement) => T | Promise<T>,
	signal?: AbortSignal
): Promise<T> {
	signal?.throwIfAborted();
	await waitForDocumentFonts(signal);
	signal?.throwIfAborted();
	const pageSize = imageEditorPageDimensions(imageEditorDocument, page);
	const renderScale = Math.min(1, maxLongEdge / Math.max(1, pageSize.width, pageSize.height));
	let slot = acquirePreviewSlot(renderScale);
	const reused = Boolean(slot);
	if (!slot) {
		const canvas = globalThis.document.createElement('canvas');
		const adapter = new OpenPostFabricAdapter({
			signal,
			canvas,
			document: imageEditorDocument,
			page,
			readOnly: true,
			staticCanvas: true,
			renderScale
		});
		slot = { canvas, adapter, renderScale };
	} else {
		slot.adapter.setSignal(signal);
	}
	const finishProfile = startProfileSpan('Image Editor', 'Render preview');
	let healthy = false;
	try {
		signal?.throwIfAborted();
		if (reused) {
			await abortable(
				slot.adapter.sync(imageEditorDocument, page),
				signal ?? new AbortController().signal,
				() => new DOMException('Rendering cancelled.', 'AbortError')
			);
		} else {
			await abortable(
				slot.adapter.mount(),
				signal ?? new AbortController().signal,
				() => new DOMException('Rendering cancelled.', 'AbortError')
			);
		}
		signal?.throwIfAborted();
		const result = await consume(slot.canvas);
		signal?.throwIfAborted();
		healthy = true;
		return result;
	} finally {
		slot.adapter.setSignal(undefined);
		if (healthy) releasePreviewSlot(slot);
		else disposePreviewSlot(slot);
		finishProfile?.();
	}
}

export async function renderImageEditorPreview(
	imageEditorDocument: ImageEditorDocument,
	page: ImageEditorPage,
	signal?: AbortSignal
): Promise<Blob> {
	return await withImageEditorScaledPageCanvas(
		imageEditorDocument,
		page,
		512,
		(canvas) => encodeImageCanvas(canvas, 'image/webp', 0.82),
		signal
	);
}

export async function downloadRenderedPages(
	pages: ImageEditorRenderedPage[],
	title: string,
	signal?: AbortSignal
): Promise<void> {
	signal?.throwIfAborted();
	if (pages.length === 1) {
		downloadBlob(pages[0].blob, pages[0].filename);
		return;
	}
	const archive = await createRenderedPagesArchive(pages, signal);
	signal?.throwIfAborted();
	downloadBlob(archive, imageEditorArchiveFilename(title));
}

async function createRenderedPagesArchive(
	pages: ImageEditorRenderedPage[],
	signal?: AbortSignal
): Promise<Blob> {
	signal?.throwIfAborted();
	const retainedPageBytes = pages.reduce((total, page) => total + page.blob.size, 0);
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let archiveBytes = 0;
	let failure: Error | null = null;
	let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	let complete!: () => void;
	let rejectComplete!: (error: Error) => void;
	const finished = new Promise<void>((resolve, reject) => {
		complete = resolve;
		rejectComplete = reject;
	});
	void finished.catch(() => undefined);
	const zip = new Zip((error, chunk, final) => {
		if (failure) return;
		if (error) {
			failure = error;
			rejectComplete(error);
			return;
		}
		archiveBytes += chunk.byteLength;
		if (retainedPageBytes + archiveBytes * 2 > IMAGE_EDITOR_EXPORT_WORKING_MEMORY_LIMIT) {
			failure = new Error('The rendered pages exceed the browser archive memory limit.');
			rejectComplete(failure);
			return;
		}
		const owned = new Uint8Array(chunk.byteLength);
		owned.set(chunk);
		chunks.push(owned);
		if (final) complete();
	});
	const onAbort = (): void => {
		failure = new DOMException('Export cancelled.', 'AbortError');
		zip.terminate();
		void activeReader?.cancel(failure).catch(() => undefined);
		rejectComplete(failure);
	};
	signal?.addEventListener('abort', onAbort, { once: true });
	try {
		signal?.throwIfAborted();
		for (const page of pages) {
			signal?.throwIfAborted();
			const entry = new ZipPassThrough(page.filename);
			zip.add(entry);
			const reader = page.blob.stream().getReader();
			activeReader = reader;
			let bytesSinceYield = 0;
			try {
				while (true) {
					signal?.throwIfAborted();
					if (failure) throw failure;
					const { done, value } = await reader.read();
					signal?.throwIfAborted();
					if (done) break;
					entry.push(value);
					bytesSinceYield += value.byteLength;
					if (bytesSinceYield >= ARCHIVE_YIELD_BYTES) {
						bytesSinceYield = 0;
						await yieldExport(signal);
					}
				}
				entry.push(new Uint8Array(), true);
			} finally {
				activeReader = null;
				reader.releaseLock();
			}
		}
		zip.end();
		await finished;
		signal?.throwIfAborted();
		return new Blob(chunks, { type: 'application/zip' });
	} catch (cause) {
		zip.terminate();
		throw cause;
	} finally {
		signal?.removeEventListener('abort', onAbort);
	}
}

export function downloadPdfBlob(blob: Blob, designTitle: string): void {
	downloadBlob(blob, imageEditorPdfFilename(designTitle));
}

function extensionForFormat(format: string): string {
	return format === 'image/jpeg' ? 'jpg' : format === 'image/webp' ? 'webp' : 'png';
}
