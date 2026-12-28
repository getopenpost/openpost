/** Where the pixels of a layer go, for drawing it in memory. */
import type { TimelineItem } from '../project/types';
import { hasCropFeather } from './crop-layout';
import { motionFrameOf } from '../motion/frame-state';
import { isPlainlyPlaced } from './picture-layers';
import type { PlanarPlacement } from './planar-compositor';
import { planarEffects } from './planar-effects';
import { isAlphaFrameFormat } from './planar-frame-reader';
import type { PixelRect } from './planar-picture';
import { mediaDrawGeometry } from './render-geometry';
import type { PictureLayer, PictureLayerSource } from './video-picture-composer';

const EDGE_TOLERANCE = 1e-3;

type PlacedLayer = Omit<PictureLayer, 'source'> & {
	source: Pick<PictureLayerSource, 'width' | 'height'> | null;
};

/**
 * Null when the layer is turned, blended or cut in a way only the canvas draws. Its shadow and
 * pointer are not part of this.
 */
export function planarPlacement(
	{ source, item, alpha, masks }: PlacedLayer,
	width: number,
	height: number
): PlanarPlacement | null {
	const transform = item.transform ?? {};
	if (!source || masks?.length || !isPlainlyPlaced(item) || (transform.rotation ?? 0) % 360 !== 0)
		return null;
	const effects = planarEffects(item.effects);
	if (!effects) return null;
	const geometry = mediaDrawGeometry(item, source.width, source.height, width, height);
	if (hasCropFeather(geometry.featherPixels)) return null;
	const scaleX = (transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1);
	const scaleY = (transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1);
	const radius = Math.min(
		Math.max(0, transform.cornerRadius ?? 0),
		geometry.drawWidth / 2,
		geometry.drawHeight / 2
	);
	if (radius > 0 && Math.abs(Math.abs(scaleX) - Math.abs(scaleY)) > EDGE_TOLERANCE) return null;
	const { mediaRect, viewportRect } = geometry;
	/** Negative sizes for mirrored layers. */
	const placed = (rect: PixelRect): PixelRect => ({
		x: geometry.centerX + (rect.x - geometry.anchorX) * scaleX,
		y: geometry.centerY + (rect.y - geometry.anchorY) * scaleY,
		width: rect.width * scaleX,
		height: rect.height * scaleY
	});
	const left = Math.max(mediaRect.x, viewportRect.x);
	const top = Math.max(mediaRect.y, viewportRect.y);
	const unitX = mediaRect.width / geometry.sourceWidth;
	const unitY = mediaRect.height / geometry.sourceHeight;
	const motion = motionFrameOf(item);
	const stab = motion?.stabilization ?? null;
	const hideAreas = motion?.hideAreas?.length ? motion.hideAreas : undefined;
	const baseMedia = {
		x: mediaRect.x - geometry.sourceX * unitX,
		y: mediaRect.y - geometry.sourceY * unitY,
		width: source.width * unitX,
		height: source.height * unitY
	};
	const rotatedStab = stab && Math.abs(stab.rotationDeg) >= 1e-5 ? stab : undefined;
	// Pure translation + scale stabilization folds directly into the placed media rect.
	const effectiveMedia =
		stab && !rotatedStab
			? (() => {
					const cx = mediaRect.x + mediaRect.width * 0.5;
					const cy = mediaRect.y + mediaRect.height * 0.5;
					const sx = cx + stab.scale * (baseMedia.x - cx + stab.tx * mediaRect.width);
					const sy = cy + stab.scale * (baseMedia.y - cy + stab.ty * mediaRect.height);
					return {
						x: sx,
						y: sy,
						width: baseMedia.width * stab.scale,
						height: baseMedia.height * stab.scale
					};
				})()
			: baseMedia;
	return {
		media: placed(effectiveMedia),
		clip: upright(
			placed({
				x: left,
				y: top,
				width: Math.min(mediaRect.x + mediaRect.width, viewportRect.x + viewportRect.width) - left,
				height: Math.min(mediaRect.y + mediaRect.height, viewportRect.y + viewportRect.height) - top
			})
		),
		box: upright(placed({ x: 0, y: 0, width: geometry.drawWidth, height: geometry.drawHeight })),
		radius: radius * Math.abs(scaleX),
		alpha,
		stabilization: rotatedStab,
		hideAreas,
		...effects
	};
}

function upright({ x, y, width, height }: PixelRect): PixelRect {
	return {
		x: Math.min(x, x + width),
		y: Math.min(y, y + height),
		width: Math.abs(width),
		height: Math.abs(height)
	};
}

/** Nothing below shows. */
export function fillsPicture(placement: PlanarPlacement, width: number, height: number): boolean {
	const { clip, box, radius, alpha } = placement;
	return (
		alpha === 1 &&
		radius === 0 &&
		[clip, box].every(
			(rect) =>
				rect.x <= EDGE_TOLERANCE &&
				rect.y <= EDGE_TOLERANCE &&
				rect.x + rect.width >= width - EDGE_TOLERANCE &&
				rect.y + rect.height >= height - EDGE_TOLERANCE
		)
	);
}

/** The source as it is, pixel for pixel. */
export function showsWholeSource(
	placement: PlanarPlacement,
	width: number,
	height: number
): boolean {
	const { media } = placement;
	return (
		!placement.blur &&
		!placement.look &&
		!placement.stabilization &&
		!placement.hideAreas?.length &&
		fillsPicture(placement, width, height) &&
		Math.abs(media.x) < EDGE_TOLERANCE &&
		Math.abs(media.y) < EDGE_TOLERANCE &&
		Math.abs(media.width - width) < EDGE_TOLERANCE &&
		Math.abs(media.height - height) < EDGE_TOLERANCE
	);
}

/** Whether nothing below this layer shows. False when that is not certain. */
export function hidesPicture(layer: PictureLayer, width: number, height: number): boolean {
	if (!layer.source?.opaque) return false;
	if (
		typeof VideoFrame !== 'undefined' &&
		layer.source.source instanceof VideoFrame &&
		isAlphaFrameFormat(layer.source.source.format)
	)
		return false;
	const placement = planarPlacement(layer, width, height);
	return placement !== null && fillsPicture(placement, width, height);
}
