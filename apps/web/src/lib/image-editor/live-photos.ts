import { photoHasLevel, type PhotoSource } from './photo-source';
import type { ImageEditorLayer } from './types';

interface LivePhotoOptions {
	load(layer: ImageEditorLayer, level: number, signal: AbortSignal): Promise<PhotoSource | null>;
	onReady(layerID: string, mediaID: string, photo: PhotoSource): void;
	/** Runs whenever a photo is asked for or has arrived. */
	onChange(): void;
}

/** Photos the open page still waits for. A layer keeps what it has until a sharper copy arrives. */
export class LivePhotos {
	private readonly pending = new Map<string, { mediaID: string; level: number }>();
	private abort = new AbortController();
	private settled: Array<() => void> = [];

	constructor(private readonly options: LivePhotoOptions) {}

	request(layer: ImageEditorLayer, current: PhotoSource | null, level: number): void {
		const mediaID = layer.image?.media_id;
		if (!mediaID || (current && photoHasLevel(current, level))) return;
		const waiting = this.pending.get(layer.id);
		if (waiting?.mediaID === mediaID && waiting.level <= level) return;
		const entry = { mediaID, level };
		this.pending.set(layer.id, entry);
		void this.load(layer, entry);
	}

	isPending(layerID: string): boolean {
		return this.pending.has(layerID);
	}

	/** Resolves once nothing is on its way. */
	whenSettled(): Promise<void> {
		if (this.pending.size === 0) return Promise.resolve();
		return new Promise((resolve) => this.settled.push(resolve));
	}

	cancel(): void {
		this.abort.abort();
		this.abort = new AbortController();
		this.pending.clear();
		this.changed();
	}

	private async load(
		layer: ImageEditorLayer,
		entry: { mediaID: string; level: number }
	): Promise<void> {
		const photo = await this.options.load(layer, entry.level, this.abort.signal).catch(() => null);
		if (this.pending.get(layer.id) !== entry) return;
		this.pending.delete(layer.id);
		if (photo) this.options.onReady(layer.id, entry.mediaID, photo);
		this.changed();
	}

	private changed(): void {
		this.options.onChange();
		if (this.pending.size > 0) return;
		for (const resolve of this.settled.splice(0)) resolve();
	}
}
