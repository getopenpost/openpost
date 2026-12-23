/**
 * Makes the frames a software video encoder reads. Most frames of a timeline are a decoded frame
 * with little or nothing on top, and those never need the canvas: its way to RGB, to the GPU and
 * back costs more than everything else around the encoder.
 *
 * An encoder starts a new stream when the colour space of its frames changes, so every picture
 * from here, drawn or not, is in VIDEO_COLOR_SPACE.
 */
import { canEncodeVideo, type VideoCodec } from 'mediabunny';
import {
	drawTransformedLayer,
	type StackLayerSource,
	type StackTransitionParticipant
} from './canvas-stack-compositor';
import { hasCropFeather } from './crop-layout';
import { isPlainItem, isSmallCover } from './picture-layers';
import { mediaDrawGeometry } from './render-geometry';
import { PlanarCanvasReader } from './planar-canvas-reader';
import {
	blendPicturePatch,
	createPicturePatch,
	PatchMemory,
	planarByteLength,
	repaintPicturePatch,
	updatePicturePatch,
	VIDEO_COLOR_SPACE,
	type PicturePatch,
	type PixelRect
} from './planar-picture';

export interface PictureLayerSource extends StackLayerSource {
	/** Changes with the pixels when the source object stays the same. */
	revision?: number;
	/** Set when only this part differs from an earlier revision. */
	change?: { since: number; area: PixelRect };
}

export interface PictureLayer extends StackTransitionParticipant {
	source: PictureLayerSource | null;
}

interface CachedPatch {
	source: CanvasImageSource;
	revision: number | undefined;
	placement: string;
	frame: number;
	/** What it looks like, and that as a patch. Missing while it has not been read. */
	picture?: CoverPicture;
}

interface CoverPicture {
	area: PixelRect;
	/** What the patch was made from. Missing after an update of only a part. */
	pixels?: Uint8ClampedArray;
	patch: PicturePatch | null;
}

/** Above this share of the picture, a cover that keeps changing is cheaper to draw. */
const MAX_CHANGING_COVER = 0.25;
const PLACEMENT_TOLERANCE = 1e-3;

const sameRect = (left: PixelRect, right: PixelRect): boolean =>
	left.x === right.x &&
	left.y === right.y &&
	left.width === right.width &&
	left.height === right.height;

const near = (value: number, expected: number): boolean =>
	Math.abs(value - expected) < PLACEMENT_TOLERANCE;

/**
 * Whether frames for this encoder are best made in memory. A hardware encoder takes canvas frames
 * from the GPU, and bringing them to the CPU first would only slow it down.
 */
export async function encodesFromMemory(settings: {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
}): Promise<boolean> {
	const { codec, width, height, bitrate } = settings;
	// Chroma samples cover two pixels each way, so odd sizes keep the canvas.
	if (width % 2 !== 0 || height % 2 !== 0) return false;
	return !(await canEncodeVideo(codec, {
		width,
		height,
		bitrate,
		hardwareAcceleration: 'prefer-hardware'
	}));
}

const isPlainLayer = ({ item, masks }: PictureLayer): boolean =>
	isPlainItem(item) && !masks?.length;

function isPlanarVideoFrame(
	source: CanvasImageSource,
	width: number,
	height: number
): source is VideoFrame {
	if (!(source instanceof VideoFrame)) return false;
	const { colorSpace, visibleRect } = source;
	return (
		(source.format === 'I420' || source.format === 'NV12') &&
		visibleRect?.width === width &&
		visibleRect.height === height &&
		source.displayWidth === width &&
		source.displayHeight === height &&
		colorSpace.primaries === VIDEO_COLOR_SPACE.primaries &&
		colorSpace.transfer === VIDEO_COLOR_SPACE.transfer &&
		colorSpace.matrix === VIDEO_COLOR_SPACE.matrix &&
		colorSpace.fullRange === VIDEO_COLOR_SPACE.fullRange
	);
}

/**
 * Where a layer's own pixels land in the picture when each fills exactly `drawWidth` by
 * `drawHeight`, opaque. Null when they are scaled, turned or cut.
 */
function placedAsItIs(
	layer: PictureLayer,
	width: number,
	height: number,
	drawWidth: number,
	drawHeight: number
): { x: number; y: number } | null {
	const { source, item, alpha } = layer;
	if (!source || alpha !== 1) return null;
	const transform = item.transform ?? {};
	if (
		(transform.rotation ?? 0) % 360 !== 0 ||
		transform.flipHorizontal ||
		transform.flipVertical ||
		(transform.scaleX ?? 1) !== 1 ||
		(transform.scaleY ?? 1) !== 1 ||
		(transform.cornerRadius ?? 0) > 0
	)
		return null;
	const geometry = mediaDrawGeometry(item, source.width, source.height, width, height);
	const covers = (rect: PixelRect): boolean =>
		near(rect.x, 0) &&
		near(rect.y, 0) &&
		near(rect.width, drawWidth) &&
		near(rect.height, drawHeight);
	const x = Math.round(geometry.centerX - geometry.anchorX);
	const y = Math.round(geometry.centerY - geometry.anchorY);
	if (
		geometry.pointer ||
		hasCropFeather(geometry.featherPixels) ||
		!near(geometry.centerX - geometry.anchorX, x) ||
		!near(geometry.centerY - geometry.anchorY, y) ||
		!near(geometry.drawWidth, drawWidth) ||
		!near(geometry.drawHeight, drawHeight) ||
		!covers(geometry.mediaRect) ||
		!covers(geometry.viewportRect) ||
		geometry.sourceX !== 0 ||
		geometry.sourceY !== 0 ||
		geometry.sourceWidth !== source.width ||
		geometry.sourceHeight !== source.height
	)
		return null;
	return { x, y };
}

/** The decoded frame of a layer that shows exactly that frame and hides everything below it. */
export function untouchedVideoFrame(
	layer: PictureLayer,
	width: number,
	height: number
): VideoFrame | null {
	const { source, item } = layer;
	if (item.type !== 'video' || !source || !isPlainLayer(layer)) return null;
	const place = placedAsItIs(layer, width, height, width, height);
	if (place?.x !== 0 || place.y !== 0) return null;
	return isPlanarVideoFrame(source.source, width, height) ? source.source : null;
}

/** The even-sized part of the picture a layer can paint, or null when only the canvas can tell. */
export function coverArea(layer: PictureLayer, width: number, height: number): PixelRect | null {
	const { source, item } = layer;
	if (!source || !isSmallCover(item) || !isPlainLayer(layer)) return null;
	const transform = item.transform ?? {};
	const geometry = mediaDrawGeometry(item, source.width, source.height, width, height);
	const angle = ((transform.rotation ?? 0) * Math.PI) / 180;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const scaleX = (transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1);
	const scaleY = (transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1);
	let left = Infinity;
	let top = Infinity;
	let right = -Infinity;
	let bottom = -Infinity;
	for (const cornerX of [0, geometry.drawWidth])
		for (const cornerY of [0, geometry.drawHeight]) {
			const x = (cornerX - geometry.anchorX) * scaleX;
			const y = (cornerY - geometry.anchorY) * scaleY;
			const pictureX = geometry.centerX + x * cos - y * sin;
			const pictureY = geometry.centerY + x * sin + y * cos;
			left = Math.min(left, pictureX);
			right = Math.max(right, pictureX);
			top = Math.min(top, pictureY);
			bottom = Math.max(bottom, pictureY);
		}
	// One more pixel each way for smoothed edges, then whole chroma samples.
	const x = Math.max(0, Math.floor((left - 1) / 2) * 2);
	const y = Math.max(0, Math.floor((top - 1) / 2) * 2);
	return {
		x,
		y,
		width: Math.max(0, Math.min(width, Math.ceil((right + 1) / 2) * 2) - x),
		height: Math.max(0, Math.min(height, Math.ceil((bottom + 1) / 2) * 2) - y)
	};
}

export class VideoPictureComposer {
	/** Copied pictures never need it. */
	private planes: Uint8Array<ArrayBuffer> | null = null;
	/** Undefined until a drawn canvas needs it: it takes a GPU context. */
	private reader: PlanarCanvasReader | null | undefined;
	private coverContext: OffscreenCanvasRenderingContext2D | null = null;
	private readonly patches = new Map<string, CachedPatch>();
	private readonly memory = new PatchMemory();
	/** Patches of the last composed picture. */
	private composed: readonly PicturePatch[] = [];

	constructor(
		private readonly width: number,
		private readonly height: number
	) {}

	private pictureBytes(): Uint8Array<ArrayBuffer> {
		return (this.planes ??= new Uint8Array(PlanarCanvasReader.byteLength(this.width, this.height)));
	}

	/**
	 * The finished picture of these layers, bottom first, or null when they need the canvas.
	 * The caller owns the returned frame.
	 */
	async compose(layers: readonly PictureLayer[], frame: number): Promise<VideoFrame | null> {
		let base: VideoFrame | null = null;
		let first = layers.length;
		while (!base && first > 0) {
			first--;
			base = untouchedVideoFrame(layers[first]!, this.width, this.height);
		}
		if (!base) return null;
		const patches = this.coverPatches(layers.slice(first + 1), frame);
		if (!patches) return null;
		this.recycle(this.composed);
		this.composed = patches;
		if (patches.length === 0) return base.clone();

		const format = base.format === 'NV12' ? 'NV12' : 'I420';
		const lumaSize = this.width * this.height;
		await base.copyTo(this.pictureBytes(), {
			layout:
				format === 'NV12'
					? [
							{ offset: 0, stride: this.width },
							{ offset: lumaSize, stride: this.width }
						]
					: [
							{ offset: 0, stride: this.width },
							{ offset: lumaSize, stride: this.width / 2 },
							{ offset: (lumaSize * 5) / 4, stride: this.width / 2 }
						]
		});
		const picture = {
			format,
			width: this.width,
			height: this.height,
			data: this.pictureBytes()
		} as const;
		for (const patch of patches) blendPicturePatch(picture, patch);
		return this.frameFromPlanes(format);
	}

	/**
	 * What these layers put on top of a picture, bottom first, or null when they need the canvas.
	 * A layer that looks the same in the next frame gives the same patch object.
	 */
	coverPatches(covers: readonly PictureLayer[], frame: number): PicturePatch[] | null {
		for (const [id, cached] of this.patches)
			if (Math.abs(cached.frame - frame) > 1) this.patches.delete(id);
		const patches: PicturePatch[] = [];
		for (const layer of covers) {
			const patch = this.coverPatch(layer, frame);
			if (patch === undefined) return null;
			if (patch) patches.push(patch);
		}
		return patches;
	}

	/** Reuses the memory of patches the caller is done with. Those still on show are kept. */
	recycle(patches: Iterable<PicturePatch>): void {
		const shown = new Set([...this.patches.values()].map(({ picture }) => picture?.patch));
		for (const patch of patches) if (!shown.has(patch)) this.memory.give(patch);
	}

	/** A drawn canvas as a picture. The caller owns the returned frame. */
	fromCanvas(canvas: OffscreenCanvas): VideoFrame {
		if (this.reader === undefined) this.reader = PlanarCanvasReader.create(this.width, this.height);
		if (!this.reader?.read(canvas, this.pictureBytes())) {
			const area = { x: 0, y: 0, width: this.width, height: this.height };
			const pixels = canvas.getContext('2d')!.getImageData(0, 0, area.width, area.height).data;
			const patch = createPicturePatch(pixels, area);
			// Black, for a canvas with see-through parts.
			this.pictureBytes()
				.fill(16, 0, area.width * area.height)
				.fill(128, area.width * area.height);
			if (patch) blendPicturePatch({ format: 'I420', ...area, data: this.pictureBytes() }, patch);
		}
		return this.frameFromPlanes('I420');
	}

	/** Copies the planes, so the next picture can reuse them at once. */
	private frameFromPlanes(format: 'I420' | 'NV12'): VideoFrame {
		return new VideoFrame(
			this.pictureBytes().subarray(0, planarByteLength(this.width, this.height)),
			{
				format,
				codedWidth: this.width,
				codedHeight: this.height,
				timestamp: 0,
				colorSpace: VIDEO_COLOR_SPACE
			}
		);
	}

	/** The layer's own pixels, kept for as long as it looks the same. Undefined to use the canvas. */
	private coverPatch(layer: PictureLayer, frame: number): PicturePatch | null | undefined {
		const area = coverArea(layer, this.width, this.height);
		if (!area) return undefined;
		const { item, alpha } = layer;
		const { source, revision, width, height } = layer.source!;
		const placement = JSON.stringify([item.transform, item.crop, alpha, width, height]);
		const known = this.patches.get(item.id);
		const same =
			known?.source === source && known.revision === revision && known.placement === placement;
		if (same && known.picture) {
			known.frame = frame;
			return known.picture.patch;
		}
		const cached: CachedPatch = { source, revision, placement, frame };
		this.patches.set(item.id, cached);
		if (area.width === 0 || area.height === 0) return null;
		const share = (area.width * area.height) / (this.width * this.height);
		if (known && !same && share > MAX_CHANGING_COVER) return undefined;
		const last = known && known.placement === placement ? known : undefined;
		cached.picture =
			this.partlyChanged(layer, area, last) ?? this.wholeCover(layer, area, last?.picture);
		return cached.picture.patch;
	}

	/** The last picture with only the reported change read again, or null when that is not enough. */
	private partlyChanged(
		layer: PictureLayer,
		area: PixelRect,
		last: CachedPatch | undefined
	): CoverPicture | null {
		const patch = last?.picture?.patch;
		const { change, source: canvas, width, height } = layer.source!;
		if (
			!patch ||
			!change ||
			change.since !== last.revision ||
			canvas !== last.source ||
			!(canvas instanceof OffscreenCanvas)
		)
			return null;
		const place = placedAsItIs(layer, this.width, this.height, width, height);
		const context = place && canvas.getContext('2d');
		if (!context) return null;
		const left = Math.max(patch.x, (place.x + change.area.x) & ~1);
		const top = Math.max(patch.y, (place.y + change.area.y) & ~1);
		const right = Math.min(
			patch.x + patch.width,
			(place.x + change.area.x + change.area.width + 1) & ~1
		);
		const bottom = Math.min(
			patch.y + patch.height,
			(place.y + change.area.y + change.area.height + 1) & ~1
		);
		if (right <= left || bottom <= top) return { area, patch };
		const part = { x: left, y: top, width: right - left, height: bottom - top };
		const { data } = context.getImageData(left - place.x, top - place.y, part.width, part.height);
		return { area, patch: repaintPicturePatch(patch, data, part, this.memory) };
	}

	private wholeCover(
		layer: PictureLayer,
		area: PixelRect,
		last: CoverPicture | undefined
	): CoverPicture {
		const pixels = this.coverPixels(layer, area);
		const patch =
			last?.pixels && sameRect(last.area, area)
				? updatePicturePatch(last.patch, last.pixels, pixels, area, this.memory)
				: createPicturePatch(pixels, area, this.memory);
		return { area, pixels, patch };
	}

	/** Draws only the layer's own part of the picture, in memory. */
	private coverPixels({ source, item, alpha }: PictureLayer, area: PixelRect): Uint8ClampedArray {
		const { x, y, width, height } = area;
		let context = this.coverContext;
		if (!context) {
			context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
			this.coverContext = context;
		}
		const { canvas } = context;
		if (canvas.width < width) canvas.width = width;
		if (canvas.height < height) canvas.height = height;
		context.reset();
		context.imageSmoothingQuality = 'high';
		context.translate(-x, -y);
		const layer = source!;
		drawTransformedLayer(
			context,
			layer.source,
			layer.width,
			layer.height,
			item,
			this.width,
			this.height,
			alpha
		);
		return context.getImageData(0, 0, width, height).data;
	}

	dispose(): void {
		this.reader?.dispose();
		this.coverContext = null;
		this.patches.clear();
	}
}
