import { computeImageGeometry, type ImageEditorImageGeometry } from './image-geometry';
import {
	releaseImagePixelCache,
	type ImagePixelCache,
	type ImagePixelRenderer,
	type ImagePixels
} from './image-pixels';
import type { PhotoSource } from './photo-source';
import type { ImageEditorLayer } from './types';

/** What one image layer draws: its photo, cropped and adjusted at the size it is shown. */
export class LayerPhoto {
	private source: PhotoSource | null = null;
	private geometry: ImageEditorImageGeometry;
	private ungraded = false;
	private cache: ImagePixelCache = {};
	private drawn: { key: string; scale: number; pixels: ImagePixels } | null = null;

	/** `exact` keeps every pixel of the photo, whatever size the layer has. Exports need it. */
	constructor(
		private readonly renderer: ImagePixelRenderer,
		private layer: ImageEditorLayer,
		private readonly exact: boolean
	) {
		this.geometry = this.measure();
	}

	get photo(): PhotoSource | null {
		return this.source;
	}

	setPhoto(source: PhotoSource | null): ImageEditorImageGeometry {
		this.source = source;
		this.forget();
		return (this.geometry = this.measure());
	}

	update(layer: ImageEditorLayer, ungraded: boolean): ImageEditorImageGeometry {
		this.layer = layer;
		this.ungraded = ungraded;
		return (this.geometry = this.measure());
	}

	/** Drops the prepared pixels, which the next draw makes again. */
	forget(): void {
		releaseImagePixelCache(this.cache);
		this.drawn = null;
	}

	/** True when this photo's live output canvas is already prepared at screen size. */
	isScreenCached(zoom: number): boolean {
		if (this.exact || !this.source) return false;
		return Boolean(this.pixels(this.source, zoom).exactScreen);
	}

	/** Fills the layer's box, centred on the origin. `zoom` is how large a page pixel is drawn. */
	draw(context: CanvasRenderingContext2D, zoom: number): void {
		const pixels = this.source && this.pixels(this.source, zoom);
		if (!pixels) return;
		const { width, height } = this.geometry;
		if (!this.exact) {
			const downscale = pixels.width > width * zoom * 1.5 || pixels.height > height * zoom * 1.5;
			context.imageSmoothingQuality = downscale ? 'medium' : 'low';
		}
		context.drawImage(
			pixels.image,
			pixels.x,
			pixels.y,
			pixels.width,
			pixels.height,
			-width / 2,
			-height / 2,
			width,
			height
		);
	}

	private measure(): ImageEditorImageGeometry {
		const { image, transform } = this.layer;
		// Until the photo arrives, the size saved with the layer places it.
		return computeImageGeometry(
			this.layer,
			Math.max(1, this.source?.width ?? (image?.source_width || transform.width)),
			Math.max(1, this.source?.height ?? (image?.source_height || transform.height))
		);
	}

	private pixels(source: PhotoSource, zoom: number): ImagePixels {
		const { geometry, ungraded, exact } = this;
		const value = this.layer.image!;
		const scale = exact ? 1 : Math.max(Math.abs(geometry.scaleX), Math.abs(geometry.scaleY)) * zoom;
		const key = JSON.stringify([
			value.adjustments,
			value.lens_effect,
			value.color_grade_version,
			geometry.cropX,
			geometry.cropY,
			geometry.width,
			geometry.height,
			ungraded
		]);
		const { drawn } = this;
		// Slightly sharper pixels than asked for also serve the smaller copies hit tests draw.
		if (drawn?.key === key && drawn.scale >= scale * 0.999 && drawn.scale <= scale * 2)
			return drawn.pixels;
		const pixels = exact
			? this.renderer.full(source, value, geometry, ungraded)
			: this.renderer.shown(source, value, geometry, scale, this.cache, ungraded);
		this.drawn = { key, scale, pixels };
		return pixels;
	}
}
