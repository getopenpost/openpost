import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { imageEditorAnimationFrame, IMAGE_EDITOR_ANIMATION_LIMITS } from './animation';
import { ImageEditorAnimationError } from './animation-error';
import { readImageEditorGif } from './gif-client';
import type { ImageEditorGifInfo } from './gif-source';
import type { PhotoSource } from './photo-source';
import type { ImageEditorLayer, ImageEditorPage } from './types';

/** The decoded frames of a page's animated layers, and which one shows now. */
export class GifFrames {
	private readonly sources = new Map<string, ImageEditorGifInfo & { pixels: ArrayBuffer[] }>();
	private timeMs = 0;
	private overrides: Readonly<Record<string, number>> = {};

	show(timeMs: number, overrides: Readonly<Record<string, number>> = {}): void {
		this.timeMs = timeMs;
		this.overrides = overrides;
	}

	retainOnly(page: ImageEditorPage): void {
		const used = new Set(
			page.layers.flatMap((layer) => (layer.image?.animation ? [layer.image.media_id] : []))
		);
		for (const id of this.sources.keys()) if (!used.has(id)) this.sources.delete(id);
	}

	clear(): void {
		this.sources.clear();
	}

	sourceIndex(layer: ImageEditorLayer): number {
		const animation = layer.image!.animation!;
		const override = this.overrides[layer.id];
		const index =
			override === undefined
				? imageEditorAnimationFrame(animation, this.timeMs)
				: Math.min(animation.frames.length - 1, Math.max(0, override));
		return animation.frames[index].source_index;
	}

	async load(layer: ImageEditorLayer, signal: AbortSignal): Promise<PhotoSource> {
		const mediaID = layer.image!.media_id;
		let source = this.sources.get(mediaID);
		if (!source) {
			const response = await fetch(getAuthenticatedMediaURL(`/media/${mediaID}`), {
				credentials: 'include',
				signal
			});
			if (!response.ok) throw new ImageEditorAnimationError('missing_media');
			source = await readImageEditorGif(await response.blob(), true, signal);
			signal.throwIfAborted();
			let pixels = source.width * source.height * source.pixels.length;
			for (const gif of this.sources.values()) pixels += gif.width * gif.height * gif.pixels.length;
			if (pixels > IMAGE_EDITOR_ANIMATION_LIMITS.maxDecodedPixels)
				throw new ImageEditorAnimationError('source_limit');
			this.sources.set(mediaID, source);
		}
		const { width, height } = source;
		const pixels = source.pixels[this.sourceIndex(layer)];
		if (!pixels) throw new ImageEditorAnimationError('frame_missing');
		const image = document.createElement('canvas');
		image.width = width;
		image.height = height;
		image
			.getContext('2d')!
			.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
		return { image, width, height };
	}
}
