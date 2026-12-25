/**
 * Draws pictures in memory, in the colours the encoder reads. A software decoder gives planes in
 * memory and a software encoder takes them, so a frame drawn here never travels to the GPU and
 * back, and several workers can draw at once.
 */
import { startProfileSpan } from '#lib/performance/profiling.ts';
import { KernelMemory } from './planar-kernel/kernel-memory';
import { planarKernel, type PlanarKernel } from './planar-kernel/kernel';
import {
	axisFilter,
	blurFilter,
	type AxisMapping,
	type Blur
} from './planar-kernel/resample-filters';
import { colourChange, frameColours, PICTURE_COLOURS, type FrameColours } from './planar-colours';
import type { Look, PlanarEffects } from './planar-effects';
import { applyLook, bakeDirectLut, bakeLook } from './planar-look';
import { applyHideAreasToPlanes } from '../motion/hide-render';
import type { ResolvedHideArea, StabilizationPose } from '../motion/types';
import type { GpuRenderEffect } from '../effects/gpu/compositor';
import {
	canReadFrame,
	neededPart,
	planesOf,
	readFramePart,
	takePlanes,
	uprightSize,
	type FramePart,
	type Planes
} from './planar-frame-reader';
import { planarByteLength, type PicturePatch, type PixelRect } from './planar-picture';

/** Where a source goes, in canvas pixels with fractions. */
export interface PlanarPlacement extends PlanarEffects {
	/** The whole source. Negative sizes mirror it. */
	media: PixelRect;
	/** Only what is inside shows. */
	clip: PixelRect;
	/** A box with round corners that also limits it. */
	box: PixelRect;
	radius: number;
	/** 0 to 1. */
	alpha: number;
	/** Active rotated stabilization pose evaluated inside the clip viewport. */
	stabilization?: StabilizationPose;
	/** Active hidden areas applied in source coordinates before resampling. */
	hideAreas?: readonly ResolvedHideArea[];
}

/** Runs effects over opaque pixels. Null when the GPU cannot. */
export type RunEffects = (
	effects: readonly GpuRenderEffect[],
	pixels: ImageData
) => Uint8ClampedArray | null;

/** A new object, frame or description whenever the pixels change. */
type SourceKey =
	| VideoFrame
	| Planes
	| { image: ImageBitmap; width: number; height: number }
	| string;

interface Source {
	/** What it was made from, to know whether it still shows the same. */
	key?: SourceKey;
	planes: Planes;
	/** Which part of the frame the planes are. */
	part: FramePart | null;
	/** Pixels of the frame or image in each of its samples, across and down. */
	cell: number;
	colours: FrameColours;
	/** The effects that are already in them. */
	first: Look | null;
	used: boolean;
}

interface Mask {
	key: string;
	luma: number;
	chroma: number;
	used: boolean;
}

interface HeldPatch {
	address: number;
	/** Its plain values, without opacities. */
	opaque: boolean;
	used: boolean;
}

interface Table {
	address: number;
	used: number;
}

interface PlacedFilter {
	taps: number;
	starts: number;
	weights: number;
	used: number;
}

type FilterKind = { soft: boolean } | { blur: Blur; cell: number };

/** Whole region of the picture, on even borders. */
interface Region {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** What a placement shows inside the picture. */
interface Shown {
	edges: Region;
	/** The edges on whole samples of all planes. */
	region: Region;
	/** The edges and round corners cut through samples. */
	cut: boolean;
	/** Of 256. */
	alpha: number;
}

const COLUMN_UNIT = 1 << 14;
const ROW_UNIT = (1 << 15) - 1;
const MAX_FILTERS = 48;
/** Of 8 MB each. */
const MAX_TABLES = 4;
/** The filters cover steps up to 4 (including anisotropic shrinks without halving); a little more only softens. */
const MAX_STEP = 4.1;
const EDGE_TOLERANCE = 1e-3;
/** How far from its place a sample may be copied, in samples. */
const COPY_TOLERANCE = 1 / 64;
/** Of a blur, in samples. */
const MIN_DEVIATION = 0.8;

const near = (value: number, whole: number): boolean => Math.abs(value - whole) < EDGE_TOLERANCE;

const samePart = (left: FramePart | null, right: FramePart): boolean =>
	left?.halvings === right.halvings &&
	left.area.x === right.area.x &&
	left.area.y === right.area.y &&
	left.area.width === right.area.width &&
	left.area.height === right.area.height;

/** Whether the filters can bring a source of this size to where it goes. */
function canResample(
	width: number,
	height: number,
	cell: number,
	{ width: mediaWidth, height: mediaHeight }: PixelRect,
	blur: Blur | null
): boolean {
	const step = Math.max(width / Math.abs(mediaWidth), height / Math.abs(mediaHeight));
	if (!blur) return step <= MAX_STEP;
	// It has to be smooth between the samples of both the source and the picture.
	return blur.deviation / cell >= Math.max(1, step) * MIN_DEVIATION && blur.reach / cell <= 7.5;
}

/** BT.709 limited range of an opaque `#rrggbb`, or null for any other notation. */
function planarColour(colour: string): [number, number, number] | null {
	const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(colour);
	if (!match) return null;
	const channel = (index: number): number => parseInt(match[index]!, 16);
	const [r, g, b] = [channel(1), channel(2), channel(3)] as const;
	return [
		Math.round((11966 * r + 40254 * g + 4064 * b) / 65536 + 16),
		Math.round((-6596 * r - 22188 * g + 28784 * b) / 65536 + 128),
		Math.round((28784 * r - 26145 * g - 2639 * b) / 65536 + 128)
	];
}

export class PlanarCompositor {
	private readonly memory = new KernelMemory();
	private readonly kernel: PlanarKernel;
	/** The picture being made. */
	private target: Planes;
	private layer: Planes | null = null;
	private spare: Planes | null = null;
	private result: Planes | null = null;
	private readonly sources = new Map<string, Source>();
	private readonly masks = new Map<string, Mask>();
	private readonly filters = new Map<string, PlacedFilter>();
	private readonly patches = new Map<PicturePatch, HeldPatch>();
	private readonly changes = new Map<Int16Array, number>();
	private readonly tables = new Map<string, Table>();
	private readonly whole: Region;
	private uses = 0;
	private rows = 0;

	constructor(
		private readonly width: number,
		private readonly height: number,
		private readonly runEffects: RunEffects
	) {
		this.kernel = planarKernel(this.memory.memory);
		this.target = takePlanes(this.memory, width, height);
		this.whole = { left: 0, top: 0, right: width, bottom: height };
		// Sixteen filtered rows of the picture, their addresses and what they hold.
		this.rows = this.memory.take((width + 32) * 2 * 16 + 256);
	}

	/** Start a picture. False when the colour is not a plain one. */
	begin(background: string | null): boolean {
		const colour = background === null ? [16, 128, 128] : planarColour(background);
		if (!colour) return false;
		for (const [index, [address, width, height]] of planesOf(this.target).entries())
			this.kernel.fillPlane(address, width, width, height, colour[index]!);
		return true;
	}

	/**
	 * Draw a decoded frame. `turns` are quarters clockwise. False when its format, colours, shape or
	 * effects need the canvas.
	 */
	async drawFrame(
		slot: string,
		frame: VideoFrame,
		turns: number,
		placement: PlanarPlacement
	): Promise<boolean> {
		if (!canReadFrame(frame)) return false;
		const shown = this.shown(placement);
		if (!shown) return true;
		const { width, height } = uprightSize(frame, turns);
		const { region } = shown;
		const { media, first, blur, look, stabilization, hideAreas } = placement;
		const hasHide = Boolean(hideAreas?.length);
		const hasRotatedStab = Boolean(stabilization && Math.abs(stabilization.rotationDeg) >= 1e-5);
		const visible = {
			x: region.left,
			y: region.top,
			width: region.right - region.left,
			height: region.bottom - region.top
		};
		// Rotated stabilization and source-coordinate hide areas halve large sources
		// like the upright path so 4K-to-1080p stays sharp and fast without aliasing.
		const part =
			hasHide || hasRotatedStab
				? this.fullFramePart(width, height, media, hasRotatedStab ? stabilization! : undefined)
				: neededPart(width, height, media, visible, blur);
		const { area, halvings } = part;
		/** Where the part alone goes. */
		const place = {
			x: media.x + (area.x / width) * media.width,
			y: media.y + (area.y / height) * media.height,
			width: (area.width / width) * media.width,
			height: (area.height / height) * media.height
		};
		const partWidth = area.width >> halvings;
		const partHeight = area.height >> halvings;
		if (!hasRotatedStab && !canResample(partWidth, partHeight, 2 ** halvings, place, blur))
			return false;
		if (hasRotatedStab && blur) return false;
		const colours = frameColours(frame.colorSpace)!;
		if (
			!blur &&
			!hasHide &&
			!hasRotatedStab &&
			!shown.cut &&
			shown.alpha === 256 &&
			visible.width === this.width &&
			visible.height === this.height &&
			partWidth === this.width &&
			partHeight === this.height &&
			near(place.x, 0) &&
			near(place.y, 0) &&
			near(place.width, this.width) &&
			near(place.height, this.height)
		) {
			await readFramePart(this.kernel, this.memory, frame, turns, part, this.target);
			return this.colour(this.target, this.whole, look, colours);
		}
		const known = this.sources.get(slot);
		if (
			!hasHide &&
			known?.key === frame &&
			samePart(known.part, part) &&
			known.first?.key === first?.key
		)
			known.used = true;
		else {
			const source = this.source(slot, partWidth, partHeight);
			await readFramePart(this.kernel, this.memory, frame, turns, part, source.planes);
			source.key = hasHide ? undefined : frame;
			source.part = part;
			source.cell = 2 ** halvings;
			source.colours = colours;
			if (hasHide && hideAreas) {
				const all = { left: 0, top: 0, right: partWidth, bottom: partHeight };
				const change = colourChange(source.colours);
				if (change) this.recolour(source.planes, all, change);
				source.colours = PICTURE_COLOURS;
				applyHideAreasToPlanes(this.memory.bytes, source.planes, hideAreas, {
					kernel: this.kernel,
					memory: this.memory
				});
			}
			if (!this.applyFirst(source, first)) return false;
		}
		return this.drawPlanes(this.sources.get(slot)!, place, shown, placement, slot);
	}

	/** Effects that come before a blur. */
	private applyFirst(source: Source, first: Look | null): boolean {
		source.first = first;
		if (!first) return true;
		const { width, height } = source.planes;
		const all = { left: 0, top: 0, right: width, bottom: height };
		if (!this.colour(source.planes, all, first, source.colours)) return false;
		source.colours = PICTURE_COLOURS;
		return true;
	}

	/** Bring planes to the colours of the picture, with the effects of `look`. */
	private colour(planes: Planes, region: Region, look: Look | null, from: FrameColours): boolean {
		if (look) {
			const table = this.table(look, from);
			if (table === null) return false;
			const finish = startProfileSpan('Video compose', 'Colour look');
			applyLook(this.kernel, table, planes, region);
			finish?.();
			return true;
		}
		const change = colourChange(from);
		if (change) this.recolour(planes, region, change);
		return true;
	}

	private table({ key, effects }: Look, from: FrameColours): number | null {
		const id = `${from.matrix} ${from.fullRange} ${key}`;
		let table = this.tables.get(id);
		if (!table) {
			if (this.tables.size >= MAX_TABLES) this.dropOldest(this.tables, ({ address }) => [address]);
			const address =
				bakeDirectLut(this.kernel, this.memory, from, effects) ??
				bakeLook(this.kernel, this.memory, from, (pixels) => this.runEffects(effects, pixels));
			if (address === null) return null;
			table = { address, used: 0 };
			this.tables.set(id, table);
		}
		table.used = ++this.uses;
		return table.address;
	}

	private dropOldest<Kept extends { used: number }>(
		all: Map<string, Kept>,
		addresses: (kept: Kept) => number[]
	): void {
		const [oldest, dropped] = [...all].reduce((least, entry) =>
			entry[1].used < least[1].used ? entry : least
		);
		for (const address of addresses(dropped)) this.memory.give(address);
		all.delete(oldest);
	}

	/** Colour effects on the picture so far. False when they need the canvas. */
	grade(look: Look): boolean {
		return this.colour(this.target, this.whole, look, PICTURE_COLOURS);
	}

	/**
	 * Opaque RGBA pixels of even size, each made of `cell` by `cell` of the image. `key` tells
	 * whether the slot already holds them.
	 */
	loadPixels(
		slot: string,
		key: SourceKey,
		width: number,
		height: number,
		cell: number,
		read: () => Uint8ClampedArray
	): void {
		const known = this.sources.get(slot);
		if (known && known.key === key) {
			known.used = true;
			return;
		}
		const { memory } = this;
		const source = this.source(slot, width, height);
		const pixels = memory.take(width * height * 4);
		memory.bytes.set(read(), pixels);
		const [luma, u, v] = planesOf(source.planes).map(([address]) => address);
		this.kernel.convertPixels(pixels, width * 4, luma!, u!, v!, width, height);
		memory.give(pixels);
		source.key = key;
		source.cell = cell;
		source.colours = PICTURE_COLOURS;
		source.first = null;
	}

	private source(slot: string, width: number, height: number): Source {
		const known = this.sources.get(slot);
		if (known) {
			known.key = undefined;
			known.used = true;
			if (known.planes.width === width && known.planes.height === height) return known;
			this.memory.give(known.planes.address);
			known.planes = takePlanes(this.memory, width, height);
			return known;
		}
		const source: Source = {
			key: undefined,
			planes: takePlanes(this.memory, width, height),
			part: null,
			cell: 1,
			colours: PICTURE_COLOURS,
			first: null,
			used: true
		};
		this.sources.set(slot, source);
		return source;
	}

	/** Draw loaded pixels. False when their shape or effects need the canvas. */
	drawPixels(slot: string, placement: PlanarPlacement): boolean {
		const source = this.sources.get(slot);
		// What is loaded stays for the next frame, so effects before a blur cannot go into it.
		if (!source || placement.first) return false;
		const { width, height } = source.planes;
		if (!canResample(width, height, source.cell, placement.media, placement.blur)) return false;
		const shown = this.shown(placement);
		return !shown || this.drawPlanes(source, placement.media, shown, placement, slot);
	}

	/** Null when it shows nothing. */
	private shown({ media, clip, box, radius, alpha }: PlanarPlacement): Shown | null {
		const left = Math.max(0, clip.x, box.x, Math.min(media.x, media.x + media.width));
		const top = Math.max(0, clip.y, box.y, Math.min(media.y, media.y + media.height));
		const right = Math.min(
			this.width,
			clip.x + clip.width,
			box.x + box.width,
			Math.max(media.x, media.x + media.width)
		);
		const bottom = Math.min(
			this.height,
			clip.y + clip.height,
			box.y + box.height,
			Math.max(media.y, media.y + media.height)
		);
		const opacity = Math.round(alpha * 256);
		if (opacity === 0 || right - left < EDGE_TOLERANCE || bottom - top < EDGE_TOLERANCE)
			return null;
		const region = {
			left: Math.floor((left + EDGE_TOLERANCE) / 2) * 2,
			top: Math.floor((top + EDGE_TOLERANCE) / 2) * 2,
			right: Math.ceil((right - EDGE_TOLERANCE) / 2) * 2,
			bottom: Math.ceil((bottom - EDGE_TOLERANCE) / 2) * 2
		};
		const cut = !(
			near(left, region.left) &&
			near(top, region.top) &&
			near(right, region.right) &&
			near(bottom, region.bottom) &&
			!this.cutsCorner(box, radius, region)
		);
		return { edges: { left, top, right, bottom }, region, cut, alpha: opacity };
	}

	private drawPlanes(
		source: Source,
		media: PixelRect,
		{ edges, region, cut, alpha }: Shown,
		{ box, radius, blur, look, stabilization }: PlanarPlacement,
		slot: string
	): boolean {
		const mask = cut ? this.mask(slot, edges, region, box, radius) : null;
		const direct = !mask && alpha === 256;
		const target = direct
			? this.target
			: (this.layer ??= takePlanes(this.memory, this.width, this.height));
		const finish = startProfileSpan('Video compose', 'Resample');
		if (stabilization && Math.abs(stabilization.rotationDeg) >= 1e-5) {
			this.resampleAffine(source, media, stabilization, target, region);
		} else {
			this.resample(source, media, target, region, blur);
		}
		finish?.();
		if (!this.colour(target, region, look, source.colours)) return false;
		if (!direct) this.blend(target, region, mask, alpha);
		return true;
	}

	/** Choose even halvings for full-frame rotated stabilization or hide-area sources. */
	private fullFramePart(
		width: number,
		height: number,
		media: PixelRect,
		stab?: StabilizationPose
	): FramePart {
		const effScale = stab ? Math.max(1, stab.scale) : 1;
		const step = Math.min(
			width / Math.max(1e-4, Math.abs(media.width) * effScale),
			height / Math.max(1e-4, Math.abs(media.height) * effScale)
		);
		// Bilinear affine sampling aliases above ~1.45x shrink; halving keeps step near 1.
		const limit = stab ? step / 0.72 : step + 1e-3;
		let halvings = 0;
		let unit = 4; // 2 << halvings, keeping 4:2:0 chroma dimensions even after halving
		while (
			2 ** (halvings + 1) <= limit &&
			width >= 16 * (unit >> 1) &&
			height >= 16 * (unit >> 1) &&
			width % unit === 0 &&
			height % unit === 0
		) {
			halvings++;
			unit *= 2;
		}
		return { area: { x: 0, y: 0, width, height }, halvings };
	}

	/** WASM SIMD bilinear inverse-affine sampler for rotated stabilization frames in memory. */
	private resampleAffine(
		{ planes }: Source,
		media: PixelRect,
		stab: StabilizationPose,
		target: Planes,
		region: Region
	): void {
		const to = planesOf(target);
		const cx = media.x + media.width * 0.5;
		const cy = media.y + media.height * 0.5;
		const signX = media.width >= 0 ? 1 : -1;
		const signY = media.height >= 0 ? 1 : -1;
		const mw = Math.max(1e-4, Math.abs(media.width));
		const mh = Math.max(1e-4, Math.abs(media.height));
		const invScale = 1 / Math.max(1e-4, stab.scale);
		const rad = (stab.rotationDeg * Math.PI) / 180;
		const cos = Math.cos(rad);
		const sin = Math.sin(rad);
		const shiftX = stab.tx * mw;
		const shiftY = stab.ty * mh;
		const FIXED = 65536;

		for (const [index, [srcAddr, srcW, srcH]] of planesOf(planes).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const [dstAddr, dstStride] = to[index]!;
			const left = region.left / shrink;
			const top = region.top / shrink;
			const outW = (region.right - region.left) / shrink;
			const outH = (region.bottom - region.top) / shrink;
			if (outW <= 0 || outH <= 0) continue;

			const qx0 = (left + 0.5) * shrink;
			const qy0 = (top + 0.5) * shrink;
			const rx0 = (qx0 - cx) * signX * invScale - shiftX;
			const ry0 = (qy0 - cy) * signY * invScale - shiftY;
			const lx0 = cos * rx0 + sin * ry0;
			const ly0 = -sin * rx0 + cos * ry0;
			const u0 = (lx0 / mw + 0.5) * srcW - 0.5;
			const v0 = (ly0 / mh + 0.5) * srcH - 0.5;

			const stepX = shrink * signX * invScale;
			const stepY = shrink * signY * invScale;
			const duDx = ((cos * stepX) / mw) * srcW;
			const dvDx = ((-sin * stepX) / mh) * srcH;
			const duDy = ((sin * stepY) / mw) * srcW;
			const dvDy = ((cos * stepY) / mh) * srcH;

			this.kernel.resampleAffine(
				srcAddr,
				srcW,
				srcW,
				srcH,
				dstAddr + top * dstStride + left,
				dstStride,
				outW,
				outH,
				Math.round(u0 * FIXED),
				Math.round(v0 * FIXED),
				Math.round(duDx * FIXED),
				Math.round(dvDx * FIXED),
				Math.round(duDy * FIXED),
				Math.round(dvDy * FIXED)
			);
		}
	}

	private cutsCorner(box: PixelRect, radius: number, region: Region): boolean {
		if (radius <= 0) return false;
		// The corner's arc reaches in by this much on its diagonal.
		return (
			region.left < box.x + radius ||
			region.top < box.y + radius ||
			region.right > box.x + box.width - radius ||
			region.bottom > box.y + box.height - radius
		);
	}

	private resample(
		{ planes, cell }: Source,
		media: PixelRect,
		target: Planes,
		region: Region,
		blur: Blur | null
	): void {
		const to = planesOf(target);
		for (const [index, [address, width, height]] of planesOf(planes).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const left = region.left / shrink;
			const top = region.top / shrink;
			const stepX = (width * shrink) / media.width;
			const stepY = (height * shrink) / media.height;
			const columns: AxisMapping = {
				size: width,
				origin: (left - media.x / shrink) * stepX,
				step: stepX,
				count: (region.right - region.left) / shrink
			};
			const rows: AxisMapping = {
				size: height,
				origin: (top - media.y / shrink) * stepY,
				step: stepY,
				count: (region.bottom - region.top) / shrink
			};
			const [plane, stride] = to[index]!;
			const place = plane + top * stride + left;
			const firstColumn = Math.round(columns.origin);
			const firstRow = Math.round(rows.origin);
			if (
				!blur &&
				near(stepX, 1) &&
				near(stepY, 1) &&
				near(columns.origin, firstColumn) &&
				near(rows.origin, firstRow) &&
				// A step that is only close to 1 can be some pixels off at the far end.
				Math.abs(stepX - 1) * columns.count < COPY_TOLERANCE &&
				Math.abs(stepY - 1) * rows.count < COPY_TOLERANCE &&
				firstColumn >= 0 &&
				firstRow >= 0 &&
				firstColumn + columns.count <= width &&
				firstRow + rows.count <= height
			) {
				const from = address + firstRow * width + firstColumn;
				this.kernel.copyPlane(from, width, place, stride, columns.count, rows.count);
				continue;
			}
			const kind = blur ? { blur, cell: cell * shrink } : { soft: index > 0 };
			const across = this.filter(columns, COLUMN_UNIT, kind);
			const down = this.filter(rows, ROW_UNIT, kind);
			this.kernel.resample(
				address,
				width,
				height,
				place,
				stride,
				columns.count,
				rows.count,
				across.starts,
				across.weights,
				across.taps,
				down.starts,
				down.weights,
				down.taps,
				this.rows
			);
		}
	}

	private recolour(planes: Planes, region: Region, change: Int16Array<ArrayBuffer>): void {
		let shares = this.changes.get(change);
		if (shares === undefined) {
			shares = this.memory.take(change.byteLength);
			this.memory.bytes.set(new Uint8Array(change.buffer), shares);
			this.changes.set(change, shares);
		}
		const [luma, u, v] = planesOf(planes);
		const chroma = (region.top / 2) * u[1] + region.left / 2;
		this.kernel.recolourPlanes(
			luma[0] + region.top * luma[1] + region.left,
			luma[1],
			u[0] + chroma,
			v[0] + chroma,
			u[1],
			region.right - region.left,
			region.bottom - region.top,
			shares
		);
	}

	private filter(mapping: AxisMapping, unit: number, kind: FilterKind): PlacedFilter {
		const { size, origin, step, count } = mapping;
		const key = JSON.stringify([size, origin, step, count, unit, kind]);
		let placed = this.filters.get(key);
		if (!placed) {
			if (this.filters.size >= MAX_FILTERS)
				this.dropOldest(this.filters, ({ starts, weights }) => [starts, weights]);
			const { taps, starts, weights } =
				'blur' in kind
					? blurFilter(mapping, unit, kind.blur, kind.cell)
					: axisFilter(mapping, unit, kind.soft);
			placed = {
				taps,
				starts: this.memory.take(starts.byteLength),
				weights: this.memory.take(weights.byteLength),
				used: 0
			};
			const { bytes } = this.memory;
			bytes.set(new Uint8Array(starts.buffer), placed.starts);
			bytes.set(new Uint8Array(weights.buffer), placed.weights);
			this.filters.set(key, placed);
		}
		placed.used = ++this.uses;
		return placed;
	}

	private blend(from: Planes, region: Region, mask: Mask | null, alpha: number): void {
		const to = planesOf(this.target);
		for (const [index, [address, stride]] of planesOf(from).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const at = (region.top / shrink) * stride + region.left / shrink;
			const width = (region.right - region.left) / shrink;
			this.kernel.blendPlane(
				address + at,
				stride,
				to[index]![0] + at,
				stride,
				mask ? (index === 0 ? mask.luma : mask.chroma) : 0,
				width,
				width,
				(region.bottom - region.top) / shrink,
				alpha
			);
		}
	}

	/** How much of each pixel of the region is inside the edges and round corners. */
	private mask(slot: string, edges: Region, region: Region, box: PixelRect, radius: number): Mask {
		const { left, top, right, bottom } = edges;
		const width = region.right - region.left;
		const height = region.bottom - region.top;
		const key = [left, top, right, bottom, box.x, box.y, box.width, box.height, radius].join(' ');
		let mask = this.masks.get(slot);
		if (mask?.key === key) {
			mask.used = true;
			return mask;
		}
		if (mask) {
			this.memory.give(mask.luma);
			this.memory.give(mask.chroma);
		}
		mask = {
			key,
			luma: this.memory.take(width * height),
			chroma: this.memory.take((width * height) / 4),
			used: true
		};
		this.masks.set(slot, mask);
		const { bytes } = this.memory;
		const luma = bytes.subarray(mask.luma, mask.luma + width * height);
		const across = new Float64Array(width);
		for (let x = 0; x < width; x++) {
			const at = region.left + x;
			across[x] = Math.max(0, Math.min(1, Math.min(at + 1, right) - Math.max(at, left)));
		}
		const plain = Uint8Array.from(across, (value) => Math.round(value * 255));
		for (let y = 0; y < height; y++) {
			const at = region.top + y;
			const down = Math.max(0, Math.min(1, Math.min(at + 1, bottom) - Math.max(at, top)));
			const row = luma.subarray(y * width, (y + 1) * width);
			if (down === 1) row.set(plain);
			else for (let x = 0; x < width; x++) row[x] = Math.round(across[x]! * down * 255);
			const fromEdge = Math.min(at + 0.5 - box.y, box.y + box.height - at - 0.5);
			if (radius <= 0 || fromEdge >= radius) continue;
			const dy = radius - fromEdge;
			for (let x = 0; x < width; x++) {
				const inside = Math.min(
					region.left + x + 0.5 - box.x,
					box.x + box.width - region.left - x - 0.5
				);
				if (inside >= radius) {
					// On to the corner at the other end.
					x = Math.max(x, Math.ceil(box.x + box.width - radius - 0.5 - region.left) - 1);
					continue;
				}
				const cover = radius + 0.5 - Math.hypot(radius - inside, dy);
				if (cover < 1) row[x] = Math.round(row[x]! * Math.max(0, cover));
			}
		}
		const chroma = bytes.subarray(mask.chroma, mask.chroma + (width * height) / 4);
		let target = 0;
		for (let y = 0; y < height; y += 2)
			for (let x = y * width; x < (y + 1) * width; x += 2)
				chroma[target++] =
					(luma[x]! + luma[x + 1]! + luma[x + width]! + luma[x + width + 1]! + 2) >> 2;
		return mask;
	}

	/** Lay a cover on top. */
	cover(patch: PicturePatch): void {
		const { x, y, width, height } = patch;
		const held = this.patches.get(patch) ?? this.hold(patch);
		held.used = true;
		const { address, opaque } = held;
		const { kernel } = this;
		if (opaque) {
			for (const [index, [from, across, down]] of planesOf({ address, width, height }).entries()) {
				const shrink = index === 0 ? 1 : 2;
				const [to, stride] = planesOf(this.target)[index]!;
				const place = to + (y / shrink) * stride + x / shrink;
				kernel.copyPlane(from, across, place, stride, across, down);
			}
			return;
		}
		const size = width * height;
		const [luma, u, v] = planesOf(this.target);
		kernel.coverPlane(
			address,
			address + size * 3,
			luma[0] + y * luma[1] + x,
			luma[1],
			width,
			height
		);
		const at = (y / 2) * u[1] + x / 2;
		const alphas = address + size * 4;
		kernel.coverPlane(address + size * 2, alphas, u[0] + at, u[1], width / 2, height / 2);
		kernel.coverPlane(address + size * 2.5, alphas, v[0] + at, v[1], width / 2, height / 2);
	}

	private hold(patch: PicturePatch): HeldPatch {
		const { luma, lumaAlpha, u, v, chromaAlpha } = patch;
		const opaque = [lumaAlpha, chromaAlpha].every((alphas) => alphas.every((a) => a === 255));
		const values = [luma, u, v];
		const parts = opaque
			? values.map((plane) => Uint8Array.from(plane, (value) => (value + 128) >> 8))
			: [...values, lumaAlpha, chromaAlpha];
		const address = this.memory.take(parts.reduce((sum, part) => sum + part.byteLength, 0));
		let at = address;
		for (const { buffer, byteOffset, byteLength } of parts) {
			this.memory.bytes.set(new Uint8Array(buffer, byteOffset, byteLength), at);
			at += byteLength;
		}
		const held = { address, opaque, used: true };
		this.patches.set(patch, held);
		return held;
	}

	/** Go on with two copies of the picture so far. */
	split(): void {
		const other = this.spare ?? takePlanes(this.memory, this.width, this.height);
		const { address } = this.target;
		const size = planarByteLength(this.width, this.height);
		this.memory.bytes.copyWithin(other.address, address, address + size);
		this.spare = other;
	}

	/** Draw on the other copy from now on. */
	swap(): void {
		const other = this.spare!;
		this.spare = this.target;
		this.target = other;
	}

	/**
	 * Lay the other copy over this one with an opacity of 0 to 1. Both are first scaled around the
	 * middle, and black goes where that leaves nothing.
	 */
	dissolve(scale: number, otherScale: number, otherAlpha: number): void {
		const scaled = (planes: Planes, into: Planes, by: number): void => {
			const { width, height } = this;
			const media = {
				x: (width * (1 - by)) / 2,
				y: (height * (1 - by)) / 2,
				width: width * by,
				height: height * by
			};
			this.target = into;
			if (by < 1) this.begin(null);
			const cut = { clip: media, box: media, radius: 0, alpha: 1 };
			const placement = { media, ...cut, first: null, blur: null, look: null };
			const plain = { part: null, cell: 1, colours: PICTURE_COLOURS, first: null, used: true };
			const source = { key: planes, planes, ...plain };
			this.drawPlanes(source, media, this.shown(placement)!, placement, `dissolve ${by < 1}`);
		};
		const first = this.target;
		const result = (this.result ??= takePlanes(this.memory, this.width, this.height));
		scaled(first, result, scale);
		scaled(this.spare!, first, otherScale);
		this.target = result;
		this.result = first;
		this.blend(first, this.whole, null, Math.round(otherAlpha * 256));
	}

	/** The finished picture. Valid until the next call. */
	finish(): Uint8Array<ArrayBuffer> {
		for (const [slot, source] of this.sources) {
			if (source.used) source.used = false;
			else {
				this.memory.give(source.planes.address);
				this.sources.delete(slot);
			}
		}
		for (const [slot, mask] of this.masks) {
			if (mask.used) mask.used = false;
			else {
				this.memory.give(mask.luma);
				this.memory.give(mask.chroma);
				this.masks.delete(slot);
			}
		}
		for (const [patch, held] of this.patches) {
			if (held.used) held.used = false;
			else {
				this.memory.give(held.address);
				this.patches.delete(patch);
			}
		}
		const { address } = this.target;
		return this.memory.bytes.subarray(address, address + planarByteLength(this.width, this.height));
	}
}
