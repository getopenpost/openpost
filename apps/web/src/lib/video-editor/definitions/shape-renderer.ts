/*
 * Draws a shape transition: the outgoing clip, the incoming clip cut to the
 * moving shape, and optionally an object that travels with it. Pure Canvas2D,
 * so preview, posters, agents and the export worker share every pixel.
 */
import { evaluateEasing } from '../timeline/easing';
import type { DefinitionImage, ShapeKeyframe, ShapeTransitionDefinition } from './types';

type Context = OffscreenCanvasRenderingContext2D;
type Pose = Omit<ShapeKeyframe, 'at' | 'easing'>;

interface ShapePictures {
	/** The shape's picture with its coverage in the alpha channel. */
	mask?: OffscreenCanvas;
	object?: ImageBitmap;
}

const IDENTITY: Pose = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };

function poseAt(keyframes: readonly ShapeKeyframe[], progress: number): Pose {
	const next = keyframes.findIndex((keyframe) => keyframe.at > progress);
	if (next === 0) return keyframes[0]!;
	const from = keyframes[(next === -1 ? keyframes.length : next) - 1];
	const to = keyframes[next];
	if (!from) return IDENTITY;
	if (!to) return from;
	const share = evaluateEasing((progress - from.at) / (to.at - from.at), from.easing ?? 'linear');
	const between = (a: number, b: number) => a + (b - a) * share;
	return {
		x: between(from.x, to.x),
		y: between(from.y, to.y),
		// Zooms read as even when each step multiplies, which needs both ends above zero.
		scale:
			from.scale > 0 && to.scale > 0
				? from.scale * Math.pow(to.scale / from.scale, share)
				: Math.max(0, between(from.scale, to.scale)),
		rotation: between(from.rotation, to.rotation)
	};
}

async function decodeDefinitionImage(image: DefinitionImage): Promise<ImageBitmap> {
	const [head = '', body = ''] = image.data.split(',');
	const bytes = Uint8Array.from(atob(body), (character) => character.charCodeAt(0));
	const type = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png';
	const bitmap = await createImageBitmap(new Blob([bytes], { type }));
	// The stored size guards memory, so the file has to be what it says.
	if (bitmap.width !== image.width || bitmap.height !== image.height) {
		bitmap.close();
		throw new Error('Definition picture size does not match.');
	}
	return bitmap;
}

/** Moves coverage into alpha once, so each frame only composites. */
function maskFrom(bitmap: ImageBitmap, channel: 'alpha' | 'luma', invert = false): OffscreenCanvas {
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
	const context = canvas.getContext('2d', { willReadFrequently: true })!;
	context.drawImage(bitmap, 0, 0);
	if (channel === 'alpha' && !invert) return canvas;
	const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
	const { data } = pixels;
	for (let i = 0; i < data.length; i += 4) {
		const light = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
		const cover = channel === 'alpha' ? data[i + 3]! : (light * data[i + 3]!) / 255;
		data[i + 3] = Math.round(invert ? 255 - cover : cover);
	}
	context.putImageData(pixels, 0, 0);
	return canvas;
}

export async function decodeShapePictures(
	definition: ShapeTransitionDefinition
): Promise<ShapePictures> {
	const { shape, object } = definition;
	const pictures: ShapePictures = {};
	if (shape.type !== 'path') {
		const bitmap = await decodeDefinitionImage(shape.type === 'image' ? shape.image : shape.matte);
		pictures.mask = maskFrom(bitmap, shape.channel, shape.invert);
		bitmap.close();
	}
	if (object?.image) pictures.object = await decodeDefinitionImage(object.image);
	return pictures;
}

function shapeBox(definition: ShapeTransitionDefinition): [number, number, number, number] {
	const { shape } = definition;
	if (shape.type === 'path') return shape.viewBox;
	if (shape.type === 'image') return [0, 0, shape.image.width, shape.image.height];
	const { matte } = shape;
	return [0, 0, matte.width / matte.columns, matte.height / matte.rows];
}

export function createShapeRenderer(
	definition: ShapeTransitionDefinition,
	pictures: ShapePictures
) {
	const { shape, object, keyframes } = definition;
	const box = shapeBox(definition);
	const paths = shape.type === 'path' ? shape.paths.map((path) => new Path2D(path)) : [];
	const objectPaths = object?.paths?.map((path) => new Path2D(path)) ?? paths;
	let layer: Context | null = null;

	/** Shape units to pixels for this pose, with the shape's centre on the pose. */
	function place(context: Context, pose: Pose, width: number, height: number): void {
		const fit = definition.fit === 'cover' ? Math.max : Math.min;
		const scale = fit(width / box[2], height / box[3]) * pose.scale;
		context.translate(pose.x * width, pose.y * height);
		context.rotate((pose.rotation * Math.PI) / 180);
		context.scale(scale, scale);
		context.translate(-box[0] - box[2] / 2, -box[1] - box[3] / 2);
	}

	function drawShape(context: Context, progress: number): void {
		if (shape.type === 'path') {
			for (const path of paths) context.fill(path);
			return;
		}
		if (!pictures.mask) return;
		if (shape.type === 'image') {
			context.drawImage(pictures.mask, 0, 0);
			return;
		}
		const { columns, frames } = shape.matte;
		const frame = Math.min(frames - 1, Math.floor(progress * frames));
		const [, , width, height] = box;
		context.drawImage(
			pictures.mask,
			(frame % columns) * width,
			Math.floor(frame / columns) * height,
			width,
			height,
			0,
			0,
			width,
			height
		);
	}

	/** Everything on the side the shape came from. */
	function drawTrail(context: Context, pose: Pose, width: number, height: number): void {
		const first = keyframes[0]!;
		const last = keyframes.at(-1)!;
		const angle = Math.atan2((last.y - first.y) * height, (last.x - first.x) * width);
		const reach = (width + height) * 40;
		context.translate(pose.x * width, pose.y * height);
		context.rotate(angle);
		context.fillRect(-reach, -reach, reach, reach * 2);
	}

	function drawObject(context: Context, pose: Pose, color: string, width: number, height: number) {
		if (!object) return;
		context.save();
		place(context, pose, width, height);
		if (pictures.object) context.drawImage(pictures.object, box[0], box[1], box[2], box[3]);
		else if (object.strokeWidth) {
			context.strokeStyle = color;
			context.lineWidth = object.strokeWidth;
			for (const path of objectPaths) context.stroke(path);
		} else {
			context.fillStyle = color;
			for (const path of objectPaths) context.fill(path);
		}
		context.restore();
	}

	return function render(
		context: Context,
		left: OffscreenCanvas,
		right: OffscreenCanvas,
		progress: number,
		settings: { color: string; softness: number }
	): void {
		const { width, height } = context.canvas;
		if (progress <= 0 || progress >= 1) {
			context.drawImage(progress <= 0 ? left : right, 0, 0, width, height);
			return;
		}
		layer ??= new OffscreenCanvas(width, height).getContext('2d')!;
		if (layer.canvas.width !== width) layer.canvas.width = width;
		if (layer.canvas.height !== height) layer.canvas.height = height;
		const pose = poseAt(keyframes, progress);
		layer.save();
		layer.clearRect(0, 0, width, height);
		const blur = settings.softness * height;
		layer.filter = blur > 0.05 ? `blur(${blur}px)` : 'none';
		layer.fillStyle = '#000';
		if (definition.reveal === 'behind') {
			layer.save();
			drawTrail(layer, pose, width, height);
			layer.restore();
		}
		layer.save();
		place(layer, pose, width, height);
		drawShape(layer, progress);
		layer.restore();
		layer.filter = 'none';

		// Cutting the shape out first keeps see-through clips from showing the outgoing one below.
		context.save();
		context.drawImage(left, 0, 0, width, height);
		context.globalCompositeOperation = 'destination-out';
		context.drawImage(layer.canvas, 0, 0);
		layer.globalCompositeOperation = 'source-in';
		layer.drawImage(right, 0, 0, width, height);
		layer.restore();
		context.globalCompositeOperation = 'lighter';
		context.drawImage(layer.canvas, 0, 0);
		context.restore();
		drawObject(context, pose, settings.color, width, height);
	};
}
