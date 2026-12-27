/**
 * Pure geometry helpers for in-memory compositor fast paths:
 * - detecting plain opaque solid-colour rectangle shapes that can be painted via `fillPlane`
 * - finding the strictly opaque interior band of a rounded-rect / subpixel-edged layer
 * - finding full-width horizontal bands completely occluded by a higher opaque layer
 */
import type { TimelineItem } from '../project/types';
import { isPlainItem } from './picture-layers';
import { isAlphaFrameFormat } from './planar-frame-reader';
import { planarPlacement } from './planar-placement';
import type { PixelRect } from './planar-picture';
import type { PictureLayer } from './video-picture-composer';

const EDGE_TOLERANCE = 1e-3;
const MIN_FAST_BAND_PIXELS = 16;
const HEX_RGB_PATTERN = /^#[\da-f]{6}$/i;

export interface PlanarRegion {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface VerticalBand {
	top: number;
	bottom: number;
}

export interface OpaqueInnerBand {
	midTop: number;
	midBottom: number;
	innerLeft: number;
	innerRight: number;
}

/**
 * Returns the `#rrggbb` fill colour when `item` is a plain solid-fill rectangle shape with no
 * stroke inset, corner radius, gradient, shadow, rotation, or effects; otherwise null.
 */
export function solidRectangleShapeColour(item: TimelineItem): string | null {
	if (
		item.type !== 'shape' ||
		item.isMask === true ||
		(item.shapeType ?? 'rectangle') !== 'rectangle' ||
		(item.shapeCornerRadius ?? 0) > 0 ||
		item.fillEnabled === false ||
		item.fillType === 'linear' ||
		(item.strokeEnabled !== false && (item.strokeWidth ?? 0) > 0) ||
		!isPlainItem(item) ||
		(item.transform?.rotation ?? 0) % 360 !== 0
	) {
		return null;
	}
	const colour = item.fillColor ?? '#f97316';
	return HEX_RGB_PATTERN.test(colour) ? colour : null;
}

/**
 * For a clipped or rounded-corner opaque layer (`alpha === 256`), returns the largest even-aligned
 * vertical band `[midTop, midBottom)` where every interior pixel in `[innerLeft, innerRight)` has
 * mask coverage 255 in both luma and chroma. Returns null when the interior is too small to merit
 * splitting from the corner strips.
 */
export function opaqueInnerBand(
	edges: PlanarRegion,
	region: PlanarRegion,
	box: PixelRect,
	radius: number
): OpaqueInnerBand | null {
	const topEdge = radius > 0 ? Math.max(edges.top, box.y + radius - 0.5) : edges.top;
	const bottomEdge =
		radius > 0 ? Math.min(edges.bottom, box.y + box.height - radius + 0.5) : edges.bottom;
	const midTop = Math.max(region.top, Math.ceil(topEdge / 2) * 2);
	const midBottom = Math.min(region.bottom, Math.floor(bottomEdge / 2) * 2);
	const innerLeft = Math.max(region.left, Math.ceil(edges.left / 2) * 2);
	const innerRight = Math.min(region.right, Math.floor(edges.right / 2) * 2);
	if (midBottom - midTop < MIN_FAST_BAND_PIXELS || innerRight - innerLeft < MIN_FAST_BAND_PIXELS) {
		return null;
	}
	return { midTop, midBottom, innerLeft, innerRight };
}

/**
 * Returns an even-aligned full-width vertical band completely overwritten by an opaque layer
 * (such as a 16:9 front clip centered over a 9:16 blurred copy), or null when not guaranteed.
 */
export function opaqueFullWidthBand(
	layer: PictureLayer,
	width: number,
	height: number
): VerticalBand | null {
	if (!layer.source?.opaque) return null;
	if (
		typeof VideoFrame !== 'undefined' &&
		layer.source.source instanceof VideoFrame &&
		isAlphaFrameFormat(layer.source.source.format)
	)
		return null;
	const placement = planarPlacement(layer, width, height);
	// A steadied picture turns inside its place, so its edges are not the edges computed here.
	if (!placement || placement.alpha < 1 || placement.stabilization) return null;
	const { media, clip, box, radius } = placement;
	const left = Math.max(0, clip.x, box.x, Math.min(media.x, media.x + media.width));
	const right = Math.min(
		width,
		clip.x + clip.width,
		box.x + box.width,
		Math.max(media.x, media.x + media.width)
	);
	if (left > EDGE_TOLERANCE || right < width - EDGE_TOLERANCE) return null;
	const top = Math.max(0, clip.y, box.y, Math.min(media.y, media.y + media.height));
	const bottom = Math.min(
		height,
		clip.y + clip.height,
		box.y + box.height,
		Math.max(media.y, media.y + media.height)
	);
	const safeTop = radius > 0 ? Math.max(top, box.y + radius - 0.5) : top;
	const safeBottom = radius > 0 ? Math.min(bottom, box.y + box.height - radius + 0.5) : bottom;
	const evenTop = Math.max(0, Math.ceil(safeTop / 2) * 2);
	const evenBottom = Math.min(height, Math.floor(safeBottom / 2) * 2);
	if (evenBottom - evenTop < MIN_FAST_BAND_PIXELS) return null;
	return { top: evenTop, bottom: evenBottom };
}

/** Merges two vertical bands if they overlap or touch, otherwise keeps the taller band. */
export function mergeVerticalBand(
	existing: VerticalBand | null,
	incoming: VerticalBand | null
): VerticalBand | null {
	if (!incoming) return existing;
	if (!existing) return incoming;
	if (incoming.top <= existing.bottom && existing.top <= incoming.bottom) {
		return {
			top: Math.min(existing.top, incoming.top),
			bottom: Math.max(existing.bottom, incoming.bottom)
		};
	}
	return incoming.bottom - incoming.top > existing.bottom - existing.top ? incoming : existing;
}

/** Splits `region` around an occluded full-width vertical band into 0, 1, or 2 visible strips. */
export function subtractVerticalBand(
	region: PlanarRegion,
	band: VerticalBand | null
): PlanarRegion[] {
	if (!band || band.bottom <= region.top || band.top >= region.bottom) return [region];
	const strips: PlanarRegion[] = [];
	if (band.top > region.top) {
		strips.push({ ...region, bottom: Math.min(region.bottom, band.top) });
	}
	if (band.bottom < region.bottom) {
		strips.push({ ...region, top: Math.max(region.top, band.bottom) });
	}
	return strips;
}
