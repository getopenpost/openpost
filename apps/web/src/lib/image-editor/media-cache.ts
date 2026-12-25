import { abortable } from '#lib/abortable.ts';
import { onLocalImageEditorMediaRevoked } from './local-media-url';
import { onImageEditorSessionChange } from './session-caches';

export interface MediaImageCacheStats {
	hits: number;
	misses: number;
	inFlightDedupes: number;
	evictions: number;
	entries: number;
	totalPixels: number;
}

interface CachedImageEntry {
	image: HTMLImageElement;
	pixels: number;
	objectURL?: string;
}

interface InFlightImageEntry {
	promise: Promise<HTMLImageElement>;
	controller: AbortController;
	waiters: number;
}

const DEFAULT_MAX_PIXELS = 64_000_000;
const DEFAULT_MAX_ENTRIES = 128;

export class ImageEditorMediaCache {
	private readonly entries = new Map<string, CachedImageEntry>();
	private readonly inFlight = new Map<string, InFlightImageEntry>();
	private readonly urlGenerations = new Map<string, number>();
	private generation = 0;
	private totalPixels = 0;
	private hits = 0;
	private misses = 0;
	private inFlightDedupes = 0;
	private evictions = 0;

	constructor(
		private readonly maxPixels = DEFAULT_MAX_PIXELS,
		private readonly maxEntries = DEFAULT_MAX_ENTRIES
	) {}

	/** An image that is already decoded. */
	peek(url: string): HTMLImageElement | undefined {
		return this.entries.get(url)?.image;
	}

	async load(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
		signal?.throwIfAborted();
		const cached = this.entries.get(url);
		if (cached) {
			this.hits += 1;
			// Refresh LRU position on hit.
			this.entries.delete(url);
			this.entries.set(url, cached);
			return cached.image;
		}
		let pending = this.inFlight.get(url);
		if (pending) {
			this.inFlightDedupes += 1;
		} else {
			this.misses += 1;
			const controller = new AbortController();
			const loadGeneration = this.generation;
			const urlGeneration = this.urlGenerations.get(url) ?? 0;
			const promise = this.fetchAndDecode(
				url,
				controller.signal,
				loadGeneration,
				urlGeneration
			).finally(() => {
				if (this.inFlight.get(url)?.controller === controller) this.inFlight.delete(url);
			});
			const entry: InFlightImageEntry = {
				controller,
				waiters: 0,
				promise
			};
			pending = entry;
			this.inFlight.set(url, entry);
		}
		pending.waiters += 1;
		const releaseWaiter = (): void => {
			if (!pending) return;
			pending.waiters = Math.max(0, pending.waiters - 1);
			if (pending.waiters === 0) {
				pending.controller.abort();
				if (this.inFlight.get(url) === pending) this.inFlight.delete(url);
			}
		};
		try {
			if (!signal) return await pending.promise;
			return await abortable(
				pending.promise,
				signal,
				() => new DOMException('Media image load aborted.', 'AbortError')
			);
		} finally {
			releaseWaiter();
		}
	}

	evict(url: string): void {
		this.urlGenerations.set(url, (this.urlGenerations.get(url) ?? 0) + 1);
		const pending = this.inFlight.get(url);
		if (pending) {
			this.inFlight.delete(url);
			pending.controller.abort();
		}
		const existing = this.entries.get(url);
		if (!existing) return;
		this.entries.delete(url);
		this.totalPixels = Math.max(0, this.totalPixels - existing.pixels);
		if (existing.objectURL) URL.revokeObjectURL(existing.objectURL);
	}

	clear(): void {
		this.generation += 1;
		this.urlGenerations.clear();
		for (const pending of this.inFlight.values()) {
			pending.controller.abort();
		}
		this.inFlight.clear();
		for (const entry of this.entries.values()) {
			if (entry.objectURL) URL.revokeObjectURL(entry.objectURL);
		}
		this.entries.clear();
		this.totalPixels = 0;
	}

	resetStats(): void {
		this.hits = 0;
		this.misses = 0;
		this.inFlightDedupes = 0;
		this.evictions = 0;
	}

	stats(): MediaImageCacheStats {
		return {
			hits: this.hits,
			misses: this.misses,
			inFlightDedupes: this.inFlightDedupes,
			evictions: this.evictions,
			entries: this.entries.size,
			totalPixels: this.totalPixels
		};
	}

	private isGenerationCurrent(url: string, loadGeneration: number, urlGeneration: number): boolean {
		return (
			loadGeneration === this.generation && urlGeneration === (this.urlGenerations.get(url) ?? 0)
		);
	}

	private put(url: string, image: HTMLImageElement, objectURL?: string): void {
		const previous = this.entries.get(url);
		if (previous) {
			this.totalPixels = Math.max(0, this.totalPixels - previous.pixels);
			if (previous.objectURL && previous.objectURL !== objectURL) {
				URL.revokeObjectURL(previous.objectURL);
			}
			this.entries.delete(url);
		}
		const pixels = Math.max(
			1,
			(image.naturalWidth || image.width) * (image.naturalHeight || image.height)
		);
		if (pixels > this.maxPixels) {
			return;
		}
		this.entries.set(url, { image, pixels, objectURL });
		this.totalPixels += pixels;
		this.trim();
	}

	private trim(): void {
		for (const [key, entry] of this.entries) {
			if (this.entries.size <= this.maxEntries && this.totalPixels <= this.maxPixels) break;
			if (this.entries.size <= 1 && this.totalPixels <= this.maxPixels) break;
			this.entries.delete(key);
			this.totalPixels = Math.max(0, this.totalPixels - entry.pixels);
			if (entry.objectURL) URL.revokeObjectURL(entry.objectURL);
			this.evictions += 1;
		}
	}

	private async fetchAndDecode(
		url: string,
		signal: AbortSignal,
		loadGeneration: number,
		urlGeneration: number
	): Promise<HTMLImageElement> {
		let ownedObjectURL: string | undefined;
		let imageSrc = url;
		// Local media already lives at a blob: or data: URL; decode directly without re-fetching.
		if (!url.startsWith('blob:') && !url.startsWith('data:')) {
			const response = await fetch(url, { credentials: 'include', signal });
			if (!response.ok) throw new Error('Media image fetch failed.');
			const blob = await response.blob();
			signal.throwIfAborted();
			ownedObjectURL = URL.createObjectURL(blob);
			imageSrc = ownedObjectURL;
		}
		try {
			const image = await decodeImageURL(imageSrc);
			if (this.isGenerationCurrent(url, loadGeneration, urlGeneration) && !signal.aborted) {
				this.put(url, image, ownedObjectURL);
			} else if (ownedObjectURL) {
				URL.revokeObjectURL(ownedObjectURL);
			}
			return image;
		} catch (cause) {
			if (ownedObjectURL) URL.revokeObjectURL(ownedObjectURL);
			throw cause;
		}
	}
}

async function decodeImageURL(src: string): Promise<HTMLImageElement> {
	const image = new Image();
	image.decoding = 'async';
	const loaded = new Promise<void>((resolve, reject) => {
		image.onload = () => resolve();
		image.onerror = () => reject(new Error('Image decode failed.'));
	});
	image.src = src;
	if ('decode' in image) {
		try {
			await image.decode();
			return image;
		} catch {
			// Fall back to onload if decode rejects on a synthetic or partial stream.
		}
	}
	await loaded;
	return image;
}

export const imageEditorMediaCache = new ImageEditorMediaCache();
onImageEditorSessionChange(() => imageEditorMediaCache.clear());
onLocalImageEditorMediaRevoked((url) => imageEditorMediaCache.evict(url));
