/** Geometry shared by preview and export. Ported from FreeCut (MIT). */
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { calculateMediaCropLayout, type CropInsets, type Rect } from './crop-layout';
import { TEXT_DEFAULTS } from '../typography/text-style';
import { readNumber } from '../effects/gpu/types';

import { frameOf } from '../demo/demo-frame.ts';
import type { CursorPose } from '../demo/cursor-timeline.ts';
export interface MediaDrawGeometry {
	pointer?: CursorPose;
	centerX: number;
	centerY: number;
	drawWidth: number;
	drawHeight: number;
	sourceX: number;
	sourceY: number;
	sourceWidth: number;
	sourceHeight: number;
	mediaRect: Rect;
	viewportRect: Rect;
	featherPixels: CropInsets;
	anchorX: number;
	anchorY: number;
}

/** Scale project-space geometry and text metrics to a different export size. */
export function scaleItemForCanvas(
	item: TimelineItem,
	scaleX: number,
	scaleY: number
): TimelineItem {
	if (scaleX === 1 && scaleY === 1) return item;
	const radiusScale = Math.min(scaleX, scaleY);
	const transform = item.transform;
	const fontSize = item.fontSize ?? (item.type === 'text' ? TEXT_DEFAULTS.fontSize : undefined);
	const paddingX = item.paddingX ?? (item.type === 'text' ? TEXT_DEFAULTS.paddingX : undefined);
	const paddingY = item.paddingY ?? (item.type === 'text' ? TEXT_DEFAULTS.paddingY : undefined);
	return {
		...item,
		clipShadow: item.clipShadow
			? {
					...item.clipShadow,
					blur: item.clipShadow.blur * radiusScale,
					offsetX: item.clipShadow.offsetX * scaleX,
					offsetY: item.clipShadow.offsetY * scaleY
				}
			: undefined,
		effects: item.effects?.map((effect) =>
			effect.effectId === 'gpu-gaussian-blur'
				? {
						...effect,
						params: {
							...effect.params,
							radius: readNumber(effect.params, 'radius', 10) * radiusScale
						}
					}
				: effect
		),
		textLayoutSize: item.textLayoutSize
			? {
					width: item.textLayoutSize.width * scaleX,
					height: item.textLayoutSize.height * scaleY
				}
			: undefined,
		transform: transform
			? {
					...transform,
					x: transform.x === undefined ? undefined : transform.x * scaleX,
					y: transform.y === undefined ? undefined : transform.y * scaleY,
					width: transform.width === undefined ? undefined : transform.width * scaleX,
					height: transform.height === undefined ? undefined : transform.height * scaleY,
					anchorX: transform.anchorX === undefined ? undefined : transform.anchorX * scaleX,
					anchorY: transform.anchorY === undefined ? undefined : transform.anchorY * scaleY,
					cornerRadius:
						transform.cornerRadius === undefined ? undefined : transform.cornerRadius * radiusScale
				}
			: undefined,
		fontSize: fontSize === undefined ? undefined : fontSize * scaleY,
		textSpans: item.textSpans?.map((span) => ({
			...span,
			fontSize: span.fontSize === undefined ? undefined : span.fontSize * scaleY,
			letterSpacing: span.letterSpacing === undefined ? undefined : span.letterSpacing * scaleX
		})),
		letterSpacing: item.letterSpacing === undefined ? undefined : item.letterSpacing * scaleX,
		strokeWidth: item.strokeWidth === undefined ? undefined : item.strokeWidth * radiusScale,
		shapeCornerRadius:
			item.shapeCornerRadius === undefined ? undefined : item.shapeCornerRadius * radiusScale,
		maskFeather: item.maskFeather === undefined ? undefined : item.maskFeather * radiusScale,
		paddingX: paddingX === undefined ? undefined : paddingX * scaleX,
		paddingY: paddingY === undefined ? undefined : paddingY * scaleY,
		borderRadius: item.borderRadius === undefined ? undefined : item.borderRadius * radiusScale,
		textShadow: item.textShadow
			? {
					...item.textShadow,
					blur: item.textShadow.blur * radiusScale,
					offsetX: item.textShadow.offsetX * scaleX,
					offsetY: item.textShadow.offsetY * scaleY
				}
			: undefined
	};
}

export function mediaDrawGeometry(
	item: TimelineItem,
	sourceWidth: number,
	sourceHeight: number,
	canvasWidth: number,
	canvasHeight: number
): MediaDrawGeometry {
	const transform = item.transform ?? {};
	const fit = Math.min(canvasWidth / sourceWidth, canvasHeight / sourceHeight);
	const defaultWidth = sourceWidth * fit;
	const defaultHeight = sourceHeight * fit;
	const drawWidth = Math.max(1, transform.width ?? defaultWidth);
	const drawHeight = Math.max(1, transform.height ?? defaultHeight);
	const demo = frameOf(item);
	const window = demo?.view.window;
	const cropLayout = calculateMediaCropLayout(
		sourceWidth,
		sourceHeight,
		drawWidth,
		drawHeight,
		item.crop,
		'fill'
	);
	return {
		centerX: canvasWidth / 2 + (transform.x ?? 0),
		centerY: canvasHeight / 2 + (transform.y ?? 0),
		drawWidth,
		drawHeight,
		pointer: demo?.pointer,
		sourceX: (window?.x ?? 0) * sourceWidth,
		sourceY: (window?.y ?? 0) * sourceHeight,
		sourceWidth: (window?.width ?? 1) * sourceWidth,
		sourceHeight: (window?.height ?? 1) * sourceHeight,
		mediaRect: demo?.view.slot ?? cropLayout.mediaRect,
		viewportRect: demo?.view.slot ?? cropLayout.viewportRect,
		featherPixels: cropLayout.featherPixels,
		anchorX: transform.anchorX ?? drawWidth / 2,
		anchorY: transform.anchorY ?? drawHeight / 2
	};
}
