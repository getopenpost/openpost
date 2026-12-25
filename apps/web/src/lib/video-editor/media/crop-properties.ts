import {
	DEFAULT_PROJECT_HEIGHT,
	DEFAULT_PROJECT_WIDTH
} from '#lib/video-editor/project/project-presets.ts';
import type {
	CropSettings,
	KeyframeProperty,
	TimelineItem
} from '#lib/video-editor/project/types.ts';

export type CropKeyframeProperty = Extract<
	KeyframeProperty,
	'cropLeft' | 'cropRight' | 'cropTop' | 'cropBottom' | 'cropSoftness'
>;

export interface CropSourceDimensions {
	width: number;
	height: number;
}

const MAX_EDGE_SUM = 0.999;

export function cropSourceDimensions(
	item: TimelineItem,
	fallbackWidth = DEFAULT_PROJECT_WIDTH,
	fallbackHeight = DEFAULT_PROJECT_HEIGHT
): CropSourceDimensions {
	return {
		width: Math.max(
			1,
			item.compositionWidth ?? item.sourceWidth ?? item.transform?.width ?? fallbackWidth
		),
		height: Math.max(
			1,
			item.compositionHeight ?? item.sourceHeight ?? item.transform?.height ?? fallbackHeight
		)
	};
}

export function cropSoftnessReferenceDimension(dimensions: CropSourceDimensions): number {
	return Math.max(1, Math.min(dimensions.width, dimensions.height));
}

export function cropPropertyValuePixels(
	crop: CropSettings | undefined,
	property: CropKeyframeProperty,
	dimensions: CropSourceDimensions
): number {
	switch (property) {
		case 'cropLeft':
			return clamp01(crop?.left ?? 0) * dimensions.width;
		case 'cropRight':
			return clamp01(crop?.right ?? 0) * dimensions.width;
		case 'cropTop':
			return clamp01(crop?.top ?? 0) * dimensions.height;
		case 'cropBottom':
			return clamp01(crop?.bottom ?? 0) * dimensions.height;
		case 'cropSoftness':
			return clampSigned01(crop?.softness ?? 0) * cropSoftnessReferenceDimension(dimensions);
	}
}

export function cropWithPropertyPixels(
	crop: CropSettings | undefined,
	property: CropKeyframeProperty,
	pixels: number,
	dimensions: CropSourceDimensions
): CropSettings {
	return cropWithPropertiesPixels(crop, { [property]: pixels }, dimensions);
}

/**
 * Apply several crop pixel edits at once before clamping opposite edges.
 * Updating edges together lets pan animations and focus drags shift the crop
 * window without transient clamping against the previous opposite edge.
 */
export function cropWithPropertiesPixels(
	crop: CropSettings | undefined,
	values: Partial<Record<CropKeyframeProperty, number>>,
	dimensions: CropSourceDimensions
): CropSettings {
	const current = normalizeCrop(crop);
	return normalizeCrop({
		...current,
		...(values.cropLeft !== undefined && { left: clamp01(values.cropLeft / dimensions.width) }),
		...(values.cropRight !== undefined && { right: clamp01(values.cropRight / dimensions.width) }),
		...(values.cropTop !== undefined && { top: clamp01(values.cropTop / dimensions.height) }),
		...(values.cropBottom !== undefined && {
			bottom: clamp01(values.cropBottom / dimensions.height)
		}),
		...(values.cropSoftness !== undefined && {
			softness: clampSigned01(values.cropSoftness / cropSoftnessReferenceDimension(dimensions))
		})
	});
}

function normalizeCrop(crop: CropSettings | undefined): CropSettings {
	const [left, right] = clampAxisPair(clamp01(crop?.left ?? 0), clamp01(crop?.right ?? 0));
	const [top, bottom] = clampAxisPair(clamp01(crop?.top ?? 0), clamp01(crop?.bottom ?? 0));
	return {
		left,
		right,
		top,
		bottom,
		...(crop?.softness !== undefined && { softness: clampSigned01(crop.softness) }),
		...(crop?.refit === true && { refit: true })
	};
}

function clampAxisPair(start: number, end: number): [number, number] {
	const total = start + end;
	if (total <= MAX_EDGE_SUM) return [start, end];
	if (total <= 0) return [0, 0];
	const scale = MAX_EDGE_SUM / total;
	return [start * scale, end * scale];
}

function clamp01(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 0;
	return Math.min(1, value);
}

function clampSigned01(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.min(1, Math.max(-1, value));
}
