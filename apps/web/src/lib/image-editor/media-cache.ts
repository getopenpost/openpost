import { abortable } from '#lib/abortable.ts';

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

const DEFAULT_MAX_PIXELS = 64_000_000;
const DEFAULT_MAX_ENTRIES = 128;

export class ImageEditorMediaCache {
	private readonly entries = new Map<string, CachedImageEntry>();
	private readonly inFlight = new Map<string, Promise<HTMLImageElement>>();
	private totalPixels = 0;
	private hits = 0;
	private misses = 0;
	private inFlightDedupes = 0;
	private evictions = 0;

	constructor(
		private readonly maxPixels = DEFAULT_MAX_PIXELS,
		private readonly maxEntries = DEFAULT_MAX_ENTRIES
	) {}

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
			pending = this.fetchAndDecode(url).finally(() => {
				if (this.inFlight.get(url) === pending) this.inFlight.delete(url);
			});
			this.inFlight.set(url, pending);
		}
		if (!signal) return await pending;
		return await abortable(
			pending,
			signal,
			() => new DOMException('Media image load aborted.', 'AbortError')
		);
	}

	evict(url: string): void {
		const existing = this.entries.get(url);
		if (!existing) return;
		this.entries.delete(url);
		this.totalPixels = Math.max(0, this.totalPixels - existing.pixels);
		if (existing.objectURL) URL.revokeObjectURL(existing.objectURL);
	}

	clear(): void {
		for (const entry of this.entries.values()) {
			if (entry.objectURL) URL.revokeObjectURL(entry.objectURL);
		}
		this.entries.clear();
		this.inFlight.clear();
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

	private async fetchAndDecode(url: string): Promise<HTMLImageElement> {
		let ownedObjectURL: string | undefined;
		let imageSrc = url;
		// Local media already lives at a blob: or data: URL; decode directly without re-fetching.
		if (!url.startsWith('blob:') && !url.startsWith('data:')) {
			const response = await fetch(url, { credentials: 'include' });
			if (!response.ok) throw new Error('Media image fetch failed.');
			const blob = await response.blob();
			ownedObjectURL = URL.createObjectURL(blob);
			imageSrc = ownedObjectURL;
		}
		try {
			const image = await decodeImageURL(imageSrc);
			this.put(url, image, ownedObjectURL);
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
	if (typeof image.decode === 'function') {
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
