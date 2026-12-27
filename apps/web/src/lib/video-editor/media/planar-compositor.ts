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
	tentFilter,
	type AxisMapping,
	type Blur
} from './planar-kernel/resample-filters';
import { colourChange, frameColours, PICTURE_COLOURS, type FrameColours } from './planar-colours';
import type { Look, PlanarEffects } from './planar-effects';
import { applyLook, bakeCpuLook, bakeDirectLut, bakeLook } from './planar-look';
import { applyHideAreasToPlanes } from '../motion/hide-render';
import type { ResolvedHideArea, StabilizationPose } from '../motion/types';
import type { GpuRenderEffect } from '../effects/gpu/compositor';
import {
	canReadFrame,
	isAlphaFrameFormat,
	neededAlphaPart,
	neededPart,
	planesOf,
	readAlphaFramePart,
	readFramePart,
	takeAlphaPlanes,
	takePlanes,
	uprightSize,
	type AlphaPlanes,
	type FramePart,
	type Planes
} from './planar-frame-reader';
import { planarByteLength, type PicturePatch, type PixelRect } from './planar-picture';
import {
	opaqueInnerBand,
	subtractVerticalBand,
	type PlanarRegion,
	type VerticalBand
} from './planar-fast-paths';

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
	/** Non-null when `planes` is an `AlphaPlanes` allocation with trailing alpha and chromaAlpha. */
	alphaPlanes: AlphaPlanes | null;
	/** Tight even-aligned non-zero alpha bounding box in `planes` coords; null if empty or opaque. */
	alphaBounds: Region | null;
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

type FilterKind = { soft: boolean } | { tent: true } | { blur: Blur; cell: number };

/** Whole region of the picture, on even borders. */
export interface Region {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

function intersectRegion(a: Region, b: Region): Region | null {
	const left = Math.max(a.left, b.left);
	const top = Math.max(a.top, b.top);
	const right = Math.min(a.right, b.right);
	const bottom = Math.min(a.bottom, b.bottom);
	return right > left && bottom > top ? { left, top, right, bottom } : null;
}

/** Result of comparing a new video frame against the last drawn source planes. */
export interface VideoDiffResult {
	dirtyCount: number;
	fullRedraw: boolean;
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
	private layerAlpha = 0;
	private premulScratch = 0;
	private spare: Planes | null = null;
	private result: Planes | null = null;
	private diffBuf: Planes | null = null;
	private diffMaskAddr = 0;
	private diffMaskBytes = 0;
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

	/** Start a picture (or clear one even-aligned region of it). False when the colour is not plain. */
	begin(background: string | null, clip: Region = this.whole): boolean {
		const colour = background === null ? [16, 128, 128] : planarColour(background);
		if (!colour) return false;
		const region = clip === this.whole ? this.whole : intersectRegion(this.whole, clip);
		if (!region) return true;
		for (const [index, [address, stride]] of planesOf(this.target).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const left = region.left / shrink;
			const top = region.top / shrink;
			const w = (region.right - region.left) / shrink;
			const h = (region.bottom - region.top) / shrink;
			this.kernel.fillPlane(address + top * stride + left, stride, w, h, colour[index]!);
		}
		return true;
	}

	/** Even-aligned visible output region of a placement, or null when nothing shows. */
	shownRegion(placement: PlanarPlacement): Region | null {
		return this.shown(placement)?.region ?? null;
	}

	/** Keep cached source, mask, and patch entries alive across frames that did not touch them. */
	keep(slot: string | null, patch?: PicturePatch | null): void {
		if (slot !== null) {
			const src = this.sources.get(slot);
			if (src) src.used = true;
			const m = this.masks.get(slot);
			if (m) m.used = true;
		}
		if (patch) {
			const held = this.patches.get(patch);
			if (held) held.used = true;
		}
	}

	/** View of the current target I420 planes without evicting caches (for 0-change frames). */
	targetBytes(): Uint8Array<ArrayBuffer> {
		const { address } = this.target;
		return this.memory.bytes.subarray(address, address + planarByteLength(this.width, this.height));
	}

	/**
	 * Sample an 8x8 grid of 16-byte luma strips (1,024 bytes) from the current target picture for
	 * fast full-motion probe bailout without allocating diff buffers or copying full frames.
	 */
	sampleLumaGrid(): Uint8Array | null {
		const { width, height } = this;
		if (width < 16 || height < 8) return null;
		const { bytes } = this.memory;
		const base = this.target.address;
		const out = new Uint8Array(64 * 16);
		let dst = 0;
		for (let r = 0; r < 8; r++) {
			const y = Math.min(height - 1, Math.floor(((r + 0.5) * height) / 8));
			const row = base + y * width;
			for (let c = 0; c < 8; c++) {
				const x = Math.min(width - 16, Math.floor(((c + 0.5) * width) / 8) & ~15);
				out.set(bytes.subarray(row + x, row + x + 16), dst);
				dst += 16;
			}
		}
		return out;
	}

	/**
	 * Load a video frame into its persistent source buffer so subsequent frames can diff against it
	 * without bypassing `this.sources` via the 1:1 full-frame fast path.
	 */
	async primeDiffSource(
		slot: string,
		frame: VideoFrame,
		turns: number,
		placement: PlanarPlacement
	): Promise<boolean> {
		if (!canReadFrame(frame) || isAlphaFrameFormat(frame.format)) return false;
		const shown = this.shown(placement);
		if (!shown) return true;
		const { width, height } = uprightSize(frame, turns);
		const { region } = shown;
		const { media, first, blur } = placement;
		const visible = {
			x: region.left,
			y: region.top,
			width: region.right - region.left,
			height: region.bottom - region.top
		};
		const part = neededPart(width, height, media, visible, blur);
		const { area, halvings } = part;
		const place = {
			x: media.x + (area.x / width) * media.width,
			y: media.y + (area.y / height) * media.height,
			width: (area.width / width) * media.width,
			height: (area.height / height) * media.height
		};
		const partWidth = area.width >> halvings;
		const partHeight = area.height >> halvings;
		if (!canResample(partWidth, partHeight, 2 ** halvings, place, blur)) return false;
		const colours = frameColours(frame.colorSpace)!;
		const source = this.source(slot, partWidth, partHeight);
		await readFramePart(this.kernel, this.memory, frame, turns, part, source.planes);
		source.key = frame;
		source.part = part;
		source.cell = 2 ** halvings;
		source.colours = colours;
		return this.applyFirst(source, first);
	}

	/**
	 * Compare a decoded frame against the last drawn source planes for `slot` using SIMD 16x16 tiles.
	 * Updates the stored source planes only on dirty tiles (eliminating cumulative drift) and marks
	 * the affected output macroblocks in `outDirtyMbs`. Returns null when the frame needs the canvas.
	 */
	async diffVideoFrame(
		slot: string,
		frame: VideoFrame,
		turns: number,
		placement: PlanarPlacement,
		threshold: number,
		outDirtyMbs: Uint8Array
	): Promise<VideoDiffResult | null> {
		if (!canReadFrame(frame) || isAlphaFrameFormat(frame.format)) return null;
		const shown = this.shown(placement);
		if (!shown) return { dirtyCount: 0, fullRedraw: false };
		const { width, height } = uprightSize(frame, turns);
		const { region } = shown;
		const { media, first, blur } = placement;
		const visible = {
			x: region.left,
			y: region.top,
			width: region.right - region.left,
			height: region.bottom - region.top
		};
		const part = neededPart(width, height, media, visible, blur);
		const { area, halvings } = part;
		const place = {
			x: media.x + (area.x / width) * media.width,
			y: media.y + (area.y / height) * media.height,
			width: (area.width / width) * media.width,
			height: (area.height / height) * media.height
		};
		const partWidth = area.width >> halvings;
		const partHeight = area.height >> halvings;
		if (!canResample(partWidth, partHeight, 2 ** halvings, place, blur)) return null;
		const colours = frameColours(frame.colorSpace)!;
		const outMbW = Math.ceil(this.width / 16);
		const outMbH = Math.ceil(this.height / 16);
		const known = this.sources.get(slot);
		if (
			first !== null ||
			!known ||
			!samePart(known.part, part) ||
			known.planes.width !== partWidth ||
			known.planes.height !== partHeight ||
			known.first !== null ||
			known.colours.matrix !== colours.matrix ||
			known.colours.fullRange !== colours.fullRange
		) {
			if (!(await this.primeDiffSource(slot, frame, turns, placement))) return null;
			return { dirtyCount: outMbW * outMbH, fullRedraw: true };
		}

		// Read new frame into reusable scratch planes of the same dimensions as `known.planes`.
		if (!this.diffBuf || this.diffBuf.width !== partWidth || this.diffBuf.height !== partHeight) {
			if (this.diffBuf) this.memory.give(this.diffBuf.address);
			this.diffBuf = takePlanes(this.memory, partWidth, partHeight);
		}
		const srcMbW = Math.ceil(partWidth / 16);
		const srcMbH = Math.ceil(partHeight / 16);
		const srcMbCount = srcMbW * srcMbH;
		if (this.diffMaskBytes < srcMbCount) {
			if (this.diffMaskAddr !== 0) this.memory.give(this.diffMaskAddr);
			this.diffMaskAddr = this.memory.take(srcMbCount);
			this.diffMaskBytes = srcMbCount;
		}
		await readFramePart(this.kernel, this.memory, frame, turns, part, this.diffBuf);

		const [curY, curU, curV] = planesOf(this.diffBuf);
		const [refY, refU, refV] = planesOf(known.planes);
		const srcDirtyCount = this.kernel.diffPlanes(
			curY[0],
			curU[0],
			curV[0],
			refY[0],
			refU[0],
			refV[0],
			partWidth,
			partHeight,
			threshold,
			this.diffMaskAddr
		);
		known.key = frame;
		known.used = true;

		if (srcDirtyCount === 0) return { dirtyCount: 0, fullRedraw: false };

		if (srcDirtyCount > srcMbCount * 0.55) {
			// Large change (e.g. page scroll): sync full reference and signal full redraw.
			const byteLen = planarByteLength(partWidth, partHeight);
			this.memory.bytes.copyWithin(
				known.planes.address,
				this.diffBuf.address,
				this.diffBuf.address + byteLen
			);
			const x0 = Math.max(0, Math.floor(region.left / 16));
			const y0 = Math.max(0, Math.floor(region.top / 16));
			const x1 = Math.min(outMbW, Math.ceil(region.right / 16));
			const y1 = Math.min(outMbH, Math.ceil(region.bottom / 16));
			for (let my = y0; my < y1; my++) {
				const row = my * outMbW;
				for (let mx = x0; mx < x1; mx++) outDirtyMbs[row + mx] = 1;
			}
			return { dirtyCount: (x1 - x0) * (y1 - y0), fullRedraw: true };
		}

		// Map dirty source tiles to output macroblocks, padded by resampling filter reach.
		const stepX = partWidth / place.width;
		const stepY = partHeight / place.height;
		const countX = region.right - region.left;
		const countY = region.bottom - region.top;
		const originX = (region.left - place.x) * stepX;
		const originY = (region.top - place.y) * stepY;
		const firstCol = Math.round(originX);
		const firstRow = Math.round(originY);
		const exactCopy =
			!blur &&
			near(stepX, 1) &&
			near(stepY, 1) &&
			near(originX, firstCol) &&
			near(originY, firstRow) &&
			Math.abs(stepX - 1) * countX < COPY_TOLERANCE &&
			Math.abs(stepY - 1) * countY < COPY_TOLERANCE &&
			firstCol >= 0 &&
			firstRow >= 0 &&
			firstCol + countX <= partWidth &&
			firstRow + countY <= partHeight;
		const cell = 2 ** halvings;
		const reachFor = (absStep: number): number =>
			exactCopy ? 0 : blur ? Math.ceil(blur.reach / cell) * 2 + 2 : absStep > 2.05 ? 9 : 5;
		const reachX = reachFor(Math.abs(stepX));
		const reachY = reachFor(Math.abs(stepY));
		const invStepX = 1 / stepX;
		const invStepY = 1 / stepY;

		const mask = this.memory.bytes.subarray(this.diffMaskAddr, this.diffMaskAddr + srcMbCount);
		let added = 0;
		for (let sy = 0; sy < srcMbH; sy++) {
			const sRow = sy * srcMbW;
			const py0 = sy * 16 - reachY;
			const py1 = Math.min(partHeight, (sy + 1) * 16) + reachY;
			const rawOy0 = place.y + py0 * invStepY;
			const rawOy1 = place.y + py1 * invStepY;
			const oy0 = Math.max(region.top, Math.min(rawOy0, rawOy1));
			const oy1 = Math.min(region.bottom, Math.max(rawOy0, rawOy1));
			if (oy1 <= oy0) continue;
			const my0 = Math.max(0, Math.floor(oy0 / 16));
			const my1 = Math.min(outMbH, Math.ceil(oy1 / 16));

			for (let sx = 0; sx < srcMbW; sx++) {
				if (mask[sRow + sx] === 0) continue;
				const firstSx = sx;
				while (sx + 1 < srcMbW && mask[sRow + sx + 1] !== 0) sx++;
				const px0 = firstSx * 16 - reachX;
				const px1 = Math.min(partWidth, (sx + 1) * 16) + reachX;
				const rawOx0 = place.x + px0 * invStepX;
				const rawOx1 = place.x + px1 * invStepX;
				const ox0 = Math.max(region.left, Math.min(rawOx0, rawOx1));
				const ox1 = Math.min(region.right, Math.max(rawOx0, rawOx1));
				if (ox1 <= ox0) continue;
				const mx0 = Math.max(0, Math.floor(ox0 / 16));
				const mx1 = Math.min(outMbW, Math.ceil(ox1 / 16));
				for (let my = my0; my < my1; my++) {
					const oRow = my * outMbW;
					for (let mx = mx0; mx < mx1; mx++) {
						if (outDirtyMbs[oRow + mx] === 0) {
							outDirtyMbs[oRow + mx] = 1;
							added++;
						}
					}
				}
			}
		}
		return { dirtyCount: added, fullRedraw: false };
	}

	/**
	 * Draw a decoded frame, optionally clipped to `clip`. `turns` are quarters clockwise. False when
	 * its format, colours, shape or effects need the canvas.
	 */
	async drawFrame(
		slot: string,
		frame: VideoFrame,
		turns: number,
		placement: PlanarPlacement,
		occludedBand: VerticalBand | null = null,
		clip: Region = this.whole
	): Promise<boolean> {
		if (!canReadFrame(frame)) return false;
		if (isAlphaFrameFormat(frame.format)) {
			return this.drawAlphaFrame(slot, frame, turns, placement, clip);
		}
		const shown = this.shown(placement);
		if (!shown) return true;
		const sub = clip === this.whole ? shown.region : intersectRegion(shown.region, clip);
		if (!sub) return true;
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
		const known = this.sources.get(slot);
		const cached =
			!hasHide &&
			known?.key === frame &&
			samePart(known.part, part) &&
			known.first?.key === first?.key;
		if (
			clip === this.whole &&
			!cached &&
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
		if (cached) known.used = true;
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
		return this.drawPlanes(
			this.sources.get(slot)!,
			place,
			shown,
			placement,
			slot,
			occludedBand,
			sub
		);
	}

	/** Draw an opaque solid `#rrggbb` rectangle directly with `fillPlane` (no canvas or patch). */
	drawSolid(
		slot: string,
		colour: string,
		placement: PlanarPlacement,
		clip: Region = this.whole
	): boolean {
		const yuv = planarColour(colour);
		if (!yuv || placement.first || placement.blur || placement.look) return false;
		const shown = this.shown(placement);
		if (!shown) return true;
		const { edges, region, cut, alpha } = shown;
		const sub = clip === this.whole ? region : intersectRegion(region, clip);
		if (!sub) return true;
		const fill = (planes: Planes, targetRegion: PlanarRegion): void => {
			for (const [index, [address, stride]] of planesOf(planes).entries()) {
				const shrink = index === 0 ? 1 : 2;
				const place = address + (targetRegion.top / shrink) * stride + targetRegion.left / shrink;
				this.kernel.fillPlane(
					place,
					stride,
					(targetRegion.right - targetRegion.left) / shrink,
					(targetRegion.bottom - targetRegion.top) / shrink,
					yuv[index]!
				);
			}
		};
		if (!cut && alpha === 256) {
			fill(this.target, sub);
			return true;
		}
		const mask = cut ? this.mask(slot, edges, region, placement.box, placement.radius) : null;
		const layer = (this.layer ??= takePlanes(this.memory, this.width, this.height));
		fill(layer, sub);
		this.blendStrip(layer, this.target, sub, mask, region, alpha);
		return true;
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
				bakeCpuLook(this.kernel, this.memory, from, effects) ??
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

	/** Colour effects on the picture so far (or one region of it). False when they need the canvas. */
	grade(look: Look, clip: Region = this.whole): boolean {
		const region = clip === this.whole ? this.whole : intersectRegion(this.whole, clip);
		return !region || this.colour(this.target, region, look, PICTURE_COLOURS);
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

	private source(slot: string, width: number, height: number, withAlpha = false): Source {
		const known = this.sources.get(slot);
		if (known) {
			known.key = undefined;
			known.used = true;
			if (
				(known.alphaPlanes !== null) === withAlpha &&
				known.planes.width === width &&
				known.planes.height === height
			)
				return known;
			this.memory.give(known.planes.address);
			if (withAlpha) {
				const alphaPlanes = takeAlphaPlanes(this.memory, width, height);
				known.planes = alphaPlanes;
				known.alphaPlanes = alphaPlanes;
			} else {
				known.planes = takePlanes(this.memory, width, height);
				known.alphaPlanes = null;
			}
			known.alphaBounds = null;
			return known;
		}
		const alphaPlanes = withAlpha ? takeAlphaPlanes(this.memory, width, height) : null;
		const source: Source = {
			key: undefined,
			planes: alphaPlanes ?? takePlanes(this.memory, width, height),
			alphaPlanes,
			alphaBounds: null,
			part: null,
			cell: 1,
			colours: PICTURE_COLOURS,
			first: null,
			used: true
		};
		this.sources.set(slot, source);
		return source;
	}

	/** Draw an alpha video frame (`I420A`, `I444A`, `I444AP10`, `I444AP12`), touching only non-empty alpha bounds. */
	private async drawAlphaFrame(
		slot: string,
		frame: VideoFrame,
		turns: number,
		placement: PlanarPlacement,
		clip: Region
	): Promise<boolean> {
		const { media, first, blur, look, stabilization, hideAreas } = placement;
		if (turns !== 0 || first || blur || stabilization || hideAreas?.length) return false;
		const shown = this.shown(placement);
		if (!shown) return true;
		const sub = clip === this.whole ? shown.region : intersectRegion(shown.region, clip);
		if (!sub) return true;
		const { width, height } = uprightSize(frame, 0);
		const { region } = shown;
		const visible = {
			x: region.left,
			y: region.top,
			width: region.right - region.left,
			height: region.bottom - region.top
		};
		const part = neededAlphaPart(width, height, media, visible);
		const { area } = part;
		const place = {
			x: media.x + (area.x / width) * media.width,
			y: media.y + (area.y / height) * media.height,
			width: (area.width / width) * media.width,
			height: (area.height / height) * media.height
		};
		if (!canResample(area.width, area.height, 1, place, null)) return false;
		const colours = frameColours(frame.colorSpace)!;
		const known = this.sources.get(slot);
		const cached =
			known !== undefined &&
			known.alphaPlanes !== null &&
			known.key === frame &&
			samePart(known.part, part);
		let source: Source;
		if (cached) {
			known.used = true;
			source = known;
		} else {
			source = this.source(slot, area.width, area.height, true);
			const alphaPlanes = source.alphaPlanes!;
			source.alphaBounds = await readAlphaFramePart(
				this.kernel,
				this.memory,
				frame,
				area,
				alphaPlanes
			);
			source.key = frame;
			source.part = part;
			source.cell = 1;
			source.colours = colours;
			source.first = null;
		}
		if (!source.alphaBounds || !source.alphaPlanes) return true;

		const alphaPlanes = source.alphaPlanes;
		const ab = source.alphaBounds;
		const partW = area.width;
		const partH = area.height;
		const stepX = partW / place.width;
		const stepY = partH / place.height;
		const countX = region.right - region.left;
		const countY = region.bottom - region.top;
		const originX = (region.left - place.x) * stepX;
		const originY = (region.top - place.y) * stepY;
		const firstCol = Math.round(originX);
		const firstRow = Math.round(originY);
		const lumaIdentityX =
			near(stepX, 1) &&
			near(originX, firstCol) &&
			Math.abs(stepX - 1) * countX < COPY_TOLERANCE &&
			firstCol >= 0 &&
			firstCol + countX <= partW;
		const lumaIdentityY =
			near(stepY, 1) &&
			near(originY, firstRow) &&
			Math.abs(stepY - 1) * countY < COPY_TOLERANCE &&
			firstRow >= 0 &&
			firstRow + countY <= partH;
		const exactEvenCopy =
			lumaIdentityX && lumaIdentityY && (firstCol & 1) === 0 && (firstRow & 1) === 0;

		const scaleX = place.width / partW;
		const scaleY = place.height / partH;
		const padX = exactEvenCopy ? 0 : Math.ceil(Math.max(2, Math.abs(scaleX) * 2)) + 2;
		const padY = exactEvenCopy ? 0 : Math.ceil(Math.max(2, Math.abs(scaleY) * 2)) + 2;
		const xA = place.x + ab.left * scaleX;
		const xB = place.x + ab.right * scaleX;
		const yA = place.y + ab.top * scaleY;
		const yB = place.y + ab.bottom * scaleY;
		const activeRegion: Region = {
			left: Math.floor((Math.min(xA, xB) - padX) / 2) * 2,
			top: Math.floor((Math.min(yA, yB) - padY) / 2) * 2,
			right: Math.ceil((Math.max(xA, xB) + padX) / 2) * 2,
			bottom: Math.ceil((Math.max(yA, yB) + padY) / 2) * 2
		};
		const activeSub = intersectRegion(sub, activeRegion);
		if (!activeSub) return true;

		const mask = shown.cut
			? this.mask(slot, shown.edges, region, placement.box, placement.radius)
			: null;
		const needsColour = look !== null || colourChange(source.colours) !== null;

		// Fast path: 1:1 even alignment, target colours, no corner/clip mask -> blend directly onto target!
		if (exactEvenCopy && !needsColour && !mask) {
			const srcDx = firstCol + (activeSub.left - region.left);
			const srcDy = firstRow + (activeSub.top - region.top);
			const subW = activeSub.right - activeSub.left;
			const subH = activeSub.bottom - activeSub.top;
			const fromPlanes = planesOf(alphaPlanes);
			const toPlanes = planesOf(this.target);
			for (let index = 0; index < 3; index++) {
				const shrink = index === 0 ? 1 : 2;
				const [srcAddr, srcStride] = fromPlanes[index]!;
				const [dstAddr, dstStride] = toPlanes[index]!;
				const srcAlphaBase =
					index === 0 ? alphaPlanes.alphaAddress : alphaPlanes.chromaAlphaAddress;
				const sx = srcDx / shrink;
				const sy = srcDy / shrink;
				const dx = activeSub.left / shrink;
				const dy = activeSub.top / shrink;
				this.kernel.blendPlane(
					srcAddr + sy * srcStride + sx,
					srcStride,
					dstAddr + dy * dstStride + dx,
					dstStride,
					srcAlphaBase + sy * srcStride + sx,
					srcStride,
					subW / shrink,
					subH / shrink,
					shown.alpha
				);
			}
			return true;
		}

		// General alpha path: copy/premultiplied-resample ONLY `activeSub` into layer + layerAlpha.
		const layer = (this.layer ??= takePlanes(this.memory, this.width, this.height));
		if (this.layerAlpha === 0) {
			this.layerAlpha = this.memory.take((this.width * this.height * 5) / 4);
		}
		const layerLumaAlpha = this.layerAlpha;
		const layerChromaAlpha = this.layerAlpha + this.width * this.height;
		const toLayer = planesOf(layer);
		const fromSource = planesOf(alphaPlanes);
		const finishResample = startProfileSpan('Video compose', 'Resample');
		for (let index = 0; index < 3; index++) {
			const shrink = index === 0 ? 1 : 2;
			const [srcAddr, srcW, srcH] = fromSource[index]!;
			const [dstAddr, dstStride] = toLayer[index]!;
			const srcAlphaBase = index === 0 ? alphaPlanes.alphaAddress : alphaPlanes.chromaAlphaAddress;
			const dstAlphaBase = index === 0 ? layerLumaAlpha : index === 1 ? layerChromaAlpha : 0;
			const left = region.left / shrink;
			const top = region.top / shrink;
			const subLeft = activeSub.left / shrink;
			const subTop = activeSub.top / shrink;
			const dx = subLeft - left;
			const dy = subTop - top;
			const subW = (activeSub.right - activeSub.left) / shrink;
			const subH = (activeSub.bottom - activeSub.top) / shrink;
			const pStepX = (srcW * shrink) / place.width;
			const pStepY = (srcH * shrink) / place.height;
			const columns: AxisMapping = {
				size: srcW,
				origin: (left - place.x / shrink) * pStepX,
				step: pStepX,
				count: (region.right - region.left) / shrink
			};
			const rows: AxisMapping = {
				size: srcH,
				origin: (top - place.y / shrink) * pStepY,
				step: pStepY,
				count: (region.bottom - region.top) / shrink
			};
			const pFirstCol = Math.round(columns.origin);
			const pFirstRow = Math.round(rows.origin);
			const idX =
				near(pStepX, 1) &&
				near(columns.origin, pFirstCol) &&
				Math.abs(pStepX - 1) * columns.count < COPY_TOLERANCE &&
				pFirstCol >= 0 &&
				pFirstCol + columns.count <= srcW;
			const idY =
				near(pStepY, 1) &&
				near(rows.origin, pFirstRow) &&
				Math.abs(pStepY - 1) * rows.count < COPY_TOLERANCE &&
				pFirstRow >= 0 &&
				pFirstRow + rows.count <= srcH;
			const dstOff = subTop * dstStride + subLeft;
			if (idX && idY) {
				const srcOff = (pFirstRow + dy) * srcW + (pFirstCol + dx);
				this.kernel.copyPlane(srcAddr + srcOff, srcW, dstAddr + dstOff, dstStride, subW, subH);
				if (dstAlphaBase !== 0) {
					this.kernel.copyPlane(
						srcAlphaBase + srcOff,
						srcW,
						dstAlphaBase + dstOff,
						dstStride,
						subW,
						subH
					);
				}
				continue;
			}
			if (this.premulScratch === 0) {
				this.premulScratch = this.memory.take((this.width + 32) * 8 * 16 + 256);
			}
			const down = this.filter(rows, ROW_UNIT, { tent: true });
			if (idX) {
				const colOff = pFirstCol + dx;
				this.kernel.resamplePremul(
					srcAddr + colOff,
					srcAlphaBase + colOff,
					srcW,
					srcH,
					dstAddr + dstOff,
					dstAlphaBase !== 0 ? dstAlphaBase + dstOff : 0,
					dstStride,
					subW,
					subH,
					0,
					0,
					0,
					down.starts + dy * 4,
					down.weights + dy * down.taps * 2,
					down.taps,
					this.premulScratch
				);
				continue;
			}
			const across = this.filter(columns, COLUMN_UNIT, { tent: true });
			this.kernel.resamplePremul(
				srcAddr,
				srcAlphaBase,
				srcW,
				srcH,
				dstAddr + dstOff,
				dstAlphaBase !== 0 ? dstAlphaBase + dstOff : 0,
				dstStride,
				subW,
				subH,
				across.starts + dx * 4,
				across.weights + dx * across.taps * 2,
				across.taps,
				down.starts + dy * 4,
				down.weights + dy * down.taps * 2,
				down.taps,
				this.premulScratch
			);
		}
		finishResample?.();

		if (!this.colour(layer, activeSub, look, source.colours)) return false;

		if (mask) {
			const maskW = region.right - region.left;
			const subW = activeSub.right - activeSub.left;
			const subH = activeSub.bottom - activeSub.top;
			const lumaAt = activeSub.top * this.width + activeSub.left;
			const maskLumaAt = (activeSub.top - region.top) * maskW + (activeSub.left - region.left);
			this.kernel.mulMasks(
				layerLumaAlpha + lumaAt,
				this.width,
				mask.luma + maskLumaAt,
				maskW,
				layerLumaAlpha + lumaAt,
				this.width,
				subW,
				subH
			);
			const cw = this.width >> 1;
			const maskCw = maskW >> 1;
			const chromaAt = (activeSub.top >> 1) * cw + (activeSub.left >> 1);
			const maskChromaAt =
				((activeSub.top - region.top) >> 1) * maskCw + ((activeSub.left - region.left) >> 1);
			this.kernel.mulMasks(
				layerChromaAlpha + chromaAt,
				cw,
				mask.chroma + maskChromaAt,
				maskCw,
				layerChromaAlpha + chromaAt,
				cw,
				subW >> 1,
				subH >> 1
			);
		}

		const toTarget = planesOf(this.target);
		for (let index = 0; index < 3; index++) {
			const shrink = index === 0 ? 1 : 2;
			const [srcAddr, stride] = toLayer[index]!;
			const [dstAddr] = toTarget[index]!;
			const at = (activeSub.top / shrink) * stride + activeSub.left / shrink;
			const alphaBase = index === 0 ? layerLumaAlpha : layerChromaAlpha;
			this.kernel.blendPlane(
				srcAddr + at,
				stride,
				dstAddr + at,
				stride,
				alphaBase + at,
				stride,
				(activeSub.right - activeSub.left) / shrink,
				(activeSub.bottom - activeSub.top) / shrink,
				shown.alpha
			);
		}
		return true;
	}

	/** Draw loaded pixels, optionally clipped to `clip`. False when they need the canvas. */
	drawPixels(slot: string, placement: PlanarPlacement, clip: Region = this.whole): boolean {
		const source = this.sources.get(slot);
		// What is loaded stays for the next frame, so effects before a blur cannot go into it.
		if (!source || placement.first) return false;
		const { width, height } = source.planes;
		if (!canResample(width, height, source.cell, placement.media, placement.blur)) return false;
		const shown = this.shown(placement);
		if (!shown) return true;
		const sub = clip === this.whole ? shown.region : intersectRegion(shown.region, clip);
		return !sub || this.drawPlanes(source, placement.media, shown, placement, slot, null, sub);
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
		slot: string,
		occludedBand: VerticalBand | null = null,
		sub: Region = region
	): boolean {
		const mask = cut ? this.mask(slot, edges, region, box, radius) : null;
		const direct = !mask && alpha === 256;
		const isWhole =
			sub.left === region.left &&
			sub.top === region.top &&
			sub.right === region.right &&
			sub.bottom === region.bottom;
		if (isWhole && direct && occludedBand) {
			const strips = subtractVerticalBand(region, occludedBand);
			for (const strip of strips) {
				const finish = startProfileSpan('Video compose', 'Resample');
				this.resample(source, media, this.target, strip, blur);
				finish?.();
				if (!this.colour(this.target, strip, look, source.colours)) return false;
			}
			return true;
		}
		if (isWhole && mask && alpha === 256) {
			const inner = opaqueInnerBand(edges, region, box, radius);
			if (inner) {
				const layer = (this.layer ??= takePlanes(this.memory, this.width, this.height));
				if (inner.midTop > region.top) {
					const topStrip = { ...region, bottom: inner.midTop };
					const finish = startProfileSpan('Video compose', 'Resample');
					this.resample(source, media, layer, topStrip, blur);
					finish?.();
					if (!this.colour(layer, topStrip, look, source.colours)) return false;
					this.blendStrip(layer, this.target, topStrip, mask, region, alpha);
				}
				const midStrip = { ...region, top: inner.midTop, bottom: inner.midBottom };
				const leftBorder =
					inner.innerLeft > region.left
						? {
								left: region.left,
								top: inner.midTop,
								right: inner.innerLeft,
								bottom: inner.midBottom
							}
						: null;
				const rightBorder =
					inner.innerRight < region.right
						? {
								left: inner.innerRight,
								top: inner.midTop,
								right: region.right,
								bottom: inner.midBottom
							}
						: null;
				if (leftBorder) this.copyRegion(this.target, layer, leftBorder);
				if (rightBorder) this.copyRegion(this.target, layer, rightBorder);
				const finishMid = startProfileSpan('Video compose', 'Resample');
				this.resample(source, media, this.target, midStrip, blur);
				finishMid?.();
				if (!this.colour(this.target, midStrip, look, source.colours)) return false;
				if (leftBorder) {
					this.blendStrip(this.target, layer, leftBorder, mask, region, alpha);
					this.copyRegion(layer, this.target, leftBorder);
				}
				if (rightBorder) {
					this.blendStrip(this.target, layer, rightBorder, mask, region, alpha);
					this.copyRegion(layer, this.target, rightBorder);
				}
				if (inner.midBottom < region.bottom) {
					const bottomStrip = { ...region, top: inner.midBottom };
					const finish = startProfileSpan('Video compose', 'Resample');
					this.resample(source, media, layer, bottomStrip, blur);
					finish?.();
					if (!this.colour(layer, bottomStrip, look, source.colours)) return false;
					this.blendStrip(layer, this.target, bottomStrip, mask, region, alpha);
				}
				return true;
			}
		}
		const target = direct
			? this.target
			: (this.layer ??= takePlanes(this.memory, this.width, this.height));
		const finish = startProfileSpan('Video compose', 'Resample');
		if (stabilization && Math.abs(stabilization.rotationDeg) >= 1e-5) {
			this.resampleAffine(source, media, stabilization, target, sub);
		} else {
			this.resample(source, media, target, region, blur, sub);
		}
		finish?.();
		if (!this.colour(target, sub, look, source.colours)) return false;
		if (!direct) this.blendStrip(target, this.target, sub, mask, region, alpha);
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
		blur: Blur | null,
		sub: Region = region
	): void {
		const to = planesOf(target);
		for (const [index, [address, width, height]] of planesOf(planes).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const left = region.left / shrink;
			const top = region.top / shrink;
			const subLeft = sub.left / shrink;
			const subTop = sub.top / shrink;
			const dx = subLeft - left;
			const dy = subTop - top;
			const subW = (sub.right - sub.left) / shrink;
			const subH = (sub.bottom - sub.top) / shrink;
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
			const place = plane + subTop * stride + subLeft;
			const firstColumn = Math.round(columns.origin);
			const firstRow = Math.round(rows.origin);
			const identityX =
				!blur &&
				near(stepX, 1) &&
				near(columns.origin, firstColumn) &&
				// A step that is only close to 1 can be some pixels off at the far end.
				Math.abs(stepX - 1) * columns.count < COPY_TOLERANCE &&
				firstColumn >= 0 &&
				firstColumn + columns.count <= width;
			const identityY =
				!blur &&
				near(stepY, 1) &&
				near(rows.origin, firstRow) &&
				Math.abs(stepY - 1) * rows.count < COPY_TOLERANCE &&
				firstRow >= 0 &&
				firstRow + rows.count <= height;
			if (identityX && identityY) {
				const from = address + (firstRow + dy) * width + (firstColumn + dx);
				this.kernel.copyPlane(from, width, place, stride, subW, subH);
				continue;
			}
			const kind = blur ? { blur, cell: cell * shrink } : { soft: index > 0 };
			const down = this.filter(rows, ROW_UNIT, kind);
			if (identityX) {
				this.kernel.resample(
					address + firstColumn + dx,
					width,
					height,
					place,
					stride,
					subW,
					subH,
					0,
					0,
					0,
					down.starts + dy * 4,
					down.weights + dy * down.taps * 2,
					down.taps,
					this.rows
				);
				continue;
			}
			const across = this.filter(columns, COLUMN_UNIT, kind);
			this.kernel.resample(
				address,
				width,
				height,
				place,
				stride,
				subW,
				subH,
				across.starts + dx * 4,
				across.weights + dx * across.taps * 2,
				across.taps,
				down.starts + dy * 4,
				down.weights + dy * down.taps * 2,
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
					: 'tent' in kind
						? tentFilter(mapping, unit)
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

	private blendStrip(
		from: Planes,
		into: Planes,
		strip: Region,
		mask: Mask | null,
		maskRegion: Region,
		alpha: number
	): void {
		const to = planesOf(into);
		for (const [index, [address, stride]] of planesOf(from).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const at = (strip.top / shrink) * stride + strip.left / shrink;
			const width = (strip.right - strip.left) / shrink;
			const maskStride = (maskRegion.right - maskRegion.left) / shrink;
			const maskBase = mask ? (index === 0 ? mask.luma : mask.chroma) : 0;
			const maskAt = mask
				? maskBase +
					((strip.top - maskRegion.top) / shrink) * maskStride +
					(strip.left - maskRegion.left) / shrink
				: 0;
			this.kernel.blendPlane(
				address + at,
				stride,
				to[index]![0] + at,
				stride,
				maskAt,
				maskStride,
				width,
				(strip.bottom - strip.top) / shrink,
				alpha
			);
		}
	}

	private copyRegion(from: Planes, into: Planes, region: Region): void {
		const to = planesOf(into);
		for (const [index, [address, stride]] of planesOf(from).entries()) {
			const shrink = index === 0 ? 1 : 2;
			const at = (region.top / shrink) * stride + region.left / shrink;
			const [dest, destStride] = to[index]!;
			this.kernel.copyPlane(
				address + at,
				stride,
				dest + at,
				destStride,
				(region.right - region.left) / shrink,
				(region.bottom - region.top) / shrink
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

	/** Lay a cover on top, optionally clipped to `clip`. */
	cover(patch: PicturePatch, clip: Region = this.whole): void {
		const { x, y, width, height } = patch;
		const held = this.patches.get(patch) ?? this.hold(patch);
		held.used = true;
		const patchRegion: Region = { left: x, top: y, right: x + width, bottom: y + height };
		const sub = clip === this.whole ? patchRegion : intersectRegion(patchRegion, clip);
		if (!sub) return;
		const dx = sub.left - x;
		const dy = sub.top - y;
		const subW = sub.right - sub.left;
		const subH = sub.bottom - sub.top;
		const { address, opaque } = held;
		const { kernel } = this;
		if (opaque) {
			for (const [index, [from, across]] of planesOf({ address, width, height }).entries()) {
				const shrink = index === 0 ? 1 : 2;
				const [to, stride] = planesOf(this.target)[index]!;
				const srcAt = from + (dy / shrink) * across + dx / shrink;
				const place = to + (sub.top / shrink) * stride + sub.left / shrink;
				kernel.copyPlane(srcAt, across, place, stride, subW / shrink, subH / shrink);
			}
			return;
		}
		const size = width * height;
		const [luma, u, v] = planesOf(this.target);
		kernel.coverPlaneStrided(
			address + (dy * width + dx) * 2,
			address + size * 3 + dy * width + dx,
			width,
			luma[0] + sub.top * luma[1] + sub.left,
			luma[1],
			subW,
			subH
		);
		const cw = width / 2;
		const cdx = dx / 2;
		const cdy = dy / 2;
		const cSubW = subW / 2;
		const cSubH = subH / 2;
		const cValOff = (cdy * cw + cdx) * 2;
		const cAlphaOff = cdy * cw + cdx;
		const at = (sub.top / 2) * u[1] + sub.left / 2;
		const alphas = address + size * 4 + cAlphaOff;
		kernel.coverPlaneStrided(
			address + size * 2 + cValOff,
			alphas,
			cw,
			u[0] + at,
			u[1],
			cSubW,
			cSubH
		);
		kernel.coverPlaneStrided(
			address + size * 2.5 + cValOff,
			alphas,
			cw,
			v[0] + at,
			v[1],
			cSubW,
			cSubH
		);
	}

	private hold(patch: PicturePatch): HeldPatch {
		const { luma, lumaAlpha, u, v, chromaAlpha } = patch;
		let opaque = true;
		for (let i = 0; i < lumaAlpha.length; i++) {
			if (lumaAlpha[i] !== 255) {
				opaque = false;
				break;
			}
		}
		if (opaque) {
			for (let i = 0; i < chromaAlpha.length; i++) {
				if (chromaAlpha[i] !== 255) {
					opaque = false;
					break;
				}
			}
		}
		if (opaque) {
			const total = luma.length + u.length + v.length;
			const address = this.memory.take(total);
			const bytes = this.memory.bytes;
			let at = address;
			for (const plane of [luma, u, v]) {
				for (let i = 0; i < plane.length; i++) bytes[at++] = (plane[i]! + 128) >> 8;
			}
			const held = { address, opaque: true, used: true };
			this.patches.set(patch, held);
			return held;
		}
		const parts = [luma, u, v, lumaAlpha, chromaAlpha];
		const address = this.memory.take(parts.reduce((sum, part) => sum + part.byteLength, 0));
		let at = address;
		for (const { buffer, byteOffset, byteLength } of parts) {
			this.memory.bytes.set(new Uint8Array(buffer, byteOffset, byteLength), at);
			at += byteLength;
		}
		const held = { address, opaque: false, used: true };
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
		if (scale === 1 && otherScale === 1) {
			this.blendStrip(
				this.spare!,
				this.target,
				this.whole,
				null,
				this.whole,
				Math.round(otherAlpha * 256)
			);
			return;
		}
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
			const plain = {
				alphaPlanes: null,
				alphaBounds: null,
				part: null,
				cell: 1,
				colours: PICTURE_COLOURS,
				first: null,
				used: true
			};
			const source = { key: planes, planes, ...plain };
			this.drawPlanes(source, media, this.shown(placement)!, placement, `dissolve ${by < 1}`);
		};
		const first = this.target;
		const result = (this.result ??= takePlanes(this.memory, this.width, this.height));
		scaled(first, result, scale);
		scaled(this.spare!, first, otherScale);
		this.target = result;
		this.result = first;
		this.blendStrip(first, this.target, this.whole, null, this.whole, Math.round(otherAlpha * 256));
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
