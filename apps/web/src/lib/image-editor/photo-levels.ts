import type { PhotoLevelRequest, PhotoLevelResponse } from './photo-levels.worker';

export interface PhotoLevel {
	image: ImageBitmap;
	/** The photo's own size, whatever the size of `image`. */
	width: number;
	height: number;
}

interface PendingLevel {
	resolve(level: PhotoLevel): void;
	reject(error: Error): void;
}

const WORKER_IDLE_MS = 10_000;

/** Large photos reduced to a half, a quarter and so on, decoded and scaled in a worker. */
export class PhotoLevels {
	/** The sharpest copy of each photo, least recently used first. */
	private readonly ready = new Map<string, { level: number; photo: PhotoLevel }>();
	private readonly loading = new Map<string, Promise<PhotoLevel>>();
	private readonly requests = new Map<number, PendingLevel>();
	private worker: Worker | null = null;
	private idleTimer?: ReturnType<typeof setTimeout>;
	private nextID = 0;
	private pixels = 0;
	private generation = 0;
	decodes = 0;

	constructor(private readonly maxPixels = 32_000_000) {}

	/** The copy already here, even when a sharper one was asked for. */
	peek(url: string): PhotoLevel | undefined {
		return this.ready.get(url)?.photo;
	}

	load(url: string, level: number): Promise<PhotoLevel> {
		const ready = this.ready.get(url);
		if (ready && ready.level <= level) {
			this.ready.delete(url);
			this.ready.set(url, ready);
			return Promise.resolve(ready.photo);
		}
		const key = `${level} ${url}`;
		let pending = this.loading.get(key);
		if (!pending) {
			const generation = this.generation;
			pending = this.request(url, level)
				.then((photo) => {
					if (generation === this.generation && this.loading.has(key)) this.keep(url, level, photo);
					return photo;
				})
				.finally(() => this.loading.delete(key));
			this.loading.set(key, pending);
		}
		return pending;
	}

	evict(url: string): void {
		this.forget(url);
		for (const key of this.loading.keys())
			if (key.slice(key.indexOf(' ') + 1) === url) this.loading.delete(key);
	}

	clear(): void {
		this.generation += 1;
		this.ready.clear();
		this.loading.clear();
		this.pixels = 0;
	}

	get retainedPixels(): number {
		return this.pixels;
	}

	private keep(url: string, level: number, photo: PhotoLevel): void {
		const known = this.ready.get(url);
		if (known && known.level <= level) return;
		// Only the sharpest copy is worth its memory. Layers still drawing an old one keep it alive.
		this.forget(url);
		this.ready.set(url, { level, photo });
		this.pixels += pixelsIn(photo);
		for (const oldest of this.ready.keys()) {
			if (this.pixels <= this.maxPixels || oldest === url) break;
			this.forget(oldest);
		}
	}

	private forget(url: string): void {
		const known = this.ready.get(url);
		if (!known) return;
		this.pixels -= pixelsIn(known.photo);
		this.ready.delete(url);
	}

	private request(url: string, level: number): Promise<PhotoLevel> {
		clearTimeout(this.idleTimer);
		this.worker ??= this.startWorker();
		const id = this.nextID++;
		this.decodes += 1;
		return new Promise((resolve, reject) => {
			this.requests.set(id, { resolve, reject });
			const message: PhotoLevelRequest = { id, url: new URL(url, location.href).href, level };
			this.worker!.postMessage(message);
		});
	}

	private startWorker(): Worker {
		const worker = new Worker(new URL('./photo-levels.worker.ts', import.meta.url), {
			type: 'module'
		});
		worker.onmessage = ({ data }: MessageEvent<PhotoLevelResponse>) => {
			const pending = this.requests.get(data.id);
			this.requests.delete(data.id);
			if ('error' in data) pending?.reject(new Error(data.error));
			else pending?.resolve(data);
			if (this.requests.size === 0)
				this.idleTimer = setTimeout(() => this.stopWorker(), WORKER_IDLE_MS);
		};
		worker.onerror = () => {
			this.stopWorker();
			for (const pending of this.requests.values())
				pending.reject(new Error('Photo decoding failed.'));
			this.requests.clear();
		};
		return worker;
	}

	private stopWorker(): void {
		this.worker?.terminate();
		this.worker = null;
	}
}

function pixelsIn({ image }: PhotoLevel): number {
	return image.width * image.height;
}
