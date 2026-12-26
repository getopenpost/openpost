/**
 * Pictures as encoders want them: 8-bit 4:2:0 planes in BT.709 limited range. A picture that is
 * only partly covered can take the cover into its planes, without a trip through RGB.
 */

export const VIDEO_COLOR_SPACE = {
	primaries: 'bt709',
	transfer: 'bt709',
	matrix: 'bt709',
	fullRange: false
} as const satisfies VideoColorSpaceInit;

export interface PixelRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Luma plane first, then U and V (I420) or both interleaved (NV12). Even sizes only. */
export interface PlanarPicture {
	format: 'I420' | 'NV12';
	width: number;
	height: number;
	data: Uint8Array;
}

/** A cover in the picture's own colours, each value already multiplied by its opacity. */
export interface PicturePatch extends PixelRect {
	luma: Uint16Array;
	lumaAlpha: Uint8Array;
	u: Uint16Array;
	v: Uint16Array;
	chromaAlpha: Uint8Array;
}

export function planarByteLength(width: number, height: number): number {
	return (width * height * 3) / 2;
}

/** Enough for the covers of a few groups of pictures. */
const MAX_SPARE_BLOCKS = 128;

/** Bounds of the pixels that show, grown to whole chroma samples. */
function visibleBounds(pixels: Uint8ClampedArray, width: number, height: number): PixelRect | null {
	const words = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
	let left = width;
	let right = -1;
	let top = -1;
	let bottom = -1;
	for (let y = 0; y < height; y++) {
		const row = y * width;
		let first = 0;
		while (first < width && words[row + first]! >>> 24 === 0) first++;
		if (first === width) continue;
		let last = width - 1;
		while (words[row + last]! >>> 24 === 0) last--;
		if (first < left) left = first;
		if (last > right) right = last;
		if (top < 0) top = y;
		bottom = y;
	}
	if (top < 0) return null;
	const x = left & ~1;
	const y = top & ~1;
	return { x, y, width: ((right + 2) & ~1) - x, height: ((bottom + 2) & ~1) - y };
}

/** Bounds of the pixels that differ, grown to whole chroma samples. */
function changedBounds(
	before: Uint8ClampedArray,
	after: Uint8ClampedArray,
	width: number,
	height: number
): PixelRect | null {
	const old = new Uint32Array(before.buffer, before.byteOffset, width * height);
	const now = new Uint32Array(after.buffer, after.byteOffset, width * height);
	let left = width;
	let right = -1;
	let top = -1;
	let bottom = -1;
	for (let y = 0; y < height; y++) {
		const row = y * width;
		let first = 0;
		while (first < width && old[row + first] === now[row + first]) first++;
		if (first === width) continue;
		let last = width - 1;
		while (old[row + last] === now[row + last]) last--;
		if (first < left) left = first;
		if (last > right) right = last;
		if (top < 0) top = y;
		bottom = y;
	}
	if (top < 0) return null;
	const x = left & ~1;
	const y = top & ~1;
	return { x, y, width: ((right + 2) & ~1) - x, height: ((bottom + 2) & ~1) - y };
}

/** Convert `region` of the pixels, which are `area` of the picture, into the patch. */
function convertPixels(
	pixels: Uint8ClampedArray,
	area: PixelRect,
	region: PixelRect,
	patch: PicturePatch
): void {
	const { luma, lumaAlpha, u, v, chromaAlpha } = patch;
	const { width, height } = region;
	const stride = area.width * 4;
	const patchX = area.x + region.x - patch.x;
	const patchY = area.y + region.y - patch.y;
	const chromaWidth = width >> 1;
	const uSums = new Int32Array(chromaWidth);
	const vSums = new Int32Array(chromaWidth);
	const alphaSums = new Int32Array(chromaWidth);
	for (let y = 0; y < height; y++) {
		let source = (region.y + y) * stride + region.x * 4;
		let target = (patchY + y) * patch.width + patchX;
		for (let x = 0; x < width; x++, source += 4, target++) {
			const alpha = pixels[source + 3]!;
			if (alpha === 0) {
				lumaAlpha[target] = 0;
				luma[target] = 0;
				continue;
			}
			const r = pixels[source]!;
			const g = pixels[source + 1]!;
			const b = pixels[source + 2]!;
			lumaAlpha[target] = alpha;
			// 8.8 fixed point. The weights are BT.709, scaled to 219 luma and 224 chroma steps.
			luma[target] = ((((11966 * r + 40254 * g + 4064 * b) >> 8) + 4096) * alpha + 128) >> 8;
			const column = x >> 1;
			uSums[column]! += (((-6596 * r - 22188 * g + 28784 * b) >> 8) + 32768) * alpha;
			vSums[column]! += (((28784 * r - 26145 * g - 2639 * b) >> 8) + 32768) * alpha;
			alphaSums[column]! += alpha;
		}
		if ((y & 1) === 0) continue;
		const row = ((patchY + y) >> 1) * (patch.width >> 1) + (patchX >> 1);
		for (let column = 0; column < chromaWidth; column++) {
			u[row + column] = (uSums[column]! + 512) >> 10;
			v[row + column] = (vSums[column]! + 512) >> 10;
			chromaAlpha[row + column] = (alphaSums[column]! + 2) >> 2;
		}
		uSums.fill(0);
		vSums.fill(0);
		alphaSums.fill(0);
	}
}

/** Memory of patches nobody uses any more. Allocating it anew costs more than filling it. */
export class PatchMemory {
	private readonly blocks: ArrayBuffer[] = [];
	private readonly returned = new WeakSet<PicturePatch>();

	take(bytes: number): ArrayBuffer {
		const at = this.blocks.findIndex(({ byteLength }) => byteLength === bytes);
		if (at < 0) return new ArrayBuffer(bytes);
		const last = this.blocks.pop()!;
		if (at === this.blocks.length) return last;
		const block = this.blocks[at]!;
		this.blocks[at] = last;
		return block;
	}

	/** The patch must not be used afterwards. */
	give(patch: PicturePatch): void {
		const { buffer } = patch.luma;
		if (!(buffer instanceof ArrayBuffer) || this.returned.has(patch)) return;
		this.returned.add(patch);
		if (this.blocks.length >= MAX_SPARE_BLOCKS) this.blocks.shift();
		this.blocks.push(buffer);
	}
}

const BYTES_PER_PATCH_PIXEL = 4.25;

/** A patch whose planes are not set yet, in one block of memory. */
function emptyPatch({ x, y, width, height }: PixelRect, memory?: PatchMemory): PicturePatch {
	const size = width * height;
	const quarter = size >> 2;
	const bytes = size * BYTES_PER_PATCH_PIXEL;
	const block = memory?.take(bytes) ?? new ArrayBuffer(bytes);
	return {
		x,
		y,
		width,
		height,
		luma: new Uint16Array(block, 0, size),
		u: new Uint16Array(block, size * 2, quarter),
		v: new Uint16Array(block, size * 2 + quarter * 2, quarter),
		lumaAlpha: new Uint8Array(block, size * 3, size),
		chromaAlpha: new Uint8Array(block, size * 4, quarter)
	};
}

/** Convert unpremultiplied RGBA. `area` places it in the picture; all four numbers are even. */
export function createPicturePatch(
	pixels: Uint8ClampedArray,
	area: PixelRect,
	memory?: PatchMemory
): PicturePatch | null {
	const bounds = visibleBounds(pixels, area.width, area.height);
	if (!bounds) return null;
	const patch = emptyPatch({ ...bounds, x: area.x + bounds.x, y: area.y + bounds.y }, memory);
	convertPixels(pixels, area, bounds, patch);
	return patch;
}

/**
 * The patch for these pixels, given the one for what the same area showed before. Gives the same
 * object when nothing changed, and converts only the part that did.
 */
export function updatePicturePatch(
	patch: PicturePatch | null,
	before: Uint8ClampedArray,
	after: Uint8ClampedArray,
	area: PixelRect,
	memory?: PatchMemory
): PicturePatch | null {
	const changed = changedBounds(before, after, area.width, area.height);
	if (!changed) return patch;
	const bounds = visibleBounds(after, area.width, area.height);
	if (
		!patch ||
		bounds?.width !== patch.width ||
		bounds.height !== patch.height ||
		area.x + bounds.x !== patch.x ||
		area.y + bounds.y !== patch.y
	)
		return createPicturePatch(after, area, memory);
	const next = copyPatch(patch, memory);
	// With equal bounds, what changed is inside them.
	convertPixels(after, area, changed, next);
	return next;
}

/** The patch with other pixels in `area`, which lies inside it and has even numbers only. */
export function repaintPicturePatch(
	patch: PicturePatch,
	pixels: Uint8ClampedArray,
	area: PixelRect,
	memory?: PatchMemory
): PicturePatch {
	const next = copyPatch(patch, memory);
	convertPixels(pixels, area, { ...area, x: 0, y: 0 }, next);
	return next;
}

/** A copy of `patch` moved by even pixel offsets `(dx, dy)`, reusing its converted planes. */
export function translatePicturePatch(
	patch: PicturePatch,
	dx: number,
	dy: number,
	memory?: PatchMemory
): PicturePatch {
	const next = emptyPatch(
		{ x: patch.x + dx, y: patch.y + dy, width: patch.width, height: patch.height },
		memory
	);
	next.luma.set(patch.luma);
	next.lumaAlpha.set(patch.lumaAlpha);
	next.u.set(patch.u);
	next.v.set(patch.v);
	next.chromaAlpha.set(patch.chromaAlpha);
	return next;
}

function copyPatch(patch: PicturePatch, memory?: PatchMemory): PicturePatch {
	const next = emptyPatch(patch, memory);
	next.luma.set(patch.luma);
	next.lumaAlpha.set(patch.lumaAlpha);
	next.u.set(patch.u);
	next.v.set(patch.v);
	next.chromaAlpha.set(patch.chromaAlpha);
	return next;
}

function blendPlane(
	plane: Uint8Array,
	offset: number,
	stride: number,
	step: number,
	values: Uint16Array,
	alphas: Uint8Array,
	width: number,
	height: number
): void {
	let source = 0;
	for (let y = 0; y < height; y++) {
		let target = offset + y * stride;
		for (let x = 0; x < width; x++, source++, target += step) {
			const alpha = alphas[source]!;
			if (alpha === 0) continue;
			// Rounded division by 255.
			const sum = plane[target]! * (255 - alpha) + values[source]! + 128;
			plane[target] = (sum + (sum >> 8)) >> 8;
		}
	}
}

export function blendPicturePatch(picture: PlanarPicture, patch: PicturePatch): void {
	const { width, data } = picture;
	const lumaSize = width * picture.height;
	const planar = picture.format === 'I420';
	const step = planar ? 1 : 2;
	const stride = planar ? width >> 1 : width;
	const chroma = lumaSize + (patch.y >> 1) * stride + (patch.x >> 1) * step;
	const chromaWidth = patch.width >> 1;
	const chromaHeight = patch.height >> 1;
	const { u, v, chromaAlpha } = patch;
	blendPlane(
		data,
		patch.y * width + patch.x,
		width,
		1,
		patch.luma,
		patch.lumaAlpha,
		patch.width,
		patch.height
	);
	blendPlane(data, chroma, stride, step, u, chromaAlpha, chromaWidth, chromaHeight);
	const vOffset = planar ? lumaSize >> 2 : 1;
	blendPlane(data, chroma + vOffset, stride, step, v, chromaAlpha, chromaWidth, chromaHeight);
}
