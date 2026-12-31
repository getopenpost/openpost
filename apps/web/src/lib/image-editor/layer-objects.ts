import { imageEditorPageBackground } from './document';
import { createTextCurvePath, textCurveStartOffset } from './effects';
import {
	isEditableFabricText,
	setFabricRenderer,
	type FabricModule,
	type FabricObject
} from './fabric-types';
import { paintImageEditorCanvasGradient } from './gradient';
import { colorWithOpacity, createGradientBitmap, drawPaintArtwork } from './layer-artwork';
import type { LayerPhoto } from './layer-photo';
import type { PhotoSource } from './photo-source';
import { applyTextRuns, curvedTextContent, textStyle } from './text-layout';
import { textGraphemes } from './text-runs';
import type { ImageEditorGradientValue, ImageEditorLayer, ImageEditorPage } from './types';

type PaintValue = NonNullable<ImageEditorLayer['paint']>;
type ObjectOptions = Partial<InstanceType<FabricModule['FabricObject']>>;

/** Fabric's object for a layer. Text comes back measured; masks and effects are added after. */
export function createLayerObject(
	fabric: FabricModule,
	layer: ImageEditorLayer,
	style: ObjectOptions,
	photo?: LayerPhoto
): FabricObject | null {
	const { width, height } = layer.transform;
	const options = {
		...placement(layer),
		left: layer.transform.x,
		top: layer.transform.y,
		originX: 'left' as const,
		originY: 'top' as const,
		perPixelTargetFind: layer.type === 'image' || layer.type === 'paint',
		...style
	};
	if (layer.type === 'group')
		return new fabric.Rect({ ...options, width, height, fill: 'rgba(0,0,0,0)', strokeWidth: 0 });
	if (layer.type === 'text' && layer.text) return createTextObject(fabric, layer, options);
	if (layer.type === 'shape' && layer.shape) return createVectorObject(fabric, layer, options);
	if (layer.type === 'paint' && layer.paint)
		return createPaintObject(fabric, layer.paint, {
			...options,
			width: Math.max(1, width),
			height: Math.max(1, height)
		});
	if (layer.type === 'image' && layer.image && photo) {
		const object: FabricObject = new fabric.FabricObject({
			...options,
			...photoFrame(photo.update(layer, false)),
			strokeWidth: 0,
			objectCaching: false
		});
		object.__imageEditorPhoto = photo;
		setFabricRenderer(object, (context) => photo.draw(context, objectZoom(object)));
		return object;
	}
	return null;
}

/** What a layer can change without being drawn again. */
export function placement(layer: ImageEditorLayer) {
	return {
		angle: layer.transform.rotation,
		flipX: layer.transform.flip_x,
		flipY: layer.transform.flip_y,
		opacity: layer.opacity
	};
}

export function photoFrame(geometry: ReturnType<LayerPhoto['update']>) {
	const { left, top, width, height, scaleX, scaleY } = geometry;
	return { left, top, width, height, scaleX, scaleY };
}

/** Brings an object up to date with a layer of the same type. Returns whether text was replaced. */
export function updateLayerObject(
	object: FabricObject,
	layer: ImageEditorLayer,
	sameArtwork: boolean,
	ungraded: boolean
): boolean {
	object.set(placement(layer));
	const photo = object.__imageEditorPhoto;
	if (photo) {
		object.set(photoFrame(photo.update(layer, ungraded)));
		return false;
	}
	const { x, y, width, height } = layer.transform;
	const frame = { scaleX: 1, scaleY: 1, left: x, top: y, width };
	if (sameArtwork) {
		object.set({ scaleX: 1, scaleY: 1, left: x, top: y });
		return false;
	}
	if (layer.type === 'text' && layer.text) {
		if (!isEditableFabricText(object)) return false;
		const text = layerTextContent(layer.text);
		const replaced = object.text !== text;
		object.set({ ...frame, text, ...textStyle(layer.text) });
		applyTextRuns(object, layer.text);
		return replaced;
	}
	if (layer.type !== 'shape' || !layer.shape) {
		object.set({ ...frame, height });
		return false;
	}
	const { fill, stroke, stroke_width: strokeWidth, kind, radius } = layer.shape;
	object.set({ ...frame, height, fill, stroke, strokeWidth });
	if (kind === 'rounded_rectangle') object.set({ rx: radius, ry: radius });
	else if (kind === 'ellipse') object.set({ rx: width / 2, ry: height / 2 });
	else if (kind === 'line') {
		object.set({ x2: width, y2: 0 });
		object.set({ left: x, top: y });
	}
	return false;
}

/** Fabric's model setter does not update the input that owns the next canvas edit. */
export function syncEditedText(object: FabricObject): void {
	if (!isEditableFabricText(object) || !object.isEditing || !object.hiddenTextarea) return;
	object.hiddenTextarea.value = object.text;
	const length = textGraphemes(object.text).length;
	object.setSelectionStart(Math.min(object.selectionStart, length));
	object.setSelectionEnd(Math.min(object.selectionEnd, length));
}

function layerTextContent(text: NonNullable<ImageEditorLayer['text']>): string {
	return text.curve && text.curve.type !== 'none' ? curvedTextContent(text.text) : text.text;
}

function createTextObject(
	fabric: FabricModule,
	layer: ImageEditorLayer,
	options: ObjectOptions
): FabricObject {
	const text = layer.text!;
	const { curve } = text;
	const { width, height } = layer.transform;
	const pathData = curve ? createTextCurvePath(width, height, curve) : null;
	const textOptions = { ...options, width, ...textStyle(text) };
	let object: FabricObject;
	if (pathData && curve) {
		object = new fabric.IText(curvedTextContent(text.text), {
			...textOptions,
			path: new fabric.Path(pathData, { fill: '', stroke: '', visible: false }),
			pathAlign: 'center',
			pathSide: curve.reverse ? 'right' : 'left',
			pathStartOffset: textCurveStartOffset(width, curve)
		});
	} else object = new fabric.Textbox(text.text, textOptions);
	if (isEditableFabricText(object)) {
		// Fabric maps Ctrl+X to a method it does not have. The browser's own cut does the work.
		object.ctrlKeysMapUp = { 67: 'copy' };
		applyTextRuns(object, text);
	}
	return object;
}

function createVectorObject(
	fabric: FabricModule,
	layer: ImageEditorLayer,
	options: ObjectOptions
): FabricObject {
	const { width, height } = layer.transform;
	const { fill, stroke, stroke_width: strokeWidth, kind, radius } = layer.shape!;
	const shape = { ...options, width, height, fill, stroke, strokeWidth };
	if (kind === 'ellipse') return new fabric.Ellipse({ ...shape, rx: width / 2, ry: height / 2 });
	if (kind === 'line') return new fabric.Line([0, 0, width, 0], shape);
	const corner = kind === 'rounded_rectangle' ? radius : 0;
	return new fabric.Rect({ ...shape, rx: corner, ry: corner });
}

function createPaintObject(
	fabric: FabricModule,
	paint: PaintValue,
	options: ObjectOptions & { width: number; height: number }
): FabricObject {
	const gradientBitmap =
		paint.kind === 'gradient' && paint.gradient ? createGradientBitmap(paint) : null;
	const object: FabricObject = new fabric.FabricObject({
		...options,
		strokeWidth: 0,
		objectCaching: false
	});
	object.__imageEditorOwnOpacity = true;
	if (paint.kind === 'stroke') {
		object.__imageEditorOverhang = () =>
			(paint.size / 2) *
			Math.max(
				object.width / Math.max(1, paint.source_width),
				object.height / Math.max(1, paint.source_height)
			);
	}
	setFabricRenderer(object, (context) => {
		const width = Math.max(1, object.width);
		const height = Math.max(1, object.height);
		context.save();
		context.translate(-width / 2, -height / 2);
		context.scale(
			width / Math.max(1, paint.source_width),
			height / Math.max(1, paint.source_height)
		);
		context.globalAlpha = paint.opacity;
		if (gradientBitmap) context.drawImage(gradientBitmap, 0, 0);
		else drawPaintArtwork(context, paint);
		context.restore();
	});
	return object;
}

const backgroundOptions = {
	originX: 'left' as const,
	originY: 'top' as const,
	selectable: false,
	evented: false,
	objectCaching: false
};

/** A solid page is a canvas color, everything else an object under the layers. */
export function pageBackgroundColor(page: ImageEditorPage): string {
	const background = imageEditorPageBackground(page);
	return background.type === 'solid'
		? colorWithOpacity(background.color ?? '#ffffff', background.opacity)
		: 'transparent';
}

export function createGradientBackground(
	fabric: FabricModule,
	gradient: ImageEditorGradientValue,
	size: { width: number; height: number },
	opacity: number
): FabricObject {
	const { width, height } = size;
	const object: FabricObject = new fabric.FabricObject({
		...backgroundOptions,
		left: 0,
		top: 0,
		width,
		height,
		// A stroke, even one never drawn, would move the picture by half its width.
		strokeWidth: 0,
		opacity
	});
	setFabricRenderer(object, (context) => {
		context.save();
		context.translate(-width / 2, -height / 2);
		if (gradient.type === 'diamond')
			context.drawImage(diamondGradient(gradient, size, objectZoom(object)), 0, 0, width, height);
		else paintImageEditorCanvasGradient(context, gradient, width, height);
		context.restore();
	});
	return object;
}

/** Diamond gradients are painted cell by cell, so they are made at the size they are shown. */
function diamondGradient(
	gradient: ImageEditorGradientValue,
	size: { width: number; height: number },
	zoom: number
): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(size.width * zoom));
	canvas.height = Math.max(1, Math.round(size.height * zoom));
	const scaleX = canvas.width / Math.max(1, size.width);
	const scaleY = canvas.height / Math.max(1, size.height);
	const context = canvas.getContext('2d');
	if (!context) return canvas;
	paintImageEditorCanvasGradient(
		context,
		{
			...gradient,
			start: { x: gradient.start.x * scaleX, y: gradient.start.y * scaleY },
			end: { x: gradient.end.x * scaleX, y: gradient.end.y * scaleY }
		},
		canvas.width,
		canvas.height
	);
	return canvas;
}

export function createPhotoBackground(
	fabric: FabricModule,
	photo: PhotoSource,
	fit: 'cover' | 'contain' | 'stretch',
	page: { width: number; height: number },
	opacity: number
): FabricObject {
	const { width, height } = photo;
	let scaleX = page.width / width;
	let scaleY = page.height / height;
	if (fit !== 'stretch')
		scaleX = scaleY = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
	const object: FabricObject = new fabric.FabricObject({
		...backgroundOptions,
		left: (page.width - width * scaleX) / 2,
		top: (page.height - height * scaleY) / 2,
		width,
		height,
		scaleX,
		scaleY,
		strokeWidth: 0,
		opacity
	});
	setFabricRenderer(object, (context) =>
		context.drawImage(photo.image, -width / 2, -height / 2, width, height)
	);
	return object;
}

/** How many canvas pixels a page pixel takes on the canvas this object is being drawn on. */
export function objectZoom(object: FabricObject): number {
	return object.canvas?.getZoom() ?? 1;
}
