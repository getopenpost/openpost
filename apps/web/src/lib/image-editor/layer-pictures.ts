import type { FabricObject } from './fabric-types';

type Matrix = [number, number, number, number, number, number];

/** A canvas and where its corner goes when the layer is at `matrix`. */
interface Picture {
	canvas: HTMLCanvasElement;
	x: number;
	y: number;
}

interface LayerPicture {
	matrix: Matrix;
	content: Picture;
	shadow: (Picture & { key: string; offsetX: number; offsetY: number }) | null;
	frame: number;
}

export interface LayerPictureCounters {
	/** Layers whose content was drawn into their picture. */
	drawn: number;
	shadowsDrawn: number;
	/** Layers drawn straight on the page: text being edited, or no room for a picture. */
	direct: number;
	pixels: number;
}

const MAX_PICTURE_PIXELS = 16_000_000;
const MAX_TOTAL_PIXELS = 48_000_000;
/** How far a picture may be stretched during a gesture before it is worth drawing again. */
const MAX_STRETCH = 1.5;

/**
 * Keeps one picture of every layer, and one of its shadow, at the size they are shown. A frame only
 * places them, so moving or fading one layer costs the same on a full page as on an empty one.
 */
export class LayerPictures {
	private readonly pictures = new Map<FabricObject, LayerPicture>();
	private readonly changed = new WeakSet<FabricObject>();
	private frame = 0;
	private pixels = 0;
	private drawn = 0;
	private shadowsDrawn = 0;
	private direct = 0;

	/** Has the layer drawn again on the next frame. */
	invalidate(object: FabricObject): void {
		this.changed.add(object);
	}

	clear(): void {
		for (const object of this.pictures.keys()) this.drop(object);
	}

	get counters(): LayerPictureCounters {
		const { drawn, shadowsDrawn, direct, pixels } = this;
		return { drawn, shadowsDrawn, direct, pixels };
	}

	resetCounters(): void {
		this.drawn = this.shadowsDrawn = this.direct = 0;
	}

	/** `moving` allows the approximate placement that keeps up with a pointer. */
	render(
		context: CanvasRenderingContext2D,
		objects: readonly FabricObject[],
		view: Matrix,
		moving: boolean,
		onError: (object: FabricObject) => void
	): void {
		this.frame += 1;
		for (const object of objects) {
			if (object.isNotVisible()) continue;
			context.save();
			try {
				this.renderObject(context, object, view, moving);
			} catch {
				onError(object);
			} finally {
				context.restore();
			}
		}
		for (const [object, picture] of this.pictures)
			if (picture.frame !== this.frame) this.drop(object);
	}

	private renderObject(
		context: CanvasRenderingContext2D,
		object: FabricObject,
		view: Matrix,
		moving: boolean
	): void {
		const matrix = multiply(view, object.calcTransformMatrix());
		const bounds = deviceBounds(object, matrix);
		const { canvas } = context;
		const shadowReach = object.shadow ? shadowSettings(object, context) : null;
		const reach = shadowReach
			? shadowReach.margin + Math.max(Math.abs(shadowReach.x), Math.abs(shadowReach.y))
			: 0;
		if (
			bounds.x - reach >= canvas.width ||
			bounds.y - reach >= canvas.height ||
			bounds.x + bounds.width + reach <= 0 ||
			bounds.y + bounds.height + reach <= 0
		)
			return;
		if ('isEditing' in object && object.isEditing) return this.renderDirect(context, object);

		let picture = this.pictures.get(object);
		const current = picture && !this.changed.has(object) && !object.dirty;
		if (!picture || !current || !canPlace(picture.matrix, matrix, moving)) {
			if (picture) this.drop(object);
			picture = this.createPicture(object, matrix, bounds, view);
			if (!picture) return this.renderDirect(context, object);
		}
		picture.frame = this.frame;
		context.globalCompositeOperation = object.globalCompositeOperation;
		// A layer with a mask is drawn on its own first, and only then faded.
		context.globalAlpha = object.__imageEditorOwnOpacity && !object.clipPath ? 1 : object.opacity;
		const move = placement(picture.matrix, matrix);
		if (shadowReach) {
			const shadow = this.shadowPicture(object, picture, shadowReach);
			if (shadow) {
				const [a, b, c, d, e, f] = move;
				// The shadow falls the same way however the layer is turned.
				context.setTransform(a, b, c, d, e + shadow.offsetX, f + shadow.offsetY);
				context.drawImage(shadow.canvas, shadow.x, shadow.y);
			}
		}
		context.setTransform(...move);
		context.drawImage(picture.content.canvas, picture.content.x, picture.content.y);
	}

	private renderDirect(context: CanvasRenderingContext2D, object: FabricObject): void {
		this.drop(object);
		this.changed.add(object);
		this.direct += 1;
		object.render(context);
	}

	private createPicture(
		object: FabricObject,
		matrix: Matrix,
		bounds: ReturnType<typeof deviceBounds>,
		view: Matrix
	): LayerPicture | undefined {
		const { x, y, width, height } = bounds;
		const size = width * height;
		if (size > MAX_PICTURE_PIXELS || this.pixels + size > MAX_TOTAL_PIXELS) return undefined;
		const [canvas, context] = newCanvas(width, height);
		const { opacity, shadow, globalCompositeOperation } = object;
		object.opacity = 1;
		object.shadow = null;
		object.globalCompositeOperation = 'source-over';
		try {
			context.translate(-x, -y);
			context.transform(...view);
			object.render(context);
		} finally {
			Object.assign(object, { opacity, shadow, globalCompositeOperation });
			// Fabric's own copy has served its purpose.
			object._removeCacheCanvas();
		}
		this.changed.delete(object);
		this.drawn += 1;
		this.pixels += size;
		const picture: LayerPicture = {
			matrix,
			content: { canvas, x, y },
			shadow: null,
			frame: this.frame
		};
		this.pictures.set(object, picture);
		return picture;
	}

	private shadowPicture(
		object: FabricObject,
		picture: LayerPicture,
		settings: ReturnType<typeof shadowSettings>
	): LayerPicture['shadow'] {
		const { color, blur, x, y, margin } = settings;
		if (!blur && !x && !y) return null;
		const offsetX = Math.floor(x);
		const offsetY = Math.floor(y);
		const key = [color, blur, x - offsetX, y - offsetY].join();
		if (picture.shadow?.key === key) return Object.assign(picture.shadow, { offsetX, offsetY });
		this.releaseShadow(picture);
		const { content } = picture;
		const width = content.canvas.width + margin * 2;
		const height = content.canvas.height + margin * 2;
		const [canvas, context] = newCanvas(width, height);
		context.shadowColor = color;
		context.shadowBlur = blur;
		// Only the shadow lands on this canvas; what casts it stays outside.
		context.shadowOffsetX = width * 2 + (x - offsetX);
		context.shadowOffsetY = y - offsetY;
		context.drawImage(content.canvas, margin - width * 2, margin);
		this.shadowsDrawn += 1;
		this.pixels += width * height;
		return (picture.shadow = {
			key,
			canvas,
			x: content.x - margin,
			y: content.y - margin,
			offsetX,
			offsetY
		});
	}

	private releaseShadow(picture: LayerPicture): void {
		if (!picture.shadow) return;
		this.release(picture.shadow.canvas);
		picture.shadow = null;
	}

	private drop(object: FabricObject): void {
		const picture = this.pictures.get(object);
		if (!picture) return;
		this.pictures.delete(object);
		this.releaseShadow(picture);
		this.release(picture.content.canvas);
	}

	private release(canvas: HTMLCanvasElement): void {
		this.pixels -= canvas.width * canvas.height;
		canvas.width = canvas.height = 0;
	}
}

function newCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Canvas drawing is unavailable.');
	return [canvas, context];
}

function multiply(a: readonly number[], b: readonly number[]): Matrix {
	return [
		a[0] * b[0] + a[2] * b[1],
		a[1] * b[0] + a[3] * b[1],
		a[0] * b[2] + a[2] * b[3],
		a[1] * b[2] + a[3] * b[3],
		a[0] * b[4] + a[2] * b[5] + a[4],
		a[1] * b[4] + a[3] * b[5] + a[5]
	];
}

function invert([a, b, c, d, e, f]: Matrix): Matrix {
	const scale = 1 / (a * d - b * c);
	return [
		d * scale,
		-b * scale,
		-c * scale,
		a * scale,
		(c * f - d * e) * scale,
		(b * e - a * f) * scale
	];
}

/** Whole pixels around everything the object can draw. */
function deviceBounds(object: FabricObject, [a, b, c, d, e, f]: Matrix) {
	// Glyphs reach past their line box; Fabric leaves half a font size around them too.
	const overhang =
		object.__imageEditorOverhang?.() ??
		('fontSize' in object ? Number(object.fontSize) / 2 + 1 : 0);
	const halfWidth = (object.width + object.strokeWidth) / 2 + overhang;
	const halfHeight = (object.height + object.strokeWidth) / 2 + overhang;
	const reachX = Math.abs(a) * halfWidth + Math.abs(c) * halfHeight + 1;
	const reachY = Math.abs(b) * halfWidth + Math.abs(d) * halfHeight + 1;
	const x = Math.floor(e - reachX);
	const y = Math.floor(f - reachY);
	return { x, y, width: Math.ceil(e + reachX) - x, height: Math.ceil(f + reachY) - y };
}

/** The shadow as Fabric would set it on the page's canvas. */
function shadowSettings(object: FabricObject, context: CanvasRenderingContext2D) {
	context.save();
	object._setShadow(context);
	const { shadowColor: color, shadowBlur: blur, shadowOffsetX: x, shadowOffsetY: y } = context;
	context.restore();
	return { color, blur, x, y, margin: Math.ceil(blur * 1.5) + 2 };
}

function onlyMoved(from: Matrix, to: Matrix): boolean {
	return [0, 1, 2, 3].every((index) => Math.abs(from[index] - to[index]) < 1e-6);
}

function isWhole(value: number): boolean {
	return Math.abs(value - Math.round(value)) < 1e-3;
}

function canPlace(from: Matrix, to: Matrix, moving: boolean): boolean {
	if (onlyMoved(from, to)) return moving || (isWhole(to[4] - from[4]) && isWhole(to[5] - from[5]));
	if (!moving || from[0] * from[3] === from[1] * from[2]) return false;
	const [a, b, c, d] = multiply(to, invert(from));
	const stretch = [Math.hypot(a, b), Math.hypot(c, d)];
	return stretch.every((scale) => scale <= MAX_STRETCH && scale >= 1 / MAX_STRETCH / 2);
}

function placement(from: Matrix, to: Matrix): Matrix {
	if (onlyMoved(from, to))
		return [1, 0, 0, 1, Math.round(to[4] - from[4]), Math.round(to[5] - from[5])];
	return multiply(to, invert(from));
}
