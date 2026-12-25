import { shadowColor, shadowOffset } from './effects';
import { setFabricRenderer, type FabricModule, type FabricObject } from './fabric-types';
import {
	createAlphaStrokeBitmap,
	decorationTransform,
	drawInnerShadow,
	drawVectorStroke,
	effectiveMask
} from './layer-artwork';
import { objectZoom } from './layer-objects';
import type { ImageEditorLayer, ImageEditorLayerEffects } from './types';

type StrokeEffect = NonNullable<ImageEditorLayerEffects['stroke']>;
type InnerShadowEffect = NonNullable<ImageEditorLayerEffects['inner_shadow']>;

const MAX_ALPHA_STROKE_SIZE = 1024;

/** Strokes and inner shadows are objects of their own, drawn right above their layer. */
export function createLayerDecorations(
	fabric: FabricModule,
	layer: ImageEditorLayer,
	object: FabricObject,
	visible: boolean
): FabricObject[] {
	if (layer.type === 'group' || layer.shape?.kind === 'line') return [];
	const { stroke, inner_shadow: innerShadow } = layer.effects ?? {};
	const decorations: FabricObject[] = [];
	if (stroke && stroke.width > 0) {
		// The outline of a picture, a brush stroke or a word is only known from its pixels.
		const fromPixels = layer.type === 'image' || layer.type === 'paint' || layer.type === 'text';
		const decoration = createDecoration(fabric, layer, object, 'stroke');
		if (fromPixels) attachAlphaStroke(decoration, object, stroke);
		else attachVectorStroke(decoration, effectiveMask(layer, object), stroke);
		decorations.push(decoration);
	}
	if (innerShadow) {
		const decoration = createDecoration(fabric, layer, object, 'inner_shadow');
		attachInnerShadow(decoration, effectiveMask(layer, object), innerShadow);
		decorations.push(decoration);
	}
	placeLayerDecorations(fabric, decorations, layer, object, visible);
	return decorations;
}

export function placeLayerDecorations(
	fabric: FabricModule,
	decorations: readonly FabricObject[],
	layer: ImageEditorLayer,
	object: FabricObject,
	visible: boolean
): void {
	for (const decoration of decorations) {
		const strokeOpacity =
			decoration.__imageEditorDecorationKind === 'stroke'
				? (layer.effects?.stroke?.opacity ?? 1)
				: 1;
		decoration.set({
			...decorationTransform(object),
			opacity: layer.opacity * strokeOpacity,
			visible
		});
		// Inside a selection of several layers an object's own position is relative to the selection.
		if (object.group) {
			const { applyTransformToObject, multiplyTransformMatrices } = fabric.util;
			// On their own, a layer and its decorations share a corner rather than a centre.
			const shift = (decoration.strokeWidth - object.strokeWidth) / 2;
			applyTransformToObject(
				decoration,
				multiplyTransformMatrices(object.calcTransformMatrix(), [1, 0, 0, 1, shift, shift])
			);
		}
		decoration.setCoords();
	}
}

function createDecoration(
	fabric: FabricModule,
	layer: ImageEditorLayer,
	object: FabricObject,
	kind: 'stroke' | 'inner_shadow'
): FabricObject {
	const decoration: FabricObject = new fabric.FabricObject({
		...decorationTransform(object),
		width: Math.max(1, object.width ?? layer.transform.width),
		height: Math.max(1, object.height ?? layer.transform.height),
		selectable: false,
		evented: false,
		objectCaching: false
	});
	decoration.__imageEditorDecorationKind = kind;
	return decoration;
}

function attachVectorStroke(
	decoration: FabricObject,
	mask: ReturnType<typeof effectiveMask>,
	effect: StrokeEffect
): void {
	const { width, height } = decoration;
	decoration.__imageEditorOverhang = () => (effect.position === 'inside' ? 0 : effect.width);
	setFabricRenderer(decoration, (context) =>
		drawVectorStroke(context, width, height, mask, effect)
	);
}

function attachInnerShadow(
	decoration: FabricObject,
	mask: ReturnType<typeof effectiveMask>,
	effect: InnerShadowEffect
): void {
	const { width, height } = decoration;
	const offset = shadowOffset(effect);
	const color = shadowColor(effect);
	setFabricRenderer(decoration, (context) =>
		drawInnerShadow(context, width, height, mask, color, effect.blur, offset)
	);
}

function attachAlphaStroke(
	decoration: FabricObject,
	object: FabricObject,
	effect: StrokeEffect
): void {
	const { width, height } = decoration;
	const objectScaleX = Math.abs(object.scaleX ?? 1);
	const objectScaleY = Math.abs(object.scaleY ?? 1);
	const strokeWidth = effect.width / Math.sqrt(Math.max(0.0001, objectScaleX * objectScaleY));
	let bitmap: { canvas: HTMLCanvasElement; multiplier: number } | undefined;
	decoration.__imageEditorOverhang = () => (effect.position === 'inside' ? 0 : strokeWidth + 4);
	setFabricRenderer(decoration, (context) => {
		const zoom = objectZoom(decoration);
		// A page drawn smaller than its own size needs less outline, but twice what it shows keeps
		// the edges smooth.
		const shown = zoom < 1 ? zoom * Math.max(objectScaleX, objectScaleY) * 2 : 1;
		const multiplier = Math.min(1, MAX_ALPHA_STROKE_SIZE / Math.max(width, height), shown);
		if (bitmap?.multiplier !== multiplier) {
			bitmap = {
				multiplier,
				canvas: createAlphaStrokeBitmap(
					opaqueLayerPixels(object, multiplier),
					Math.max(1, strokeWidth * multiplier),
					effect.position,
					effect.color
				)
			};
		}
		const { canvas } = bitmap;
		const drawnWidth = canvas.width / multiplier;
		const drawnHeight = canvas.height / multiplier;
		context.drawImage(canvas, -drawnWidth / 2, -drawnHeight / 2, drawnWidth, drawnHeight);
	});
}

function opaqueLayerPixels(object: FabricObject, multiplier: number): HTMLCanvasElement {
	const { opacity, visible } = object;
	try {
		object.set({ opacity: 1, visible: true });
		return object.toCanvasElement({
			multiplier,
			withoutTransform: true,
			withoutShadow: true,
			enableRetinaScaling: false
		});
	} finally {
		object.set({ opacity, visible });
	}
}
