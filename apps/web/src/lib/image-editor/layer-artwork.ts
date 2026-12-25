import type { ImageEditorLayer } from './types';
import { clamp } from './image-geometry';
import { createImageEditorCanvasGradient, gradientColorAt } from './gradient';
import type { FabricObject } from './fabric-types';

export interface ImageEditorRenderMask {
	shape: 'rectangle' | 'rounded_rectangle' | 'circle' | 'ellipse' | 'diamond';
	insetX: number;
	insetY: number;
	radius: number;
}

export function decorationTransform(target: FabricObject) {
	return {
		left: target.left,
		top: target.top,
		width: target.width,
		height: target.height,
		scaleX: target.scaleX,
		scaleY: target.scaleY,
		angle: target.angle,
		flipX: target.flipX,
		flipY: target.flipY,
		originX: target.originX,
		originY: target.originY
	};
}

export function effectiveMask(
	layer: ImageEditorLayer,
	object: FabricObject
): ImageEditorRenderMask {
	const scaleX = Math.max(0.01, Math.abs(object.scaleX ?? 1));
	const scaleY = Math.max(0.01, Math.abs(object.scaleY ?? 1));
	if (layer.mask) {
		return {
			shape: layer.mask.shape,
			insetX: layer.mask.inset / scaleX,
			insetY: layer.mask.inset / scaleY,
			radius: layer.mask.radius / Math.max(scaleX, scaleY)
		};
	}
	if (layer.shape?.kind === 'ellipse') {
		return { shape: 'ellipse', insetX: 0, insetY: 0, radius: 0 };
	}
	if (layer.shape?.kind === 'rounded_rectangle') {
		return {
			shape: 'rounded_rectangle',
			insetX: 0,
			insetY: 0,
			radius: layer.shape.radius / Math.max(scaleX, scaleY)
		};
	}
	return { shape: 'rectangle', insetX: 0, insetY: 0, radius: 0 };
}

function appendMaskPath(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	mask: ImageEditorRenderMask
): void {
	const maskedWidth = Math.max(1, width - mask.insetX * 2);
	const maskedHeight = Math.max(1, height - mask.insetY * 2);
	const left = -maskedWidth / 2;
	const top = -maskedHeight / 2;
	if (mask.shape === 'circle') {
		context.arc(0, 0, Math.min(maskedWidth, maskedHeight) / 2, 0, Math.PI * 2);
		return;
	}
	if (mask.shape === 'ellipse') {
		context.ellipse(0, 0, maskedWidth / 2, maskedHeight / 2, 0, 0, Math.PI * 2);
		return;
	}
	if (mask.shape === 'diamond') {
		context.moveTo(0, top);
		context.lineTo(maskedWidth / 2, 0);
		context.lineTo(0, maskedHeight / 2);
		context.lineTo(left, 0);
		context.closePath();
		return;
	}
	const radius =
		mask.shape === 'rounded_rectangle'
			? Math.min(mask.radius, maskedWidth / 2, maskedHeight / 2)
			: 0;
	if (radius <= 0) {
		context.rect(left, top, maskedWidth, maskedHeight);
		return;
	}
	context.moveTo(left + radius, top);
	context.lineTo(left + maskedWidth - radius, top);
	context.quadraticCurveTo(left + maskedWidth, top, left + maskedWidth, top + radius);
	context.lineTo(left + maskedWidth, top + maskedHeight - radius);
	context.quadraticCurveTo(
		left + maskedWidth,
		top + maskedHeight,
		left + maskedWidth - radius,
		top + maskedHeight
	);
	context.lineTo(left + radius, top + maskedHeight);
	context.quadraticCurveTo(left, top + maskedHeight, left, top + maskedHeight - radius);
	context.lineTo(left, top + radius);
	context.quadraticCurveTo(left, top, left + radius, top);
	context.closePath();
}

export function drawPaintArtwork(
	context: CanvasRenderingContext2D,
	paint: NonNullable<ImageEditorLayer['paint']>
): void {
	context.fillStyle = paint.color;
	context.strokeStyle = paint.color;
	if (paint.kind === 'fill') {
		context.beginPath();
		for (const span of paint.spans) {
			context.rect(span.x, span.y, span.width, 1);
		}
		context.fill();
	} else if (paint.points.length === 1) {
		const point = paint.points[0];
		context.beginPath();
		context.arc(point.x, point.y, paint.size / 2, 0, Math.PI * 2);
		context.fill();
	} else if (paint.points.length > 1) {
		context.lineWidth = paint.size;
		context.lineCap = 'round';
		context.lineJoin = 'round';
		context.beginPath();
		context.moveTo(paint.points[0].x, paint.points[0].y);
		for (let index = 1; index < paint.points.length; index++) {
			context.lineTo(paint.points[index].x, paint.points[index].y);
		}
		context.stroke();
	}
}

export function drawEraseMaskClip(
	context: CanvasRenderingContext2D,
	objectWidth: number,
	objectHeight: number,
	renderMask: ImageEditorRenderMask,
	eraseMask: NonNullable<ImageEditorLayer['erase_mask']>
): void {
	context.save();
	context.fillStyle = '#000000';
	context.beginPath();
	appendMaskPath(context, objectWidth, objectHeight, renderMask);
	context.fill();
	context.globalCompositeOperation = 'destination-out';
	context.fillStyle = '#000000';
	context.strokeStyle = '#000000';
	context.translate(-objectWidth / 2, -objectHeight / 2);
	context.scale(
		objectWidth / Math.max(1, eraseMask.source_width),
		objectHeight / Math.max(1, eraseMask.source_height)
	);
	for (const span of eraseMask.spans) {
		context.fillRect(span.x, span.y, span.width, 1);
	}
	context.lineCap = 'round';
	context.lineJoin = 'round';
	for (const stroke of eraseMask.strokes) {
		if (stroke.points.length === 0) continue;
		context.lineWidth = stroke.size;
		context.beginPath();
		if (stroke.points.length === 1) {
			context.arc(stroke.points[0].x, stroke.points[0].y, stroke.size / 2, 0, Math.PI * 2);
			context.fill();
			continue;
		}
		context.moveTo(stroke.points[0].x, stroke.points[0].y);
		for (let index = 1; index < stroke.points.length; index++) {
			context.lineTo(stroke.points[index].x, stroke.points[index].y);
		}
		context.stroke();
	}
	context.restore();
}

export function drawVectorStroke(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	mask: ImageEditorRenderMask,
	effect: NonNullable<NonNullable<ImageEditorLayer['effects']>['stroke']>
): void {
	context.save();
	if (effect.position === 'inside') {
		context.beginPath();
		appendMaskPath(context, width, height, mask);
		context.clip();
	} else if (effect.position === 'outside') {
		context.beginPath();
		context.rect(-width * 2, -height * 2, width * 4, height * 4);
		appendMaskPath(context, width, height, mask);
		context.clip('evenodd');
	}
	context.strokeStyle = effect.color;
	context.lineWidth = effect.position === 'center' ? effect.width : effect.width * 2;
	context.lineJoin = 'round';
	context.beginPath();
	appendMaskPath(context, width, height, mask);
	context.stroke();
	context.restore();
}

export function drawInnerShadow(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	mask: ImageEditorRenderMask,
	color: string,
	blur: number,
	offset: { x: number; y: number }
): void {
	context.save();
	context.beginPath();
	appendMaskPath(context, width, height, mask);
	context.clip();
	context.shadowColor = color;
	context.shadowBlur = blur;
	context.shadowOffsetX = offset.x;
	context.shadowOffsetY = offset.y;
	context.fillStyle = color;
	context.beginPath();
	context.rect(-width * 2, -height * 2, width * 4, height * 4);
	appendMaskPath(context, width, height, mask);
	context.fill('evenodd');
	context.restore();
}

export function createAlphaStrokeBitmap(
	source: HTMLCanvasElement,
	width: number,
	position: 'inside' | 'center' | 'outside',
	color: string
): HTMLCanvasElement {
	const radius = Math.max(1, position === 'center' ? width / 2 : width);
	const padding = Math.ceil(radius) + 2;
	const canvas = globalThis.document.createElement('canvas');
	canvas.width = Math.max(1, source.width + padding * 2);
	canvas.height = Math.max(1, source.height + padding * 2);
	const context = canvas.getContext('2d');
	if (!context) return canvas;

	const samples = Math.max(16, Math.min(64, Math.ceil(radius * 2)));
	const drawDilated = (target: CanvasRenderingContext2D): void => {
		target.globalCompositeOperation = 'source-over';
		target.drawImage(source, padding, padding);
		for (let index = 0; index < samples; index++) {
			const angle = (index / samples) * Math.PI * 2;
			target.drawImage(
				source,
				padding + Math.cos(angle) * radius,
				padding + Math.sin(angle) * radius
			);
		}
	};

	let eroded: HTMLCanvasElement | null = null;
	if (position !== 'outside') {
		eroded = globalThis.document.createElement('canvas');
		eroded.width = canvas.width;
		eroded.height = canvas.height;
		const erodedContext = eroded.getContext('2d');
		if (erodedContext) {
			erodedContext.drawImage(source, padding, padding);
			for (let index = 0; index < samples; index++) {
				const angle = (index / samples) * Math.PI * 2;
				erodedContext.globalCompositeOperation = 'destination-in';
				erodedContext.drawImage(
					source,
					padding + Math.cos(angle) * radius,
					padding + Math.sin(angle) * radius
				);
			}
		}
	}

	if (position === 'inside') {
		context.drawImage(source, padding, padding);
		context.globalCompositeOperation = 'destination-out';
		if (eroded) context.drawImage(eroded, 0, 0);
	} else {
		drawDilated(context);
		context.globalCompositeOperation = 'destination-out';
		if (position === 'outside') context.drawImage(source, padding, padding);
		else if (eroded) context.drawImage(eroded, 0, 0);
	}
	if (eroded) eroded.width = eroded.height = 0;
	context.globalCompositeOperation = 'source-in';
	context.fillStyle = color;
	context.fillRect(0, 0, canvas.width, canvas.height);
	return canvas;
}

export function createGradientBitmap(
	paint: NonNullable<ImageEditorLayer['paint']>
): HTMLCanvasElement | null {
	if (!paint.gradient || !globalThis.document) return null;
	const width = Math.max(1, Math.ceil(paint.source_width));
	const height = Math.max(1, Math.ceil(paint.source_height));
	const canvas = globalThis.document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) return null;
	if (paint.gradient.type !== 'diamond') {
		context.fillStyle = createImageEditorCanvasGradient(context, paint.gradient);
		for (const span of paint.spans) context.fillRect(span.x, span.y, span.width, 1);
		return canvas;
	}

	const sampleStep = Math.max(1, Math.ceil(Math.max(width, height) / 1024));
	for (const span of paint.spans) {
		for (let x = span.x; x < span.x + span.width; x += sampleStep) {
			context.fillStyle = gradientColorAt(paint.gradient, {
				x: x + sampleStep / 2,
				y: span.y + 0.5
			});
			context.fillRect(x, span.y, Math.min(sampleStep, span.x + span.width - x), 1);
		}
	}
	return canvas;
}

export function colorWithOpacity(color: string, opacity: number): string {
	const match = /^#([\da-f]{6})([\da-f]{2})?$/i.exec(color.trim());
	if (!match) return color;
	const red = Number.parseInt(match[1].slice(0, 2), 16);
	const green = Number.parseInt(match[1].slice(2, 4), 16);
	const blue = Number.parseInt(match[1].slice(4, 6), 16);
	const colorOpacity = match[2] ? Number.parseInt(match[2], 16) / 255 : 1;
	return `rgba(${red}, ${green}, ${blue}, ${clamp(opacity * colorOpacity, 0, 1)})`;
}
