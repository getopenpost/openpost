import { hasEditorColorGrade, type EditorColorGrade } from '#lib/editor-color-grade/model.ts';
import {
	IMAGE_COLOR_GRADE_VERSION,
	ImageGradeRenderer,
	type ImageGradeGpu
} from '#lib/editor-color-grade/image-grade.ts';
import type { EditorColorRenderOptions } from '#lib/editor-color-grade/rendering.ts';
import {
	acquireSharedGpuCompositor,
	liveSharedGpuCompositor,
	releaseSharedGpuCompositor
} from '#lib/video-editor/effects/gpu/shared-gpu-compositor.ts';
import type { FabricModule } from './fabric-types';
import { clamp, type ImageEditorImageGeometry } from './image-geometry';
import { renderImageEditorLensEffect } from './lens-effects';
import type { PhotoSource } from './photo-source';
import type { ImageEditorLayer } from './types';

type ImageValue = NonNullable<ImageEditorLayer['image']>;
type ImageFilter = InstanceType<FabricModule['filters']['BaseFilter']>;
type Pixels = HTMLCanvasElement | PhotoSource['image'];

/** A picture and the part of it that fills the layer. */
export interface ImagePixels {
	image: Pixels;
	x: number;
	y: number;
	width: number;
	height: number;
}

interface CachedPixels {
	key: string;
	source: PhotoSource['image'];
	canvas: HTMLCanvasElement;
}

/** What one layer keeps between edits, so a color step starts from its resized picture. */
export interface ImagePixelCache {
	resized?: CachedPixels;
	lens?: CachedPixels;
}

type PhotoCrop = Pick<ImageEditorImageGeometry, 'cropX' | 'cropY' | 'width' | 'height'>;

function photoRegion(source: PhotoSource, crop: PhotoCrop): ImagePixels {
	const { image } = source;
	// A photo drawn from a smaller copy keeps its crop in its own pixels.
	const scaleX = image.width / source.width;
	const scaleY = image.height / source.height;
	return {
		image,
		x: crop.cropX * scaleX,
		y: crop.cropY * scaleY,
		width: Math.min(crop.width, source.width - crop.cropX) * scaleX,
		height: Math.min(crop.height, source.height - crop.cropY) * scaleY
	};
}

/** How far Fabric's blur reaches from a pixel, in pixels, when its shortest side is one long. */
const BLUR_REACH = 0.12;
/** A blur that reaches this far leaves nothing a smaller copy would lose. */
const ENOUGH_REACH = 8;

/** How much smaller a blurred photo can be made without a visible difference. */
function blurDetail(source: PhotoSource, value: ImageValue, scale: number): number {
	const blur = value.adjustments.blur * BLUR_REACH;
	const reach = blur * Math.min(source.width, source.height) * Math.min(1, scale);
	return reach > ENOUGH_REACH ? ENOUGH_REACH / reach : 1;
}

function newCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Canvas drawing is unavailable.');
	return [canvas, context];
}

/** Turns a photo and its adjustments into the pixels a layer shows. */
export class ImagePixelRenderer {
	private gpu: ReturnType<typeof acquireSharedGpuCompositor> = null;
	private readonly grader = new ImageGradeRenderer((): ImageGradeGpu | null => {
		this.gpu = this.gpu ? liveSharedGpuCompositor(this.gpu) : acquireSharedGpuCompositor();
		return this.gpu;
	});

	constructor(private readonly fabric: FabricModule) {}

	dispose(): void {
		if (this.gpu) releaseSharedGpuCompositor();
		this.gpu = null;
		this.grader.dispose();
	}

	/** The layer's crop at the photo's own size. Exports and full resolution reads use this. */
	full(
		source: PhotoSource,
		value: ImageValue,
		geometry: ImageEditorImageGeometry,
		ungraded = false
	): ImagePixels {
		const image = this.adjusted(source, value, ungraded);
		return photoRegion({ ...source, image }, geometry);
	}

	/** The same crop resized to `scale` (at most 1) first, so work follows what is shown. */
	shown(
		source: PhotoSource,
		value: ImageValue,
		geometry: ImageEditorImageGeometry,
		scale: number,
		cache: ImagePixelCache,
		ungraded = false
	): ImagePixels {
		if (value.lens_effect) {
			// Lens effects look for highlights in the pixels, so a smaller photo would move them.
			const image = this.lensPixels(source, value, cache, ungraded);
			return this.resized({ ...source, image }, geometry, scale, cache);
		}
		const adjustments = ungraded ? null : value.adjustments;
		const graded =
			adjustments &&
			value.color_grade_version === IMAGE_COLOR_GRADE_VERSION &&
			hasEditorColorGrade(adjustments);
		const filters = adjustments ? this.filters(value) : [];
		if (!graded && filters.length === 0) return photoRegion(source, geometry);
		// Blur mixes neighbouring pixels and its radius follows the whole photo.
		const region = adjustments?.blur
			? { cropX: 0, cropY: 0, width: source.width, height: source.height }
			: geometry;
		const base = this.resized(source, region, scale * blurDetail(source, value, scale), cache);
		let image = base.image;
		if (graded)
			// Nothing draws on a resized picture again, so its token never changes.
			image = this.grade(image, base.width, base.height, adjustments, { sourceToken: 'resized' });
		if (filters.length > 0) image = this.filter(image, base.width, base.height, filters);
		if (region === geometry) return { ...base, image };
		const scaleX = base.width / source.width;
		const scaleY = base.height / source.height;
		return {
			image,
			x: geometry.cropX * scaleX,
			y: geometry.cropY * scaleY,
			width: geometry.width * scaleX,
			height: geometry.height * scaleY
		};
	}

	/** Grades everything drawn on a canvas in place. */
	gradeCanvas(canvas: HTMLCanvasElement, grade: EditorColorGrade): boolean {
		const { width, height } = canvas;
		const rendered = this.grader.render(canvas, width, height, grade);
		const context = rendered && canvas.getContext('2d');
		if (!context) return false;
		context.save();
		context.resetTransform();
		context.clearRect(0, 0, width, height);
		context.drawImage(rendered, 0, 0, width, height);
		context.restore();
		return true;
	}

	private adjusted(source: PhotoSource, value: ImageValue, ungraded: boolean): Pixels {
		const { width, height } = source;
		let image: Pixels = source.image;
		if (!ungraded) {
			const { adjustments } = value;
			if (
				value.color_grade_version === IMAGE_COLOR_GRADE_VERSION &&
				hasEditorColorGrade(adjustments)
			)
				image = this.grade(image, width, height, adjustments);
			const filters = this.filters(value);
			if (filters.length > 0) image = this.filter(image, width, height, filters);
		}
		return value.lens_effect
			? renderImageEditorLensEffect(image, width, height, value.lens_effect)
			: image;
	}

	private lensPixels(
		source: PhotoSource,
		value: ImageValue,
		cache: ImagePixelCache,
		ungraded: boolean
	): HTMLCanvasElement {
		const key = JSON.stringify([value.lens_effect, value.adjustments, ungraded]);
		if (cache.lens?.key !== key || cache.lens.source !== source.image) {
			// SAFETY: a lens effect always draws on a canvas of its own.
			const canvas = this.adjusted(source, value, ungraded) as HTMLCanvasElement;
			cache.lens = { key, source: source.image, canvas };
		}
		return cache.lens.canvas;
	}

	/** A region of the photo at the size it is shown. Regions shown near full size stay as they are. */
	private resized(
		source: PhotoSource,
		region: PhotoCrop,
		scale: number,
		cache: ImagePixelCache
	): ImagePixels {
		const from = photoRegion(source, region);
		const width = Math.max(1, Math.min(Math.ceil(region.width * scale), Math.ceil(from.width)));
		const height = Math.max(1, Math.min(Math.ceil(region.height * scale), Math.ceil(from.height)));
		const key = [from.x, from.y, from.width, from.height, width, height].join();
		if (cache.resized?.key !== key || cache.resized.source !== source.image) {
			const [canvas, context] = newCanvas(width, height);
			context.imageSmoothingQuality = from.width > width * 2 ? 'medium' : 'low';
			context.drawImage(source.image, from.x, from.y, from.width, from.height, 0, 0, width, height);
			cache.resized = { key, source: source.image, canvas };
		}
		return { image: cache.resized.canvas, x: 0, y: 0, width, height };
	}

	private grade(
		source: Pixels,
		width: number,
		height: number,
		adjustments: EditorColorGrade,
		options?: EditorColorRenderOptions
	): HTMLCanvasElement {
		const rendered = this.grader.render(source, width, height, adjustments, options);
		if (!rendered) throw new Error('Color grading failed.');
		const [canvas, context] = newCanvas(width, height);
		context.drawImage(rendered, 0, 0, width, height);
		return canvas;
	}

	private filter(
		source: Pixels,
		width: number,
		height: number,
		filters: ImageFilter[]
	): HTMLCanvasElement {
		const { getFilterBackend, initFilterBackend, setFilterBackend } = this.fabric;
		let backend = getFilterBackend();
		if ('gl' in backend && backend.gl?.isContextLost()) {
			backend = initFilterBackend();
			setFilterBackend(backend);
		}
		// Its own 4096 x 4096 canvas is slow to copy back, and too small for the widest photos.
		if ('gl' in backend && (backend.canvas.width !== width || backend.canvas.height !== height))
			Object.assign(backend.canvas, { width, height });
		const [canvas] = newCanvas(width, height);
		backend.applyFilters(filters, source, width, height, canvas);
		return canvas;
	}

	/** Grade version 1 replaced every filter here except blur. */
	private filters(value: ImageValue): ImageFilter[] {
		const { filters: fabric } = this.fabric;
		const adjustment = value.adjustments;
		const filters: ImageFilter[] = [];
		if (value.color_grade_version !== IMAGE_COLOR_GRADE_VERSION) {
			if (adjustment.brightness || adjustment.exposure)
				filters.push(
					new fabric.Brightness({
						brightness: clamp(adjustment.brightness + adjustment.exposure * 0.6, -1, 1)
					})
				);
			if (adjustment.contrast)
				filters.push(new fabric.Contrast({ contrast: clamp(adjustment.contrast, -1, 1) }));
			if (adjustment.vibrance)
				filters.push(new fabric.Vibrance({ vibrance: clamp(adjustment.vibrance, -1, 1) }));
			if (adjustment.saturation)
				filters.push(new fabric.Saturation({ saturation: clamp(adjustment.saturation, -1, 1) }));
			if (adjustment.hue)
				filters.push(new fabric.HueRotation({ rotation: clamp(adjustment.hue, -1, 1) }));
			if (adjustment.temperature || adjustment.tint) {
				const warm = clamp((adjustment.temperature ?? 0) * 0.18, -0.18, 0.18);
				const tint = clamp((adjustment.tint ?? 0) * 0.14, -0.14, 0.14);
				const red = 1 + warm + tint * 0.35;
				const blue = 1 - warm + tint * 0.35;
				filters.push(
					new fabric.ColorMatrix({
						// prettier-ignore
						matrix: [red, 0, 0, 0, 0, 0, 1 - tint, 0, 0, 0, 0, 0, blue, 0, 0, 0, 0, 0, 1, 0]
					})
				);
			}
			if (adjustment.highlights || adjustment.shadows) {
				const shadowLift = clamp(adjustment.shadows * 0.3, -0.3, 0.3);
				const highlightShift = clamp(adjustment.highlights * 0.25, -0.25, 0.25);
				const gamma = clamp(1 - shadowLift + highlightShift, 0.2, 2.2);
				filters.push(new fabric.Gamma({ gamma: [gamma, gamma, gamma] }));
			}
		}
		if (adjustment.blur) filters.push(new fabric.Blur({ blur: clamp(adjustment.blur, 0, 1) }));
		return filters.filter((filter) => !filter.isNeutralState());
	}
}
