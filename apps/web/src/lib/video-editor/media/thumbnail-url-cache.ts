interface ThumbnailEntry {
	url?: string;
	owned?: boolean;
}

const DEFAULT_MAX_CONCURRENT_LOADS = 6;

/** Owns pending thumbnail reads and object URLs with bounded concurrency. */
export class ThumbnailUrlCache {
	#entries = new Map<string, ThumbnailEntry>();
	#queue: Array<{ id: string; entry: ThumbnailEntry }> = [];
	#inFlight = 0;
	#revision = -1;
	#disposed = false;

	constructor(
		private readonly load: (id: string) => Promise<Blob | string | null>,
		private readonly publish: (id: string, url: string | null) => void,
		private readonly maxConcurrentLoads = DEFAULT_MAX_CONCURRENT_LOADS
	) {}

	sync(ids: readonly string[], revision: number): void {
		if (this.#disposed) return;
		const active = new Set(ids);
		for (const [id, entry] of this.#entries) {
			if (revision === this.#revision && active.has(id)) continue;
			if (entry.owned && entry.url) URL.revokeObjectURL(entry.url);
			this.#entries.delete(id);
			this.publish(id, null);
		}
		this.#queue = this.#queue.filter((item) => this.#entries.get(item.id) === item.entry);
		this.#revision = revision;
		for (const id of active) {
			if (this.#entries.has(id)) continue;
			const entry: ThumbnailEntry = {};
			this.#entries.set(id, entry);
			this.#queue.push({ id, entry });
		}
		this.#pump();
	}

	#pump(): void {
		while (!this.#disposed && this.#inFlight < this.maxConcurrentLoads && this.#queue.length > 0) {
			const next = this.#queue.shift()!;
			if (this.#entries.get(next.id) !== next.entry) continue;
			this.#inFlight += 1;
			void this.load(next.id)
				.then((result) => {
					if (this.#disposed || this.#entries.get(next.id) !== next.entry) return;
					if (!result) {
						this.#entries.delete(next.id);
						return;
					}
					if (result instanceof Blob) {
						next.entry.owned = true;
						next.entry.url = URL.createObjectURL(result);
					} else next.entry.url = result;
					this.publish(next.id, next.entry.url);
				})
				.catch(() => {
					// Retry unavailable previews on the next source change or explicit refresh.
					if (this.#entries.get(next.id) === next.entry) this.#entries.delete(next.id);
				})
				.finally(() => {
					this.#inFlight -= 1;
					this.#pump();
				});
		}
	}

	dispose(): void {
		this.#disposed = true;
		this.#queue = [];
		for (const entry of this.#entries.values()) {
			if (entry.owned && entry.url) URL.revokeObjectURL(entry.url);
		}
		this.#entries.clear();
	}
}
