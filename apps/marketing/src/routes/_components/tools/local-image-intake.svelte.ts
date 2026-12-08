import { onDestroy } from 'svelte';
import { decodeLocalImage, localImageMessage } from './local-image';

export type LocalImageLoad =
	| { kind: 'loaded' }
	| { kind: 'failed'; message: string }
	/** A newer load or a reset replaced this one; leave the tool's state alone. */
	| { kind: 'stale' };

/**
 * The decoded image behind a local image tool. Only the newest load commits,
 * every replaced or abandoned bitmap is closed, and unmounting the owning
 * component releases the current one. Create it during component setup.
 */
export class LocalImageIntake {
	bitmap = $state.raw<ImageBitmap | null>(null);
	readonly width = $derived(this.bitmap?.width ?? 0);
	readonly height = $derived(this.bitmap?.height ?? 0);
	#version = 0;

	constructor() {
		onDestroy(() => {
			this.#version++;
			this.bitmap?.close();
		});
	}

	/**
	 * Decodes `file`, makes it the current image and runs `commit` in the same
	 * task, so state derived from the image changes with it. A failed decode or
	 * `commit` keeps the previous image.
	 */
	async load(file: File, commit: (bitmap: ImageBitmap) => void): Promise<LocalImageLoad> {
		const version = ++this.#version;
		let pending: ImageBitmap | null = null;
		try {
			pending = await decodeLocalImage(file);
			if (version !== this.#version) return { kind: 'stale' };
			const previous = this.bitmap;
			this.bitmap = pending;
			try {
				commit(pending);
			} catch (reason) {
				this.bitmap = previous;
				throw reason;
			}
			pending = null;
			previous?.close();
			return { kind: 'loaded' };
		} catch (reason) {
			if (version !== this.#version) return { kind: 'stale' };
			return { kind: 'failed', message: localImageMessage(reason) };
		} finally {
			pending?.close();
		}
	}

	/** Drops the current image and supersedes any load in flight. */
	reset(): void {
		this.#version++;
		this.bitmap?.close();
		this.bitmap = null;
	}
}
