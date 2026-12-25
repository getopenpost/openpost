import { shadowColor, shadowOffset } from './effects';
import { setFabricRenderer, type FabricModule, type FabricObject } from './fabric-types';
import { drawEraseMaskClip, effectiveMask } from './layer-artwork';
import type { ImageEditorLayer } from './types';

/** Blend and shadow. Neither changes what the layer itself looks like. */
export function applyLayerCompositing(
	fabric: FabricModule,
	object: FabricObject,
	layer: ImageEditorLayer
): void {
	const blendMode = layer.effects?.blend_mode ?? 'normal';
	object.globalCompositeOperation =
		blendMode === 'normal' ? 'source-over' : blendMode === 'soft_light' ? 'soft-light' : blendMode;
	object.shadow = layerShadow(fabric, layer);
}

function layerShadow(fabric: FabricModule, layer: ImageEditorLayer) {
	const effect = layer.effects?.drop_shadow;
	if (effect) {
		const offset = shadowOffset(effect);
		return new fabric.Shadow({
			color: shadowColor(effect),
			blur: effect.blur,
			offsetX: offset.x,
			offsetY: offset.y,
			nonScaling: true
		});
	}
	const shadow = layer.type === 'text' ? layer.text?.shadow : undefined;
	if (
		shadow &&
		(shadow.blur || shadow.offset_x || shadow.offset_y || shadow.color !== '#00000000')
	) {
		return new fabric.Shadow({
			color: shadow.color,
			blur: shadow.blur,
			offsetX: shadow.offset_x,
			offsetY: shadow.offset_y,
			nonScaling: true
		});
	}
	return null;
}

export function applyLayerMask(
	fabric: FabricModule,
	object: FabricObject,
	layer: ImageEditorLayer
): void {
	object.clipPath = createMaskClip(fabric, object, layer);
	object.dirty = true;
}

function createMaskClip(
	fabric: FabricModule,
	object: FabricObject,
	layer: ImageEditorLayer
): FabricObject | undefined {
	const { mask, erase_mask: eraseMask } = layer;
	if (!mask && !eraseMask) return undefined;
	const scaleX = Math.max(0.01, Math.abs(object.scaleX ?? 1));
	const scaleY = Math.max(0.01, Math.abs(object.scaleY ?? 1));
	const objectWidth = Math.max(1, object.width ?? layer.transform.width);
	const objectHeight = Math.max(1, object.height ?? layer.transform.height);
	const common = {
		left: 0,
		top: 0,
		originX: 'center' as const,
		originY: 'center' as const,
		fill: '#000000',
		strokeWidth: 0,
		selectable: false,
		evented: false
	};
	if (eraseMask) {
		const renderMask = effectiveMask(layer, object);
		const clip: FabricObject = new fabric.FabricObject({
			...common,
			width: objectWidth,
			height: objectHeight,
			objectCaching: false
		});
		setFabricRenderer(clip, (context) =>
			drawEraseMaskClip(context, objectWidth, objectHeight, renderMask, eraseMask)
		);
		return clip;
	}
	if (!mask) return undefined;
	const width = Math.max(1, objectWidth - (mask.inset * 2) / scaleX);
	const height = Math.max(1, objectHeight - (mask.inset * 2) / scaleY);
	if (mask.shape === 'circle')
		return new fabric.Circle({ ...common, radius: Math.min(width, height) / 2 });
	if (mask.shape === 'ellipse')
		return new fabric.Ellipse({ ...common, rx: width / 2, ry: height / 2 });
	if (mask.shape === 'diamond') {
		return new fabric.Path(
			`M 0 ${-height / 2} L ${width / 2} 0 L 0 ${height / 2} L ${-width / 2} 0 Z`,
			common
		);
	}
	const radius =
		mask.shape === 'rounded_rectangle'
			? Math.min(mask.radius / Math.max(scaleX, scaleY), width / 2, height / 2)
			: 0;
	return new fabric.Rect({ ...common, width, height, rx: radius, ry: radius });
}
