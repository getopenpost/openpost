/** Which timeline items can be put into a decoded or coded picture without drawing the whole of it. */
import { isNonNormalBlend } from '../effects/gpu/blend-modes';
import { hasUnknownItemFields } from '../export/item-safety';
import { hasCornerPin } from '../preview/corner-pin';
import type { TimelineItem } from '../project/types';

const COVER_TYPES: ReadonlySet<TimelineItem['type']> = new Set([
	'text',
	'subtitle',
	'shape',
	'image'
]);

/** Picture-in-picture video covers up to this share of the canvas can be spliced onto a base clip. */
export const MAX_PIP_VIDEO_COVER_SHARE = 0.35;

/** Drawn as it is: no effect, shadow, pin or blend that involves its surroundings. */
export function isPlainItem(item: TimelineItem): boolean {
	return (
		!hasUnknownItemFields(item) &&
		!item.stabilization?.enabled &&
		!item.hideAreas?.some((area) => area.enabled !== false) &&
		!item.effects?.some((effect) => effect.enabled) &&
		!item.clipShadow &&
		isPlainlyPlaced(item)
	);
}

/** Its own pixels go where it is, whatever effects do to them and whatever is around it. */
export function isPlainlyPlaced(item: TimelineItem): boolean {
	return !isNonNormalBlend(item.blendMode ?? 'normal') && !hasCornerPin(item.cornerPin);
}

/** A plain small picture-in-picture video clip that only hides a corner of the canvas. */
export function isSmallVideoCover(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number
): boolean {
	if (
		item.type !== 'video' ||
		item.isMask ||
		item.demo ||
		item.callout ||
		item.keyframes?.width ||
		item.keyframes?.height ||
		item.keyframes?.scaleX ||
		item.keyframes?.scaleY ||
		item.vectorKeyframes ||
		item.motionLayers?.length ||
		!isPlainItem(item) ||
		canvasWidth <= 0 ||
		canvasHeight <= 0
	)
		return false;
	const width = item.transform?.width ?? item.sourceWidth ?? canvasWidth;
	const height = item.transform?.height ?? item.sourceHeight ?? canvasHeight;
	const area =
		Math.abs(width * (item.transform?.scaleX ?? 1)) *
		Math.abs(height * (item.transform?.scaleY ?? 1));
	return area > 0 && area <= canvasWidth * canvasHeight * MAX_PIP_VIDEO_COVER_SHARE;
}

/** Usually hides only part of the picture, so the rest of it can stay as it is. */
export function isSmallCover(
	item: TimelineItem,
	canvasWidth?: number,
	canvasHeight?: number
): boolean {
	if (COVER_TYPES.has(item.type)) return true;
	return (
		canvasWidth !== undefined &&
		canvasHeight !== undefined &&
		isSmallVideoCover(item, canvasWidth, canvasHeight)
	);
}
