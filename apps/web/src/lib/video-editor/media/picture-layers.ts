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

/** Usually hides only part of the picture, so the rest of it can stay as it is. */
export function isSmallCover(item: TimelineItem): boolean {
	return COVER_TYPES.has(item.type);
}
