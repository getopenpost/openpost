import type { FabricCanvas, FabricObject } from './fabric-types';
import type { LivePixelKernel } from './live-pixel-kernel';

type Matrix = [number, number, number, number, number, number];
type CanvasBackground = FabricCanvas['backgroundColor'];

/** A canvas and where its corner goes when the layer is at `matrix`. */
interface Picture {
	canvas: HTMLCanvasElement;
	x: number;
	y: number;
}

interface ShadowPicture extends Picture {
	context: CanvasRenderingContext2D;
	imageData: ImageData | null;
	key: string;
	srcW: number;
	srcH: number;
	width: number;
	height: number;
	offsetX: number;
	offsetY: number;
}

interface LayerPicture {
	matrix: Matrix;
	content: Picture;
	alpha: Uint8Array | null;
	shadow: ShadowPicture | null;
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

export interface ScreenRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface FrameObjectState {
	object: FabricObject;
	visible: boolean;
	rect: ScreenRect | null;
	matrix: Matrix;
	opacity: number;
	blend: GlobalCompositeOperation;
	shadowKey: string;
}

interface LastFrame {
	width: number;
	height: number;
	view: Matrix;
	background: CanvasBackground;
	moving: boolean;
	objects: FrameObjectState[];
}

export type DirtyPlan =
	| { kind: 'full' }
	| { kind: 'none'; frame: LastFrame }
	| { kind: 'partial'; rect: ScreenRect; frame: LastFrame };

const MAX_PICTURE_PIXELS = 16_000_000;
const MAX_TOTAL_PIXELS = 48_000_000;
/** How far a picture may be stretched during a gesture before it is worth drawing again. */
const MAX_STRETCH = 1.5;
/** A shadow blur larger than 16 px carries no detail finer than 8 px, so halving stays smooth. */
const SHADOW_ENOUGH_BLUR = 8;

/**
 * Keeps one picture of every layer, and one of its shadow, at the size they are shown. A frame only
 * places them, so moving or fading one layer costs the same on a full page as on an empty one.
 */
export class LayerPictures {
	private readonly pictures = new Map<FabricObject, LayerPicture>();
	private readonly changed = new WeakSet<FabricObject>();
	private shadowAlphaScratch = new Uint8Array(0);
	private lastFrame: LastFrame | null = null;
	private frame = 0;
	private pixels = 0;
	private drawn = 0;
	private shadowsDrawn = 0;
	private direct = 0;

	constructor(private readonly kernel?: () => LivePixelKernel | null) {}

	/** Has the layer drawn again on the next frame. */
	invalidate(object: FabricObject): void {
		this.changed.add(object);
	}

	clear(): void {
		for (const object of this.pictures.keys()) this.drop(object);
		this.shadowAlphaScratch = new Uint8Array(0);
		this.lastFrame = null;
	}

	get counters(): LayerPictureCounters {
		const { drawn, shadowsDrawn, direct, pixels } = this;
		return { drawn, shadowsDrawn, direct, pixels };
	}

	resetCounters(): void {
		this.drawn = this.shadowsDrawn = this.direct = 0;
	}

	/**
	 * Decides whether the previous canvas frame can be updated inside a clipped dirty rectangle
	 * instead of re-compositing every untouched layer.
	 */
	planDirtyRect(
		context: CanvasRenderingContext2D,
		objects: readonly FabricObject[],
		view: Matrix,
		background: CanvasBackground,
		moving: boolean,
		shadowBlurConstant = 1
	): DirtyPlan {
		const { width, height } = context.canvas;
		const previous = this.lastFrame;
		if (
			!previous ||
			previous.width !== width ||
			previous.height !== height ||
			previous.background !== background ||
			previous.objects.length !== objects.length ||
			!matrixEqual(previous.view, view)
		)
			return { kind: 'full' };

		const states: FrameObjectState[] = [];
		let minX = width;
		let minY = height;
		let maxX = 0;
		let maxY = 0;
		let anyDirty = false;

		for (let i = 0; i < objects.length; i++) {
			const object = objects[i];
			const prev = previous.objects[i];
			if (object !== prev.object) return { kind: 'full' };
			if ('isEditing' in object && object.isEditing) return { kind: 'full' };
			const next = this.captureState(context, object, view, shadowBlurConstant, width, height);
			states.push(next);
			const pic = this.pictures.get(object);
			const needsCrisp = Boolean(
				previous.moving &&
				!moving &&
				pic &&
				next.visible &&
				!canPlace(pic.matrix, next.matrix, false)
			);
			const objectChanged =
				prev.visible !== next.visible ||
				prev.opacity !== next.opacity ||
				prev.blend !== next.blend ||
				prev.shadowKey !== next.shadowKey ||
				!matrixEqual(prev.matrix, next.matrix) ||
				this.changed.has(object) ||
				object.dirty ||
				needsCrisp;
			if (!objectChanged) continue;
			if (prev.visible && prev.rect) {
				minX = Math.min(minX, prev.rect.x);
				minY = Math.min(minY, prev.rect.y);
				maxX = Math.max(maxX, prev.rect.x + prev.rect.width);
				maxY = Math.max(maxY, prev.rect.y + prev.rect.height);
				anyDirty = true;
			}
			if (next.visible && next.rect) {
				minX = Math.min(minX, next.rect.x);
				minY = Math.min(minY, next.rect.y);
				maxX = Math.max(maxX, next.rect.x + next.rect.width);
				maxY = Math.max(maxY, next.rect.y + next.rect.height);
				anyDirty = true;
			}
		}

		const nextFrame: LastFrame = {
			width,
			height,
			view: [...view],
			background,
			moving,
			objects: states
		};
		if (!anyDirty) return { kind: 'none', frame: nextFrame };

		const x = Math.max(0, Math.floor(minX) - 2);
		const y = Math.max(0, Math.floor(minY) - 2);
		const right = Math.min(width, Math.ceil(maxX) + 2);
		const bottom = Math.min(height, Math.ceil(maxY) + 2);
		const rw = right - x;
		const rh = bottom - y;
		if (rw <= 0 || rh <= 0) return { kind: 'none', frame: nextFrame };
		if (rw * rh >= width * height * 0.65) return { kind: 'full' };
		return {
			kind: 'partial',
			rect: { x, y, width: rw, height: rh },
			frame: nextFrame
		};
	}

	commitFrame(frame: LastFrame): void {
		this.lastFrame = frame;
	}

	/**
	 * Tests whether `object`'s cached picture has an opaque pixel within `tolerance` device pixels
	 * of `(x, y)`. Returns null when no current picture is cached or when a drop shadow may still
	 * cover a transparent hole.
	 */
	isOpaqueAt(
		object: FabricObject,
		view: Matrix,
		x: number,
		y: number,
		tolerance: number
	): boolean | null {
		if (object.opacity === 0) return false;
		const picture = this.pictures.get(object);
		if (!picture || this.changed.has(object) || object.dirty) return null;
		const matrix = multiply(view, object.calcTransformMatrix());
		const move = placement(picture.matrix, matrix);
		if (Math.abs(move[0] * move[3] - move[1] * move[2]) < 1e-9) return null;
		const inv = invert(move);
		const px = inv[0] * x + inv[2] * y + inv[4] - picture.content.x;
		const py = inv[1] * x + inv[3] * y + inv[5] - picture.content.y;
		const { canvas } = picture.content;
		const { width, height } = canvas;
		const x0 = Math.max(0, Math.floor(px - tolerance));
		const y0 = Math.max(0, Math.floor(py - tolerance));
		const x1 = Math.min(width - 1, Math.ceil(px + tolerance));
		const y1 = Math.min(height - 1, Math.ceil(py + tolerance));
		if (x0 > x1 || y0 > y1) return object.shadow ? null : false;
		if (picture.alpha) {
			for (let iy = y0; iy <= y1; iy++) {
				const row = iy * width;
				for (let ix = x0; ix <= x1; ix++) {
					if (picture.alpha[row + ix] > 0) return true;
				}
			}
			return object.shadow ? null : false;
		}
		const context = canvas.getContext('2d');
		if (!context) return null;
		const { data } = context.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
		for (let i = 3; i < data.length; i += 4) {
			if (data[i] > 0) return true;
		}
		return object.shadow ? null : false;
	}

	/** `moving` allows the approximate placement that keeps up with a pointer. */
	render(
		context: CanvasRenderingContext2D,
		objects: readonly FabricObject[],
		view: Matrix,
		moving: boolean,
		onError: (object: FabricObject) => void,
		shadowBlurConstant = 1,
		clipRect?: ScreenRect,
		background?: CanvasBackground,
		preparedFrame?: LastFrame
	): void {
		this.frame += 1;
		let hadError = false;
		const states: FrameObjectState[] | null = preparedFrame ? null : [];
		const { width, height } = context.canvas;
		for (let i = 0; i < objects.length; i++) {
			const object = objects[i];
			const prepared = preparedFrame?.objects[i];
			if (prepared ? !prepared.visible : object.isNotVisible()) {
				if (states) {
					states.push({
						object,
						visible: false,
						rect: null,
						matrix: [1, 0, 0, 1, 0, 0],
						opacity: object.opacity,
						blend: object.globalCompositeOperation,
						shadowKey: ''
					});
				}
				continue;
			}
			if (clipRect && prepared && (!prepared.rect || !rectsIntersect(prepared.rect, clipRect))) {
				const cached = this.pictures.get(object);
				if (cached) cached.frame = this.frame;
				continue;
			}
			context.save();
			try {
				const renderedState = this.renderObject(
					context,
					object,
					view,
					moving,
					shadowBlurConstant,
					clipRect,
					states !== null
				);
				if (states && renderedState) states.push(renderedState);
			} catch {
				hadError = true;
				onError(object);
			} finally {
				context.restore();
			}
		}
		for (const [object, picture] of this.pictures)
			if (picture.frame !== this.frame) this.drop(object);
		if (hadError) {
			this.lastFrame = null;
		} else if (preparedFrame) {
			this.lastFrame = preparedFrame;
		} else if (states && background !== undefined) {
			this.lastFrame = {
				width,
				height,
				view: [...view],
				background,
				moving,
				objects: states
			};
		} else {
			this.lastFrame = null;
		}
	}

	private captureState(
		context: CanvasRenderingContext2D,
		object: FabricObject,
		view: Matrix,
		shadowBlurConstant: number,
		canvasWidth: number,
		canvasHeight: number
	): FrameObjectState {
		if (object.isNotVisible()) {
			return {
				object,
				visible: false,
				rect: null,
				matrix: [1, 0, 0, 1, 0, 0],
				opacity: object.opacity,
				blend: object.globalCompositeOperation,
				shadowKey: ''
			};
		}
		const matrix = multiply(view, object.calcTransformMatrix());
		const bounds = deviceBounds(object, matrix);
		const shadowReach = object.shadow
			? shadowSettings(object, context, view, shadowBlurConstant)
			: null;
		const rect = objectScreenRect(bounds, shadowReach, canvasWidth, canvasHeight);
		const shadowKey = shadowReach
			? `${shadowReach.color},${shadowReach.blur},${shadowReach.x},${shadowReach.y}`
			: '';
		return {
			object,
			visible: true,
			rect,
			matrix,
			opacity: object.opacity,
			blend: object.globalCompositeOperation,
			shadowKey
		};
	}

	private renderObject(
		context: CanvasRenderingContext2D,
		object: FabricObject,
		view: Matrix,
		moving: boolean,
		shadowBlurConstant: number,
		clipRect?: ScreenRect,
		recordState = false
	): FrameObjectState | null {
		const matrix = multiply(view, object.calcTransformMatrix());
		const bounds = deviceBounds(object, matrix);
		const { canvas } = context;
		const shadowReach = object.shadow
			? shadowSettings(object, context, view, shadowBlurConstant)
			: null;
		const rect = objectScreenRect(bounds, shadowReach, canvas.width, canvas.height);
		const state: FrameObjectState | null = recordState
			? {
					object,
					visible: true,
					rect,
					matrix,
					opacity: object.opacity,
					blend: object.globalCompositeOperation,
					shadowKey: shadowReach
						? `${shadowReach.color},${shadowReach.blur},${shadowReach.x},${shadowReach.y}`
						: ''
				}
			: null;
		if (!rect) return state;
		if (clipRect && !rectsIntersect(rect, clipRect)) {
			const cached = this.pictures.get(object);
			if (cached) cached.frame = this.frame;
			return state;
		}
		if ('isEditing' in object && object.isEditing) {
			this.renderDirect(context, object);
			return state;
		}
		// An unmasked, unshadowed photo whose live graded/blurred canvas is already at screen size
		// can draw directly without copying into a second offscreen layer picture. Unadjusted photos
		// still cache at screen size in `picture.content.canvas` so drags never downscale raw bitmaps.
		const viewZoom = Math.max(Math.hypot(view[0], view[1]), Math.hypot(view[2], view[3]));
		if (
			object.__imageEditorPhoto &&
			!object.clipPath &&
			!shadowReach &&
			object.__imageEditorPhoto.isScreenCached(viewZoom)
		) {
			this.drop(object);
			this.changed.delete(object);
			object.dirty = false;
			context.globalCompositeOperation = object.globalCompositeOperation;
			context.globalAlpha = object.opacity;
			context.setTransform(...matrix);
			object.__imageEditorPhoto.draw(context, viewZoom);
			return state;
		}

		let picture = this.pictures.get(object);
		const current = picture && !this.changed.has(object) && !object.dirty;
		if (!picture || !current || !canPlace(picture.matrix, matrix, moving)) {
			picture = this.createPicture(object, matrix, bounds, view, picture);
			if (!picture) {
				this.renderDirect(context, object);
				return state;
			}
		}
		picture.frame = this.frame;
		context.globalCompositeOperation = object.globalCompositeOperation;
		// A layer with a mask is drawn on its own first, and only then faded.
		context.globalAlpha = object.__imageEditorOwnOpacity && !object.clipPath ? 1 : object.opacity;
		const move = placement(picture.matrix, matrix);
		if (shadowReach) {
			const shadow = this.shadowPicture(picture, shadowReach);
			if (shadow) {
				const [a, b, c, d, e, f] = move;
				// The shadow falls the same way however the layer is turned.
				context.setTransform(a, b, c, d, e + shadow.offsetX, f + shadow.offsetY);
				context.drawImage(
					shadow.canvas,
					0,
					0,
					shadow.srcW,
					shadow.srcH,
					shadow.x,
					shadow.y,
					shadow.width,
					shadow.height
				);
			}
		}
		context.setTransform(...move);
		context.drawImage(picture.content.canvas, picture.content.x, picture.content.y);
		return state;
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
		view: Matrix,
		existing?: LayerPicture
	): LayerPicture | undefined {
		const { x, y, width, height } = bounds;
		const size = width * height;
		const reusable =
			existing &&
			existing.content.canvas.width === width &&
			existing.content.canvas.height === height;
		let canvas: HTMLCanvasElement;
		let context: CanvasRenderingContext2D;
		if (reusable) {
			this.releaseShadow(existing);
			existing.alpha = null;
			canvas = existing.content.canvas;
			const reusedContext = canvas.getContext('2d');
			if (!reusedContext) {
				this.drop(object);
				return undefined;
			}
			context = reusedContext;
			context.setTransform(1, 0, 0, 1, 0, 0);
			context.clearRect(0, 0, width, height);
		} else {
			if (existing) this.drop(object);
			if (size > MAX_PICTURE_PIXELS || this.pixels + size > MAX_TOTAL_PIXELS) return undefined;
			[canvas, context] = newCanvas(width, height);
		}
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
		if (reusable) {
			existing.matrix = matrix;
			existing.content.x = x;
			existing.content.y = y;
			existing.frame = this.frame;
			return existing;
		}
		this.pixels += size;
		const picture: LayerPicture = {
			matrix,
			content: { canvas, x, y },
			alpha: null,
			shadow: null,
			frame: this.frame
		};
		this.pictures.set(object, picture);
		return picture;
	}

	private shadowPicture(
		picture: LayerPicture,
		settings: ReturnType<typeof shadowSettings>
	): LayerPicture['shadow'] {
		const { color, blur, x, y, margin } = settings;
		if (!blur && !x && !y) return null;
		const key = `${color},${blur}`;
		if (picture.shadow?.key === key) {
			picture.shadow.offsetX = x;
			picture.shadow.offsetY = y;
			return picture.shadow;
		}
		const parsed = parseShadowColor(color);
		if (parsed && parsed.alpha <= 0) {
			this.releaseShadow(picture);
			return null;
		}
		const kernel = parsed ? (this.kernel?.() ?? null) : null;
		if (parsed && kernel) {
			const blurred = this.blurShadowWasm(
				picture,
				kernel,
				key,
				blur,
				parsed.rgb,
				parsed.alpha,
				x,
				y
			);
			if (blurred) return blurred;
		}
		return this.blurShadowCanvas(picture, key, color, blur, margin, x, y);
	}

	private blurShadowWasm(
		picture: LayerPicture,
		kernel: LivePixelKernel,
		key: string,
		blur: number,
		rgb: number,
		shadowAlpha: number,
		offsetX: number,
		offsetY: number
	): ShadowPicture | null {
		const { content } = picture;
		const cw = content.canvas.width;
		const ch = content.canvas.height;
		const alpha = this.contentAlpha(picture);
		if (!alpha) return null;

		const down =
			blur > SHADOW_ENOUGH_BLUR * 2 ? 2 ** Math.floor(Math.log2(blur / SHADOW_ENOUGH_BLUR)) : 1;
		const scaledBlur = blur / down;
		const pad = scaledBlur > 0.05 ? Math.ceil(scaledBlur * 1.5) + 2 : 0;
		const scaledW = Math.ceil(cw / down);
		const scaledH = Math.ceil(ch / down);
		const sw = scaledW + pad * 2;
		const sh = scaledH + pad * 2;
		const count = sw * sh;
		if (count > MAX_PICTURE_PIXELS) return null;

		if (this.shadowAlphaScratch.byteLength < count) this.shadowAlphaScratch = new Uint8Array(count);
		const padded = this.shadowAlphaScratch.subarray(0, count);
		padded.fill(0);
		if (down === 1) {
			for (let row = 0; row < ch; row++) {
				padded.set(alpha.subarray(row * cw, (row + 1) * cw), (row + pad) * sw + pad);
			}
		} else {
			const area = down * down;
			const half = area >> 1;
			for (let dy = 0; dy < scaledH; dy++) {
				const sy0 = dy * down;
				const sy1 = Math.min(ch, sy0 + down);
				const dstRow = (dy + pad) * sw + pad;
				for (let dx = 0; dx < scaledW; dx++) {
					const sx0 = dx * down;
					const sx1 = Math.min(cw, sx0 + down);
					let sum = 0;
					for (let sy = sy0; sy < sy1; sy++) {
						const srcRow = sy * cw;
						for (let sx = sx0; sx < sx1; sx++) sum += alpha[srcRow + sx];
					}
					padded[dstRow + dx] = (sum + half) / area;
				}
			}
		}

		const existing = picture.shadow;
		let canvas: HTMLCanvasElement;
		let context: CanvasRenderingContext2D;
		let imageData: ImageData;
		if (
			existing &&
			existing.canvas.width >= sw &&
			existing.canvas.height >= sh &&
			existing.canvas.width <= sw * 2 + 64 &&
			existing.canvas.height <= sh * 2 + 64
		) {
			canvas = existing.canvas;
			context = existing.context;
			// Clear stale pixels outside (sw, sh) so bilinear upscaling never samples past the source edge.
			context.clearRect(0, 0, canvas.width, canvas.height);
			imageData =
				existing.imageData && existing.imageData.width === sw && existing.imageData.height === sh
					? existing.imageData
					: context.createImageData(sw, sh);
		} else {
			this.releaseShadow(picture);
			const capW = Math.min(cw + pad * 2 + 64, Math.max(sw, Math.ceil(sw / 32) * 32));
			const capH = Math.min(ch + pad * 2 + 64, Math.max(sh, Math.ceil(sh / 32) * 32));
			const w = Math.max(sw, capW);
			const h = Math.max(sh, capH);
			if (this.pixels + w * h > MAX_TOTAL_PIXELS) return null;
			[canvas, context] = newCanvas(w, h);
			this.pixels += w * h;
			imageData = context.createImageData(sw, sh);
		}

		if (!kernel.blurAlphaShadow(padded, imageData.data, sw, sh, scaledBlur, rgb, shadowAlpha)) {
			if (!existing || picture.shadow !== existing) {
				this.pixels -= canvas.width * canvas.height;
				canvas.width = canvas.height = 0;
			}
			return null;
		}
		context.putImageData(imageData, 0, 0);
		this.shadowsDrawn += 1;
		return (picture.shadow = {
			key,
			canvas,
			context,
			imageData,
			srcW: sw,
			srcH: sh,
			x: content.x - pad * down,
			y: content.y - pad * down,
			width: sw * down,
			height: sh * down,
			offsetX,
			offsetY
		});
	}

	private blurShadowCanvas(
		picture: LayerPicture,
		key: string,
		color: string,
		blur: number,
		margin: number,
		offsetX: number,
		offsetY: number
	): ShadowPicture {
		this.releaseShadow(picture);
		const { content } = picture;
		const width = content.canvas.width + margin * 2;
		const height = content.canvas.height + margin * 2;
		const [canvas, context] = newCanvas(width, height);
		context.shadowColor = color;
		context.shadowBlur = blur;
		// Only the shadow lands on this canvas; what casts it stays outside.
		context.shadowOffsetX = width * 2;
		context.shadowOffsetY = 0;
		context.drawImage(content.canvas, margin - width * 2, margin);
		this.shadowsDrawn += 1;
		this.pixels += width * height;
		return (picture.shadow = {
			key,
			canvas,
			context,
			imageData: null,
			srcW: width,
			srcH: height,
			x: content.x - margin,
			y: content.y - margin,
			width,
			height,
			offsetX,
			offsetY
		});
	}

	private contentAlpha(picture: LayerPicture): Uint8Array | null {
		if (picture.alpha) return picture.alpha;
		const { canvas } = picture.content;
		const context = canvas.getContext('2d');
		if (!context) return null;
		const { width, height } = canvas;
		const { data } = context.getImageData(0, 0, width, height);
		const alpha = new Uint8Array(width * height);
		for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
		return (picture.alpha = alpha);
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
		picture.alpha = null;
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

function parseShadowColor(color: string): { rgb: number; alpha: number } | null {
	const trimmed = color.trim();
	if (trimmed.startsWith('#')) {
		const hex = trimmed.slice(1);
		if (hex.length === 3 || hex.length === 4) {
			const r = Number.parseInt(hex[0] + hex[0], 16);
			const g = Number.parseInt(hex[1] + hex[1], 16);
			const b = Number.parseInt(hex[2] + hex[2], 16);
			const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
			if ([r, g, b, a].some(Number.isNaN)) return null;
			return {
				rgb: (r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16),
				alpha: a
			};
		}
		if (hex.length === 6 || hex.length === 8) {
			const r = Number.parseInt(hex.slice(0, 2), 16);
			const g = Number.parseInt(hex.slice(2, 4), 16);
			const b = Number.parseInt(hex.slice(4, 6), 16);
			const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
			if ([r, g, b, a].some(Number.isNaN)) return null;
			return {
				rgb: (r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16),
				alpha: a
			};
		}
		return null;
	}
	const match =
		/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*\.?\d+))?\s*\)$/i.exec(
			trimmed
		);
	if (!match) return null;
	const r = Math.min(255, Math.max(0, Math.round(Number(match[1]))));
	const g = Math.min(255, Math.max(0, Math.round(Number(match[2]))));
	const b = Math.min(255, Math.max(0, Math.round(Number(match[3]))));
	const a = match[4] !== undefined ? Math.min(1, Math.max(0, Number(match[4]))) : 1;
	return { rgb: r | (g << 8) | (b << 16), alpha: a };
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
	return {
		x,
		y,
		width: Math.ceil(e + reachX) - x,
		height: Math.ceil(f + reachY) - y
	};
}

/** The shadow as Fabric would set it on the page's canvas. */
function shadowSettings(
	object: FabricObject,
	context: CanvasRenderingContext2D,
	view: Matrix,
	blurConstant: number
) {
	const shadow = object.shadow;
	if (shadow && shadow.nonScaling) {
		const retina = object.getCanvasRetinaScaling();
		const multX = view[0] * retina;
		const multY = view[3] * retina;
		const blur = Math.max(0, shadow.blur * blurConstant * (multX + multY) * 0.5);
		const x = shadow.offsetX * multX;
		const y = shadow.offsetY * multY;
		return {
			color: shadow.color,
			blur,
			x,
			y,
			margin: Math.ceil(blur * 1.5) + 2
		};
	}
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

function matrixEqual(a: Matrix, b: Matrix): boolean {
	for (let i = 0; i < 6; i++) if (Math.abs(a[i] - b[i]) > 1e-6) return false;
	return true;
}

function objectScreenRect(
	bounds: { x: number; y: number; width: number; height: number },
	shadow: ReturnType<typeof shadowSettings> | null,
	canvasWidth: number,
	canvasHeight: number
): ScreenRect | null {
	let minX = bounds.x;
	let minY = bounds.y;
	let maxX = bounds.x + bounds.width;
	let maxY = bounds.y + bounds.height;
	if (shadow) {
		minX = Math.min(minX, bounds.x + shadow.x - shadow.margin);
		minY = Math.min(minY, bounds.y + shadow.y - shadow.margin);
		maxX = Math.max(maxX, bounds.x + bounds.width + shadow.x + shadow.margin);
		maxY = Math.max(maxY, bounds.y + bounds.height + shadow.y + shadow.margin);
	}
	if (minX >= canvasWidth || minY >= canvasHeight || maxX <= 0 || maxY <= 0) return null;
	const x = Math.max(0, Math.floor(minX));
	const y = Math.max(0, Math.floor(minY));
	return {
		x,
		y,
		width: Math.min(canvasWidth, Math.ceil(maxX)) - x,
		height: Math.min(canvasHeight, Math.ceil(maxY)) - y
	};
}

function rectsIntersect(a: ScreenRect, b: ScreenRect): boolean {
	return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}
