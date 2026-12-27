/**
 * Loops over 8-bit planes for the in-memory compositor. See ../kernel.ts for the TypeScript side.
 *
 * Addresses are bytes in the imported memory. Loads may read up to 32 bytes past the end of a row,
 * so rows need that much padding after them.
 */

export { applyLook, bakeLattice } from './look';
export { applyHdrLook10, applyHdrLook8, bakeHdrLattice, bt709I420ToRgba, halvePlane16 } from './hdr';
export { applyRgbaLut1d, applyRgbaLut3d, blurAlphaShadow, blurRgba } from './rgba';

/** Fraction bits of a row between the horizontal and the vertical filter. */
const ROW_BITS: i32 = 6;
const ROW_ROUNDING: i16 = 32;
/** Fraction bits of the horizontal weights. Vertical weights have 15. */
const WEIGHT_BITS: i32 = 14;

/** `width` samples of a row, each the weighted sum of `taps` (4 or a multiple of 8) source samples. */
function filterRow(
	source: usize,
	target: usize,
	starts: usize,
	weights: usize,
	taps: i32,
	width: i32
): void {
	const rounding = i32x4.splat(1 << (WEIGHT_BITS - ROW_BITS - 1));
	const shift = WEIGHT_BITS - ROW_BITS;
	let x = 0;
	if (taps == 4) {
		for (; x + 8 <= width; x += 8) {
			const low = four(source, starts, weights);
			const high = four(source, starts + 16, weights + 32);
			v128.store(
				target,
				i16x8.narrow_i32x4_s(
					i32x4.shr_s(i32x4.add(low, rounding), shift),
					i32x4.shr_s(i32x4.add(high, rounding), shift)
				)
			);
			starts += 32;
			weights += 64;
			target += 16;
		}
	} else if (taps == 8) {
		for (; x + 4 <= width; x += 4) {
			const first = pairs(
				eight(source, starts, weights, 0),
				eight(source, starts, weights, 1)
			);
			const second = pairs(
				eight(source, starts, weights, 2),
				eight(source, starts, weights, 3)
			);
			const sums = i32x4.shr_s(i32x4.add(pairs(first, second), rounding), shift);
			v128.store64_lane(target, i16x8.narrow_i32x4_s(sums, sums), 0);
			starts += 16;
			weights += 64;
			target += 8;
		}
	} else if (taps == 16) {
		for (; x + 4 <= width; x += 4) {
			const first = pairs(
				sixteen(source, starts, weights, 0),
				sixteen(source, starts, weights, 1)
			);
			const second = pairs(
				sixteen(source, starts, weights, 2),
				sixteen(source, starts, weights, 3)
			);
			const sums = i32x4.shr_s(i32x4.add(pairs(first, second), rounding), shift);
			v128.store64_lane(target, i16x8.narrow_i32x4_s(sums, sums), 0);
			starts += 16;
			weights += 128;
			target += 8;
		}
	}
	for (; x < width; x++) {
		const from = source + load<i32>(starts);
		let sum = 0;
		if (taps == 4) {
			for (let tap = 0; tap < 4; tap++)
				sum += (load<u8>(from + tap) as i32) * (load<i16>(weights + (tap << 1)) as i32);
		} else {
			let parts = i32x4.splat(0);
			for (let tap = 0; tap < taps; tap += 8)
				parts = i32x4.add(
					parts,
					i32x4.dot_i16x8_s(
						v128.load8x8_u(from + tap),
						v128.load(weights + (tap << 1))
					)
				);
			parts = i32x4.add(parts, v128.shuffle<i32>(parts, parts, 2, 3, 0, 1));
			parts = i32x4.add(parts, v128.shuffle<i32>(parts, parts, 1, 0, 3, 2));
			sum = i32x4.extract_lane(parts, 0);
		}
		sum = (sum + (1 << (shift - 1))) >> shift;
		store<i16>(target, sum < -32768 ? -32768 : sum > 32767 ? 32767 : sum);
		starts += 4;
		weights += taps << 1;
		target += 2;
	}
}

/** Partial sums of one of the next outputs with eight taps. */
// @ts-ignore: decorator
@inline
function eight(source: usize, starts: usize, weights: usize, output: i32): v128 {
	return i32x4.dot_i16x8_s(
		v128.load8x8_u(source + load<i32>(starts + (output << 2))),
		v128.load(weights + (output << 4))
	);
}

/** Partial sums of one of the next outputs with sixteen taps. */
// @ts-ignore: decorator
@inline
function sixteen(source: usize, starts: usize, weights: usize, output: i32): v128 {
	const from = source + load<i32>(starts + (output << 2));
	const w = weights + (output << 5);
	return i32x4.add(
		i32x4.dot_i16x8_s(v128.load8x8_u(from), v128.load(w)),
		i32x4.dot_i16x8_s(v128.load8x8_u(from + 8), v128.load(w, 16))
	);
}

/** Neighbouring lanes added up, those of `left` first. */
// @ts-ignore: decorator
@inline
function pairs(left: v128, right: v128): v128 {
	return i32x4.add(
		v128.shuffle<i32>(left, right, 0, 2, 4, 6),
		v128.shuffle<i32>(left, right, 1, 3, 5, 7)
	);
}

/** Sums of four outputs with four taps each. */
// @ts-ignore: decorator
@inline
function four(source: usize, starts: usize, weights: usize): v128 {
	let first = v128.load32_zero(source + load<i32>(starts));
	first = v128.load32_lane(source + load<i32>(starts, 4), first, 1);
	let second = v128.load32_zero(source + load<i32>(starts, 8));
	second = v128.load32_lane(source + load<i32>(starts, 12), second, 1);
	const left = i32x4.dot_i16x8_s(i16x8.extend_low_i8x16_u(first), v128.load(weights));
	const right = i32x4.dot_i16x8_s(i16x8.extend_low_i8x16_u(second), v128.load(weights, 16));
	return pairs(left, right);
}

/** A row that needs no filtering, in the same scale as filtered ones. */
function widenRow(source: usize, target: usize, width: i32): void {
	for (let x = 0; x < width; x += 8) {
		v128.store(target, i16x8.shl(v128.load8x8_u(source), ROW_BITS));
		source += 8;
		target += 16;
	}
}

/** One output row out of `taps` filtered rows. */
function mixRows(
	rows: usize,
	weights: usize,
	taps: i32,
	target: usize,
	width: i32
): void {
	const rounding = i16x8.splat(ROW_ROUNDING);
	let x = 0;
	if (taps == 4) {
		let a = load<i32>(rows) as usize;
		let b = load<i32>(rows, 4) as usize;
		let c = load<i32>(rows, 8) as usize;
		let d = load<i32>(rows, 12) as usize;
		const wa = i16x8.splat(load<i16>(weights));
		const wb = i16x8.splat(load<i16>(weights, 2));
		const wc = i16x8.splat(load<i16>(weights, 4));
		const wd = i16x8.splat(load<i16>(weights, 6));
		for (; x < width; x += 16) {
			let low = i16x8.add_sat_s(
				i16x8.add_sat_s(
					i16x8.q15mulr_sat_s(v128.load(a), wa),
					i16x8.q15mulr_sat_s(v128.load(d), wd)
				),
				i16x8.add_sat_s(
					i16x8.q15mulr_sat_s(v128.load(b), wb),
					i16x8.q15mulr_sat_s(v128.load(c), wc)
				)
			);
			let high = i16x8.add_sat_s(
				i16x8.add_sat_s(
					i16x8.q15mulr_sat_s(v128.load(a, 16), wa),
					i16x8.q15mulr_sat_s(v128.load(d, 16), wd)
				),
				i16x8.add_sat_s(
					i16x8.q15mulr_sat_s(v128.load(b, 16), wb),
					i16x8.q15mulr_sat_s(v128.load(c, 16), wc)
				)
			);
			low = i16x8.shr_s(i16x8.add_sat_s(low, rounding), ROW_BITS);
			high = i16x8.shr_s(i16x8.add_sat_s(high, rounding), ROW_BITS);
			storeUpTo(target + x, i8x16.narrow_i16x8_u(low, high), width - x);
			a += 32;
			b += 32;
			c += 32;
			d += 32;
		}
		return;
	}
	for (; x < width; x += 16) {
		let low = i16x8.splat(0);
		let high = i16x8.splat(0);
		for (let tap = 0; tap < taps; tap++) {
			const weight = v128.load16_splat(weights + (tap << 1));
			const row = (load<i32>(rows + (tap << 2)) as usize) + (x << 1);
			low = i16x8.add_sat_s(low, i16x8.q15mulr_sat_s(v128.load(row), weight));
			high = i16x8.add_sat_s(high, i16x8.q15mulr_sat_s(v128.load(row, 16), weight));
		}
		low = i16x8.shr_s(i16x8.add_sat_s(low, rounding), ROW_BITS);
		high = i16x8.shr_s(i16x8.add_sat_s(high, rounding), ROW_BITS);
		storeUpTo(target + x, i8x16.narrow_i16x8_u(low, high), width - x);
	}
}

// @ts-ignore: decorator
@inline
function storeUpTo(target: usize, value: v128, count: i32): void {
	if (count >= 16) {
		v128.store(target, value);
		return;
	}
	// The samples after the row belong to something else.
	for (let i = 0; i < count; i++) {
		store<u8>(target + i, i8x16.extract_lane_u(value, 0));
		value = i8x16.shuffle(value, value, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0);
	}
}

/**
 * Resample a plane into `width` by `height` samples. `starts` holds the first source sample of
 * each output column and row, `weights` their weights. Columns stay inside the plane; rows are
 * clamped to it. `scratch` holds `rowTaps` rows of `width` + 16 16-bit
 * samples and 8 bytes for each tap. Without `columnStarts` the columns are taken as they are.
 */
export function resample(
	source: usize,
	sourceStride: i32,
	sourceHeight: i32,
	target: usize,
	targetStride: i32,
	width: i32,
	height: i32,
	columnStarts: usize,
	columnWeights: usize,
	columnTaps: i32,
	rowStarts: usize,
	rowWeights: usize,
	rowTaps: i32,
	scratch: usize
): void {
	const held = scratch; // source row in each slot
	const order = scratch + (rowTaps << 2);
	const rows = scratch + (((rowTaps << 3) + 15) & ~15);
	const rowBytes = (((width + 15) & ~15) + 16) << 1;
	for (let slot = 0; slot < rowTaps; slot++) store<i32>(held + (slot << 2), -1);
	for (let y = 0; y < height; y++) {
		const first = load<i32>(rowStarts + (y << 2));
		for (let tap = 0; tap < rowTaps; tap++) {
			let row = first + tap;
			row = row < 0 ? 0 : row >= sourceHeight ? sourceHeight - 1 : row;
			const slot = row % rowTaps;
			const filtered = rows + slot * rowBytes;
			if (load<i32>(held + (slot << 2)) != row) {
				const from = source + row * sourceStride;
				if (columnStarts) filterRow(from, filtered, columnStarts, columnWeights, columnTaps, width);
				else widenRow(from, filtered, width);
				store<i32>(held + (slot << 2), row);
			}
			store<i32>(order + (tap << 2), filtered as i32);
		}
		mixRows(order, rowWeights + y * (rowTaps << 1), rowTaps, target, width);
		target += targetStride;
	}
}

export function fillPlane(
	target: usize,
	stride: i32,
	width: i32,
	height: i32,
	value: i32
): void {
	for (let y = 0; y < height; y++) {
		memory.fill(target, value as u8, width);
		target += stride;
	}
}

export function copyPlane(
	source: usize,
	sourceStride: i32,
	target: usize,
	targetStride: i32,
	width: i32,
	height: i32
): void {
	for (let y = 0; y < height; y++) {
		memory.copy(target, source, width);
		source += sourceStride;
		target += targetStride;
	}
}

/** Two planes out of one with alternating samples. */
export function splitPlane(
	source: usize,
	sourceStride: i32,
	first: usize,
	second: usize,
	stride: i32,
	width: i32,
	height: i32
): void {
	for (let y = 0; y < height; y++) {
		let x = 0;
		for (; x + 16 <= width; x += 16) {
			const low = v128.load(source + (x << 1));
			const high = v128.load(source + (x << 1), 16);
			v128.store(
				first + x,
				i8x16.shuffle(low, high, 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30)
			);
			v128.store(
				second + x,
				i8x16.shuffle(low, high, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31)
			);
		}
		for (; x < width; x++) {
			store<u8>(first + x, load<u8>(source + (x << 1)));
			store<u8>(second + x, load<u8>(source + (x << 1), 1));
		}
		source += sourceStride;
		first += stride;
		second += stride;
	}
}

/** Turn a plane clockwise by `turns` quarters. `width` and `height` are the source's. */
export function turnPlane(
	source: usize,
	sourceStride: i32,
	width: i32,
	height: i32,
	target: usize,
	targetStride: i32,
	turns: i32
): void {
	// Where the source's first sample lands, and the steps for its next column and row.
	let start = target;
	let column = 1;
	let row = targetStride;
	if (turns == 1) {
		start = target + height - 1;
		column = targetStride;
		row = -1;
	} else if (turns == 2) {
		start = target + (height - 1) * targetStride + width - 1;
		column = -1;
		row = -targetStride;
	} else if (turns == 3) {
		start = target + (width - 1) * targetStride;
		column = -targetStride;
		row = 1;
	}
	// Small tiles keep both sides in the cache.
	const tile = 16;
	for (let y0 = 0; y0 < height; y0 += tile) {
		const y1 = min(y0 + tile, height);
		for (let x0 = 0; x0 < width; x0 += tile) {
			const x1 = min(x0 + tile, width);
			for (let y = y0; y < y1; y++) {
				let from = source + y * sourceStride + x0;
				let to = start + y * row + x0 * column;
				for (let x = x0; x < x1; x++) {
					store<u8>(to, load<u8>(from));
					from++;
					to += column;
				}
			}
		}
	}
}

/** Rounded division of 16-bit lanes by 255. */
// @ts-ignore: decorator
@inline
function by255(value: v128): v128 {
	const sum = i16x8.add(value, i16x8.splat(128));
	return i16x8.shr_u(i16x8.add(sum, i16x8.shr_u(sum, 8)), 8);
}

/**
 * Lay a plane over another. Its opacity is `alpha` of 256, times the mask's of 255 when there is
 * one.
 */
export function blendPlane(
	source: usize,
	sourceStride: i32,
	target: usize,
	targetStride: i32,
	mask: usize,
	maskStride: i32,
	width: i32,
	height: i32,
	alpha: i32
): void {
	const opacity = i16x8.splat(alpha as i16);
	const opaque = i16x8.splat(255);
	for (let y = 0; y < height; y++) {
		let x = 0;
		for (; x + 16 <= width; x += 16) {
			let low = opaque;
			let high = opaque;
			if (mask) {
				const cover = v128.load(mask + x);
				if (alpha == 256 && i8x16.all_true(i8x16.eq(cover, i8x16.splat(-1)))) {
					v128.store(target + x, v128.load(source + x));
					continue;
				}
				if (!v128.any_true(cover)) continue;
				low = i16x8.extend_low_i8x16_u(cover);
				high = i16x8.extend_high_i8x16_u(cover);
			}
			if (alpha != 256) {
				low = i16x8.shr_u(i16x8.add(i16x8.mul(low, opacity), i16x8.splat(128)), 8);
				high = i16x8.shr_u(i16x8.add(i16x8.mul(high, opacity), i16x8.splat(128)), 8);
			}
			const from = v128.load(source + x);
			const to = v128.load(target + x);
			low = i16x8.add(
				i16x8.mul(i16x8.extend_low_i8x16_u(from), low),
				i16x8.mul(i16x8.extend_low_i8x16_u(to), i16x8.sub(opaque, low))
			);
			high = i16x8.add(
				i16x8.mul(i16x8.extend_high_i8x16_u(from), high),
				i16x8.mul(i16x8.extend_high_i8x16_u(to), i16x8.sub(opaque, high))
			);
			v128.store(target + x, i8x16.narrow_i16x8_u(by255(low), by255(high)));
		}
		for (; x < width; x++) {
			let cover = mask ? (load<u8>(mask + x) as i32) : 255;
			cover = (cover * alpha + 128) >> 8;
			const sum =
				(load<u8>(source + x) as i32) * cover +
				(load<u8>(target + x) as i32) * (255 - cover) +
				128;
			store<u8>(target + x, (sum + (sum >> 8)) >> 8);
		}
		source += sourceStride;
		target += targetStride;
		if (mask) mask += maskStride;
	}
}

/** Average blocks of two by two samples. Halves go up and down in turn, so nothing gets brighter. */
export function halvePlane(
	source: usize,
	sourceStride: i32,
	target: usize,
	targetStride: i32,
	width: i32,
	height: i32
): void {
	const roundings = i32x4.splat(0x00010002);
	const others = i32x4.splat(0x00020001);
	for (let y = 0; y < height; y++) {
		const rounding = y & 1 ? others : roundings;
		const below = source + sourceStride;
		let x = 0;
		for (; x + 16 <= width; x += 16) {
			const from = x << 1;
			const low = i16x8.add(
				i16x8.extadd_pairwise_i8x16_u(v128.load(source + from)),
				i16x8.extadd_pairwise_i8x16_u(v128.load(below + from))
			);
			const high = i16x8.add(
				i16x8.extadd_pairwise_i8x16_u(v128.load(source + from, 16)),
				i16x8.extadd_pairwise_i8x16_u(v128.load(below + from, 16))
			);
			v128.store(
				target + x,
				i8x16.narrow_i16x8_u(
					i16x8.shr_u(i16x8.add(low, rounding), 2),
					i16x8.shr_u(i16x8.add(high, rounding), 2)
				)
			);
		}
		for (; x < width; x++) {
			const from = x << 1;
			store<u8>(
				target + x,
				((load<u8>(source + from) as i32) +
					load<u8>(source + from, 1) +
					load<u8>(below + from) +
					load<u8>(below + from, 1) +
					2 -
					((x + y) & 1)) >>
					2
			);
		}
		source += sourceStride << 1;
		target += targetStride;
	}
}

/**
 * Lay a cover over a plane: 16-bit values with 8 fraction bits, already multiplied by their
 * opacity, and the opacities of 255.
 */
export function coverPlane(
	values: usize,
	alphas: usize,
	target: usize,
	targetStride: i32,
	width: i32,
	height: i32
): void {
	coverPlaneStrided(values, alphas, width, target, targetStride, width, height);
}

/** `coverPlane` with an explicit source row stride for clipped dirty-region compositing. */
export function coverPlaneStrided(
	values: usize,
	alphas: usize,
	sourceStride: i32,
	target: usize,
	targetStride: i32,
	width: i32,
	height: i32
): void {
	const opaque = i16x8.splat(255);
	const half = i32x4.splat(128);
	for (let y = 0; y < height; y++) {
		let x = 0;
		for (; x + 8 <= width; x += 8) {
			const cover = v128.load64_zero(alphas + x);
			if (!v128.any_true(cover)) continue;
			const rest = i16x8.sub(opaque, i16x8.extend_low_i8x16_u(cover));
			const to = v128.load8x8_u(target + x);
			const value = v128.load(values + (x << 1));
			let low = i32x4.add(
				i32x4.extmul_low_i16x8_u(to, rest),
				i32x4.add(i32x4.extend_low_i16x8_u(value), half)
			);
			let high = i32x4.add(
				i32x4.extmul_high_i16x8_u(to, rest),
				i32x4.add(i32x4.extend_high_i16x8_u(value), half)
			);
			low = i32x4.shr_u(i32x4.add(low, i32x4.shr_u(low, 8)), 8);
			high = i32x4.shr_u(i32x4.add(high, i32x4.shr_u(high, 8)), 8);
			const words = i16x8.narrow_i32x4_u(low, high);
			v128.store64_lane(target + x, i8x16.narrow_i16x8_u(words, words), 0);
		}
		for (; x < width; x++) {
			const alpha = load<u8>(alphas + x) as i32;
			if (alpha == 0) continue;
			const sum =
				(load<u8>(target + x) as i32) * (255 - alpha) +
				(load<u16>(values + (x << 1)) as i32) +
				128;
			store<u8>(target + x, (sum + (sum >> 8)) >> 8);
		}
		values += sourceStride << 1;
		alphas += sourceStride;
		target += targetStride;
	}
}

/**
 * Compare `cur` and `ref` 4:2:0 planes in 16x16 macroblock tiles (8x8 chroma).
 * Sets `dirty[mb] = 1` when any sample differs by more than `threshold` and copies only dirty
 * tiles into `ref` so `ref` tracks the last-drawn samples without drift.
 */
export function diffPlanes(
	curY: usize,
	curU: usize,
	curV: usize,
	refY: usize,
	refU: usize,
	refV: usize,
	width: i32,
	height: i32,
	threshold: i32,
	dirty: usize
): i32 {
	const mbW = (width + 15) >> 4;
	const mbH = (height + 15) >> 4;
	const cw = width >> 1;
	const ch = height >> 1;
	const thresh = i8x16.splat(threshold as i8);
	let dirtyCount = 0;

	for (let mbY = 0; mbY < mbH; mbY++) {
		const y0 = mbY << 4;
		const rows = min(16, height - y0);
		const cy0 = mbY << 3;
		const cRows = min(8, ch - cy0);
		const rowOffset = mbY * mbW;

		for (let mbX = 0; mbX < mbW; mbX++) {
			const x0 = mbX << 4;
			const cols = min(16, width - x0);
			const cx0 = mbX << 3;
			const cCols = min(8, cw - cx0);
			let changed = false;

			if (cols == 16) {
				let any = i8x16.splat(0);
				let a = curY + y0 * width + x0;
				let b = refY + y0 * width + x0;
				for (let r = 0; r < rows; r++, a += width, b += width) {
					const va = v128.load(a);
					const vb = v128.load(b);
					const diff = v128.or(i8x16.sub_sat_u(va, vb), i8x16.sub_sat_u(vb, va));
					any = v128.or(any, i8x16.sub_sat_u(diff, thresh));
				}
				if (v128.any_true(any)) {
					changed = true;
				} else {
					let cAny = i8x16.splat(0);
					let au = curU + cy0 * cw + cx0;
					let bu = refU + cy0 * cw + cx0;
					let av = curV + cy0 * cw + cx0;
					let bv = refV + cy0 * cw + cx0;
					for (let r = 0; r < cRows; r++, au += cw, bu += cw, av += cw, bv += cw) {
						const vau = v128.load64_zero(au);
						const vbu = v128.load64_zero(bu);
						const du = v128.or(i8x16.sub_sat_u(vau, vbu), i8x16.sub_sat_u(vbu, vau));
						const vav = v128.load64_zero(av);
						const vbv = v128.load64_zero(bv);
						const dv = v128.or(i8x16.sub_sat_u(vav, vbv), i8x16.sub_sat_u(vbv, vav));
						cAny = v128.or(cAny, i8x16.sub_sat_u(i8x16.max_u(du, dv), thresh));
					}
					changed = v128.any_true(cAny);
				}
			} else {
				for (let r = 0; r < rows && !changed; r++) {
					const a = curY + (y0 + r) * width + x0;
					const b = refY + (y0 + r) * width + x0;
					for (let c = 0; c < cols; c++) {
						const d = abs((load<u8>(a + c) as i32) - (load<u8>(b + c) as i32));
						if (d > threshold) {
							changed = true;
							break;
						}
					}
				}
				for (let r = 0; r < cRows && !changed; r++) {
					const off = (cy0 + r) * cw + cx0;
					for (let c = 0; c < cCols; c++) {
						const du = abs((load<u8>(curU + off + c) as i32) - (load<u8>(refU + off + c) as i32));
						const dv = abs((load<u8>(curV + off + c) as i32) - (load<u8>(refV + off + c) as i32));
						if (du > threshold || dv > threshold) {
							changed = true;
							break;
						}
					}
				}
			}

			if (changed) {
				store<u8>(dirty + rowOffset + mbX, 1);
				dirtyCount++;
				if (cols == 16) {
					let a = curY + y0 * width + x0;
					let b = refY + y0 * width + x0;
					for (let r = 0; r < rows; r++, a += width, b += width) v128.store(b, v128.load(a));
					let au = curU + cy0 * cw + cx0;
					let bu = refU + cy0 * cw + cx0;
					let av = curV + cy0 * cw + cx0;
					let bv = refV + cy0 * cw + cx0;
					for (let r = 0; r < cRows; r++, au += cw, bu += cw, av += cw, bv += cw) {
						store<u64>(bu, load<u64>(au));
						store<u64>(bv, load<u64>(av));
					}
				} else {
					for (let r = 0; r < rows; r++) {
						memory.copy(refY + (y0 + r) * width + x0, curY + (y0 + r) * width + x0, cols);
					}
					for (let r = 0; r < cRows; r++) {
						const off = (cy0 + r) * cw + cx0;
						memory.copy(refU + off, curU + off, cCols);
						memory.copy(refV + off, curV + off, cCols);
					}
				}
			} else {
				store<u8>(dirty + rowOffset + mbX, 0);
			}
		}
	}
	return dirtyCount;
}

/** One row of RGBA as limited range BT.709 luma. */
function lumaRow(source: usize, target: usize, width: i32): void {
	const low = v128.splat<i32>(0x00ff00ff);
	const redBlue = i32x4.splat((4064 << 16) | 11966);
	const green = i32x4.splat(40254);
	const offset = i32x4.splat((16 << 16) + 32768);
	for (let x = 0; x < width; x += 4) {
		const pixels = v128.load(source + (x << 2));
		const others = v128.and(pixels, low);
		const middle = v128.and(i32x4.shr_u(pixels, 8), i32x4.splat(255));
		const sum = i32x4.shr_u(
			i32x4.add(
				i32x4.add(i32x4.dot_i16x8_s(others, redBlue), i32x4.mul(middle, green)),
				offset
			),
			16
		);
		const words = i16x8.narrow_i32x4_u(sum, sum);
		const bytes = i8x16.narrow_i16x8_u(words, words);
		if (x + 4 <= width) {
			v128.store32_lane(target + x, bytes, 0);
			continue;
		}
		storeUpTo(target + x, bytes, width - x);
	}
}

/** Opaque RGBA as limited range BT.709 planes. Both sizes are even. */
export function convertPixels(
	source: usize,
	sourceStride: i32,
	luma: usize,
	u: usize,
	v: usize,
	width: i32,
	height: i32
): void {
	for (let y = 0; y < height; y += 2) {
		const below = source + sourceStride;
		lumaRow(source, luma, width);
		lumaRow(below, luma + width, width);
		for (let x = 0; x < width; x += 2) {
			const at = x << 2;
			let r = 0;
			let g = 0;
			let b = 0;
			for (let side = 0; side < 8; side += 4) {
				r += (load<u8>(source + at + side) as i32) + (load<u8>(below + at + side) as i32);
				g += (load<u8>(source + at + side, 1) as i32) + (load<u8>(below + at + side, 1) as i32);
				b += (load<u8>(source + at + side, 2) as i32) + (load<u8>(below + at + side, 2) as i32);
			}
			// Sums of four pixels.
			store<u8>(u + (x >> 1), (-6596 * r - 22188 * g + 28784 * b + (128 << 18) + (1 << 17)) >> 18);
			store<u8>(v + (x >> 1), (28784 * r - 26145 * g - 2639 * b + (128 << 18) + (1 << 17)) >> 18);
		}
		source += sourceStride << 1;
		luma += width << 1;
		u += width >> 1;
		v += width >> 1;
	}
}

/** Three values with 6 fraction bits, each changed by a share of itself and the others. */
// @ts-ignore: decorator
@inline
function mixed(
	value: v128,
	own: v128,
	first: v128,
	firstShare: v128,
	second: v128,
	secondShare: v128,
	offset: v128
): v128 {
	return i16x8.shr_s(
		i16x8.add_sat_s(
			i16x8.add_sat_s(i16x8.add_sat_s(value, i16x8.q15mulr_sat_s(value, own)), offset),
			i16x8.add_sat_s(
				i16x8.q15mulr_sat_s(first, firstShare),
				i16x8.q15mulr_sat_s(second, secondShare)
			)
		),
		ROW_BITS
	);
}

/**
 * Change the colours of planes in place by a matrix. `shares` holds eight 16-bit values: for luma
 * its own share, U's, V's and an offset with 6 fraction bits; then U's own and V's share of it,
 * and V's own and U's. Shares are of 2^15 and come on top of the value itself.
 * */
export function recolourPlanes(
	luma: usize,
	lumaStride: i32,
	u: usize,
	v: usize,
	stride: i32,
	width: i32,
	height: i32,
	shares: usize
): void {
	const own = v128.load16_splat(shares);
	const lumaU = v128.load16_splat(shares, 2);
	const lumaV = v128.load16_splat(shares, 4);
	const offset = i16x8.add(v128.load16_splat(shares, 6), i16x8.splat(ROW_ROUNDING));
	const ownU = v128.load16_splat(shares, 8);
	const fromV = v128.load16_splat(shares, 10);
	const ownV = v128.load16_splat(shares, 12);
	const fromU = v128.load16_splat(shares, 14);
	const middle = i16x8.splat(128);
	const rounding = i16x8.splat(ROW_ROUNDING);
	for (let y = 0; y < height; y += 2) {
		for (let x = 0; x < width; x += 16) {
			const count = width - x;
			const atU = u + (x >> 1);
			const atV = v + (x >> 1);
			const cb = i16x8.shl(i16x8.sub(v128.load8x8_u(atU), middle), ROW_BITS);
			const cr = i16x8.shl(i16x8.sub(v128.load8x8_u(atV), middle), ROW_BITS);
			const cbLow = v128.shuffle<i16>(cb, cb, 0, 0, 1, 1, 2, 2, 3, 3);
			const cbHigh = v128.shuffle<i16>(cb, cb, 4, 4, 5, 5, 6, 6, 7, 7);
			const crLow = v128.shuffle<i16>(cr, cr, 0, 0, 1, 1, 2, 2, 3, 3);
			const crHigh = v128.shuffle<i16>(cr, cr, 4, 4, 5, 5, 6, 6, 7, 7);
			for (let row = 0; row < 2; row++) {
				const at = luma + row * lumaStride + x;
				const values = v128.load(at);
				const low = i16x8.shl(i16x8.extend_low_i8x16_u(values), ROW_BITS);
				const high = i16x8.shl(i16x8.extend_high_i8x16_u(values), ROW_BITS);
				storeUpTo(
					at,
					i8x16.narrow_i16x8_u(
						mixed(low, own, cbLow, lumaU, crLow, lumaV, offset),
						mixed(high, own, cbHigh, lumaU, crHigh, lumaV, offset)
					),
					count
				);
			}
			const newU = i16x8.add(mixed(cb, ownU, cr, fromV, cr, i16x8.splat(0), rounding), middle);
			const newV = i16x8.add(mixed(cr, ownV, cb, fromU, cb, i16x8.splat(0), rounding), middle);
			storeUpTo(atU, i8x16.narrow_i16x8_u(newU, newU), min(count >> 1, 8));
			storeUpTo(atV, i8x16.narrow_i16x8_u(newV, newV), min(count >> 1, 8));
		}
		luma += lumaStride << 1;
		u += stride;
		v += stride;
	}
}

/**
 * Bilinear inverse-affine resample of one 8-bit plane for rotated stabilization.
 * Coordinates `uOrigin, vOrigin, duDx, dvDx, duDy, dvDy` are 16.16 signed fixed-point
 * source pixel positions. Uses scalar GPR address stepping + 8-wide i16x8 SIMD
 * bilinear interpolation (7-bit fractional weights, max 1 LSB vs float).
 */
export function resampleAffine(
	source: usize,
	sourceStride: i32,
	sourceWidth: i32,
	sourceHeight: i32,
	target: usize,
	targetStride: i32,
	width: i32,
	height: i32,
	uOrigin: i32,
	vOrigin: i32,
	duDx: i32,
	dvDx: i32,
	duDy: i32,
	dvDy: i32
): void {
	if (width <= 0 || height <= 0 || sourceWidth <= 0 || sourceHeight <= 0) return;
	const maxU = (sourceWidth - 1) << 16;
	const maxV = (sourceHeight - 1) << 16;
	const maxRow = sourceHeight - 1;
	const strideU = sourceStride as usize;
	const zero = i16x8.splat(0);
	const mask255 = i16x8.splat(255);
	const mask127_32 = i32x4.splat(127);
	const ones8 = i8x16.splat(1);
	const round7 = i16x8.splat(64);
	const spanX = width - 1;
	const fastSwizzle = duDx >= 0 && duDx <= 98304;
	const duOffLo = i32x4(0, duDx, duDx * 2, duDx * 3);
	const duOffHi = i32x4(duDx * 4, duDx * 5, duDx * 6, duDx * 7);
	const dvOffLo = i32x4(0, dvDx, dvDx * 2, dvDx * 3);
	const dvOffHi = i32x4(dvDx * 4, dvDx * 5, dvDx * 6, dvDx * 7);
	const dvStep7 = dvDx * 7;
	const duStep8 = duDx << 3;
	const dvStep8 = dvDx << 3;

	for (let y = 0; y < height; y++) {
		const uRow = uOrigin + y * duDy;
		const vRow = vOrigin + y * dvDy;
		const uEnd = uRow + spanX * duDx;
		const vEnd = vRow + spanX * dvDx;
		const interior =
			uRow >= 0 &&
			uEnd >= 0 &&
			uRow < maxU &&
			uEnd < maxU &&
			vRow >= 0 &&
			vEnd >= 0 &&
			vRow < maxV &&
			vEnd < maxV;

		let u = uRow;
		let v = vRow;
		let x = 0;

		if (interior) {
			for (; x + 8 <= width; x += 8) {
				const y0 = v >> 16;
				if (fastSwizzle && ((v + dvStep7) >> 16) == y0) {
					const baseX = u >> 16;
					const row0 = source + ((y0 * sourceStride + baseX) as usize);
					const r0 = v128.load(row0);
					const r1 = v128.load(row0 + strideU);

					const u0Rel = i32x4.splat(u - (baseX << 16));
					const uLo = i32x4.add(u0Rel, duOffLo);
					const uHi = i32x4.add(u0Rel, duOffHi);
					const idx16 = i16x8.narrow_i32x4_u(i32x4.shr_u(uLo, 16), i32x4.shr_u(uHi, 16));
					const idx0 = i8x16.narrow_i16x8_u(idx16, idx16);
					const idx1 = i8x16.add(idx0, ones8);

					const p00 = i16x8.extend_low_i8x16_u(i8x16.swizzle(r0, idx0));
					const p01 = i16x8.extend_low_i8x16_u(i8x16.swizzle(r0, idx1));
					const p10 = i16x8.extend_low_i8x16_u(i8x16.swizzle(r1, idx0));
					const p11 = i16x8.extend_low_i8x16_u(i8x16.swizzle(r1, idx1));

					const v0Rel = i32x4.splat(v - (y0 << 16));
					const vLo = i32x4.add(v0Rel, dvOffLo);
					const vHi = i32x4.add(v0Rel, dvOffHi);
					const fx = i16x8.narrow_i32x4_u(
						v128.and(i32x4.shr_u(uLo, 9), mask127_32),
						v128.and(i32x4.shr_u(uHi, 9), mask127_32)
					);
					const fy = i16x8.narrow_i32x4_u(
						v128.and(i32x4.shr_u(vLo, 9), mask127_32),
						v128.and(i32x4.shr_u(vHi, 9), mask127_32)
					);

					const top = i16x8.shr_s(
						i16x8.add(i16x8.add(i16x8.shl(p00, 7), i16x8.mul(i16x8.sub(p01, p00), fx)), round7),
						7
					);
					const bot = i16x8.shr_s(
						i16x8.add(i16x8.add(i16x8.shl(p10, 7), i16x8.mul(i16x8.sub(p11, p10), fx)), round7),
						7
					);
					const val = i16x8.shr_s(
						i16x8.add(i16x8.add(i16x8.shl(top, 7), i16x8.mul(i16x8.sub(bot, top), fy)), round7),
						7
					);
					v128.store64_lane(target + (x as usize), i8x16.narrow_i16x8_u(val, val), 0);
					u += duStep8;
					v += dvStep8;
					continue;
				}
				let topPairs = zero;
				let botPairs = zero;
				let fxVec = zero;
				let fyVec = zero;

				// Unrolled 8-pixel gather with zero SIMD-to-GPR stalls.
				let a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 0);
				botPairs = v128.load16_lane(a + strideU, botPairs, 0);
				fxVec = i16x8.replace_lane(fxVec, 0, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 0, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 1);
				botPairs = v128.load16_lane(a + strideU, botPairs, 1);
				fxVec = i16x8.replace_lane(fxVec, 1, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 1, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 2);
				botPairs = v128.load16_lane(a + strideU, botPairs, 2);
				fxVec = i16x8.replace_lane(fxVec, 2, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 2, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 3);
				botPairs = v128.load16_lane(a + strideU, botPairs, 3);
				fxVec = i16x8.replace_lane(fxVec, 3, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 3, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 4);
				botPairs = v128.load16_lane(a + strideU, botPairs, 4);
				fxVec = i16x8.replace_lane(fxVec, 4, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 4, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 5);
				botPairs = v128.load16_lane(a + strideU, botPairs, 5);
				fxVec = i16x8.replace_lane(fxVec, 5, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 5, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 6);
				botPairs = v128.load16_lane(a + strideU, botPairs, 6);
				fxVec = i16x8.replace_lane(fxVec, 6, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 6, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				a = source + (((v >> 16) * sourceStride + (u >> 16)) as usize);
				topPairs = v128.load16_lane(a, topPairs, 7);
				botPairs = v128.load16_lane(a + strideU, botPairs, 7);
				fxVec = i16x8.replace_lane(fxVec, 7, ((u >> 9) & 127) as i16);
				fyVec = i16x8.replace_lane(fyVec, 7, ((v >> 9) & 127) as i16);
				u += duDx;
				v += dvDx;

				const p00 = v128.and(topPairs, mask255);
				const p01 = i16x8.shr_u(topPairs, 8);
				const p10 = v128.and(botPairs, mask255);
				const p11 = i16x8.shr_u(botPairs, 8);

				const top = i16x8.shr_s(
					i16x8.add(i16x8.add(i16x8.shl(p00, 7), i16x8.mul(i16x8.sub(p01, p00), fxVec)), round7),
					7
				);
				const bot = i16x8.shr_s(
					i16x8.add(i16x8.add(i16x8.shl(p10, 7), i16x8.mul(i16x8.sub(p11, p10), fxVec)), round7),
					7
				);
				const val = i16x8.shr_s(
					i16x8.add(i16x8.add(i16x8.shl(top, 7), i16x8.mul(i16x8.sub(bot, top), fyVec)), round7),
					7
				);
				v128.store64_lane(target + (x as usize), i8x16.narrow_i16x8_u(val, val), 0);
			}
		}

		for (; x < width; x++) {
			let uc = u;
			let vc = v;
			if (uc < 0) uc = 0;
			else if (uc > maxU) uc = maxU;
			if (vc < 0) vc = 0;
			else if (vc > maxV) vc = maxV;
			const x0 = uc >> 16;
			const y0 = vc >> 16;
			const x1 = x0 < sourceWidth - 1 ? x0 + 1 : x0;
			const y1 = y0 < maxRow ? y0 + 1 : y0;
			const fx = (uc >> 8) & 255;
			const fy = (vc >> 8) & 255;
			const r0 = source + ((y0 * sourceStride) as usize);
			const r1 = source + ((y1 * sourceStride) as usize);
			const p00 = load<u8>(r0 + (x0 as usize)) as i32;
			const p01 = load<u8>(r0 + (x1 as usize)) as i32;
			const p10 = load<u8>(r1 + (x0 as usize)) as i32;
			const p11 = load<u8>(r1 + (x1 as usize)) as i32;
			const top = (p00 << 8) + (p01 - p00) * fx;
			const bot = (p10 << 8) + (p11 - p10) * fx;
			store<u8>(target + (x as usize), (((top << 8) + (bot - top) * fy + 32768) >> 16) as u8);
			u += duDx;
			v += dvDx;
		}
		target += targetStride;
	}
}

/**
 * 3-pass separable box blur over a rectangular region of an 8-bit plane.
 * `scratch` holds `2 * width * height + width * 4 + 32` bytes.
 * When `ellipse != 0`, only pixels inside the inscribed ellipse are written back.
 */
export function boxBlurRegion(
	plane: usize,
	stride: i32,
	x0: i32,
	y0: i32,
	width: i32,
	height: i32,
	radius: i32,
	ellipse: i32,
	scratch: usize
): void {
	if (width <= 1 || height <= 1 || radius <= 0) return;
	const size = width * height;
	const bufA = scratch;
	const bufB = scratch + (((size + 15) & ~15) as usize);
	const colSums = bufB + (((size + 15) & ~15) as usize);

	// Copy region tightly into bufA.
	for (let y = 0; y < height; y++) {
		memory.copy(bufA + ((y * width) as usize), plane + (((y0 + y) * stride + x0) as usize), width);
	}

	const rx = radius < width - 1 ? radius : width - 1;
	const ry = radius < height - 1 ? radius : height - 1;
	const spanX: u64 = ((rx << 1) + 1) as u64;
	const invX64: u64 = (((1 as u64) << 24) + (spanX >> 1)) / spanX;
	const half24: u64 = (1 as u64) << 23;
	const invY: f32 = (1.0 as f32) / (((ry << 1) + 1) as f32);
	const invYVec = f32x4.splat(invY);
	const rx1 = rx + 1;
	const ry1 = ry + 1;
	const lastX = width - 1;
	const lastY = height - 1;
	const innerStart = rx + 1;
	const innerEnd = width - rx1;

	for (let pass = 0; pass < 3; pass++) {
		// Horizontal pass: bufA -> bufB using integer fixed-point mul and branchless interior.
		for (let y = 0; y < height; y++) {
			const srcRow = bufA + ((y * width) as usize);
			const dstRow = bufB + ((y * width) as usize);
			const firstPx = load<u8>(srcRow) as i32;
			const lastPx = load<u8>(srcRow + (lastX as usize)) as i32;
			let sum: i32 = firstPx * rx1;
			for (let k = 1; k <= rx; k++) {
				sum += load<u8>(srcRow + ((k < lastX ? k : lastX) as usize)) as i32;
			}
			if (innerStart < innerEnd) {
				let x = 0;
				for (; x < innerStart; x++) {
					store<u8>(dstRow + (x as usize), (((sum as u64) * invX64 + half24) >> 24) as u8);
					sum += (load<u8>(srcRow + ((x + rx1) as usize)) as i32) - firstPx;
				}
				for (; x < innerEnd; x++) {
					store<u8>(dstRow + (x as usize), (((sum as u64) * invX64 + half24) >> 24) as u8);
					sum +=
						(load<u8>(srcRow + ((x + rx1) as usize)) as i32) -
						(load<u8>(srcRow + ((x - rx) as usize)) as i32);
				}
				for (; x < width; x++) {
					store<u8>(dstRow + (x as usize), (((sum as u64) * invX64 + half24) >> 24) as u8);
					sum += lastPx - (load<u8>(srcRow + ((x - rx) as usize)) as i32);
				}
			} else {
				for (let x = 0; x < width; x++) {
					store<u8>(dstRow + (x as usize), (((sum as u64) * invX64 + half24) >> 24) as u8);
					const rem = x - rx;
					const add = x + rx1;
					const addIdx: i32 = add < lastX ? add : lastX;
					const remIdx: i32 = rem > 0 ? rem : 0;
					sum +=
						(load<u8>(srcRow + (addIdx as usize)) as i32) -
						(load<u8>(srcRow + (remIdx as usize)) as i32);
				}
			}
		}

		// Vertical pass: bufB -> bufA, row-major with 8-wide SIMD column-sum accumulators.
		const firstRow = bufB;
		const ry1Vec = i32x4.splat(ry1);
		let xi = 0;
		for (; xi + 8 <= width; xi += 8) {
			const px16 = v128.load8x8_u(firstRow + (xi as usize));
			v128.store(colSums + ((xi << 2) as usize), i32x4.mul(i32x4.extend_low_i16x8_u(px16), ry1Vec));
			v128.store(
				colSums + (((xi + 4) << 2) as usize),
				i32x4.mul(i32x4.extend_high_i16x8_u(px16), ry1Vec)
			);
		}
		for (; xi < width; xi++) {
			store<i32>(colSums + ((xi << 2) as usize), (load<u8>(firstRow + (xi as usize)) as i32) * ry1);
		}
		for (let k = 1; k <= ry; k++) {
			const addRow = bufB + (((k < lastY ? k : lastY) * width) as usize);
			let x = 0;
			for (; x + 8 <= width; x += 8) {
				const a0 = colSums + ((x << 2) as usize);
				const px16 = v128.load8x8_u(addRow + (x as usize));
				v128.store(a0, i32x4.add(v128.load(a0), i32x4.extend_low_i16x8_u(px16)));
				v128.store(a0, i32x4.add(v128.load(a0, 16), i32x4.extend_high_i16x8_u(px16)), 16);
			}
			for (; x < width; x++) {
				const a = colSums + ((x << 2) as usize);
				store<i32>(a, load<i32>(a) + (load<u8>(addRow + (x as usize)) as i32));
			}
		}

		for (let y = 0; y < height; y++) {
			const dstRow = bufA + ((y * width) as usize);
			const remY = y - ry;
			const addY = y + ry1;
			const remYIdx: i32 = remY > 0 ? remY : 0;
			const addYIdx: i32 = addY < lastY ? addY : lastY;
			const remRow = bufB + ((remYIdx * width) as usize);
			const addRow = bufB + ((addYIdx * width) as usize);
			let x = 0;
			for (; x + 8 <= width; x += 8) {
				const sumAddr = colSums + ((x << 2) as usize);
				const s0 = v128.load(sumAddr);
				const s1 = v128.load(sumAddr, 16);
				const o0 = i32x4.trunc_sat_f32x4_u(f32x4.nearest(f32x4.mul(f32x4.convert_i32x4_s(s0), invYVec)));
				const o1 = i32x4.trunc_sat_f32x4_u(f32x4.nearest(f32x4.mul(f32x4.convert_i32x4_s(s1), invYVec)));
				const words = i16x8.narrow_i32x4_u(o0, o1);
				v128.store64_lane(dstRow + (x as usize), i8x16.narrow_i16x8_u(words, words), 0);

				const add16 = v128.load8x8_u(addRow + (x as usize));
				const rem16 = v128.load8x8_u(remRow + (x as usize));
				v128.store(sumAddr, i32x4.sub(i32x4.add(s0, i32x4.extend_low_i16x8_u(add16)), i32x4.extend_low_i16x8_u(rem16)));
				v128.store(
					sumAddr,
					i32x4.sub(i32x4.add(s1, i32x4.extend_high_i16x8_u(add16)), i32x4.extend_high_i16x8_u(rem16)),
					16
				);
			}
			for (; x < width; x++) {
				const sumAddr = colSums + ((x << 2) as usize);
				const s = load<i32>(sumAddr);
				store<u8>(dstRow + (x as usize), Mathf.round((s as f32) * invY) as u8);
				store<i32>(
					sumAddr,
					s + (load<u8>(addRow + (x as usize)) as i32) - (load<u8>(remRow + (x as usize)) as i32)
				);
			}
		}
	}

	// Write blurred region back to plane (masked by ellipse when requested).
	if (ellipse == 0) {
		for (let y = 0; y < height; y++) {
			memory.copy(plane + (((y0 + y) * stride + x0) as usize), bufA + ((y * width) as usize), width);
		}
		return;
	}
	const rxF: f32 = (width as f32) * 0.5;
	const ryF: f32 = (height as f32) * 0.5;
	const invRx: f32 = 1.0 / (rxF > 0.5 ? rxF : 0.5);
	const invRy: f32 = 1.0 / (ryF > 0.5 ? ryF : 0.5);
	for (let y = 0; y < height; y++) {
		const dy = ((y as f32) + 0.5 - ryF) * invRy;
		const dy2 = dy * dy;
		if (dy2 > 1.0) continue;
		const dstRow = plane + (((y0 + y) * stride + x0) as usize);
		const srcRow = bufA + ((y * width) as usize);
		for (let x = 0; x < width; x++) {
			const dx = ((x as f32) + 0.5 - rxF) * invRx;
			if (dx * dx + dy2 <= 1.0) store<u8>(dstRow + (x as usize), load<u8>(srcRow + (x as usize)));
		}
	}
}

/** Block-mean mosaic redaction over a rectangular or elliptical region of an 8-bit plane. */
export function pixelateRegion(
	plane: usize,
	stride: i32,
	x0: i32,
	y0: i32,
	width: i32,
	height: i32,
	block: i32,
	ellipse: i32
): void {
	if (width <= 0 || height <= 0 || block <= 1) return;
	const rxF: f32 = (width as f32) * 0.5;
	const ryF: f32 = (height as f32) * 0.5;
	const invRx: f32 = 1.0 / (rxF > 0.5 ? rxF : 0.5);
	const invRy: f32 = 1.0 / (ryF > 0.5 ? ryF : 0.5);

	for (let by = 0; by < height; by += block) {
		const maxY = by + block < height ? by + block : height;
		for (let bx = 0; bx < width; bx += block) {
			const maxX = bx + block < width ? bx + block : width;
			let sum: i32 = 0;
			const bw = maxX - bx;
			const bh = maxY - by;
			for (let y = by; y < maxY; y++) {
				const row = plane + (((y0 + y) * stride + x0 + bx) as usize);
				let x = 0;
				for (; x + 16 <= bw; x += 16) {
					const v = i16x8.extadd_pairwise_i8x16_u(v128.load(row + (x as usize)));
					const w = i32x4.extadd_pairwise_i16x8_u(v);
					sum +=
						i32x4.extract_lane(w, 0) +
						i32x4.extract_lane(w, 1) +
						i32x4.extract_lane(w, 2) +
						i32x4.extract_lane(w, 3);
				}
				for (; x < bw; x++) sum += load<u8>(row + (x as usize)) as i32;
			}
			const count = bw * bh;
			const mean = ((sum + (count >> 1)) / count) as u8;
			if (ellipse == 0) {
				for (let y = by; y < maxY; y++) {
					memory.fill(plane + (((y0 + y) * stride + x0 + bx) as usize), mean, bw);
				}
			} else {
				for (let y = by; y < maxY; y++) {
					const dy = ((y as f32) + 0.5 - ryF) * invRy;
					const dy2 = dy * dy;
					if (dy2 > 1.0) continue;
					const row = plane + (((y0 + y) * stride + x0) as usize);
					for (let x = bx; x < maxX; x++) {
						const dx = ((x as f32) + 0.5 - rxF) * invRx;
						if (dx * dx + dy2 <= 1.0) store<u8>(row + (x as usize), mean);
					}
				}
			}
		}
	}
}

/**
 * Find the tight bounding box of non-zero bytes in an 8-bit alpha plane using SIMD.
 * Writes [minX, minY, maxX, maxY] (exclusive max) as four i32s to `outRect`.
 * Returns 1 if any non-zero alpha exists, 0 if completely transparent.
 */
export function alphaBounds8(
	alpha: usize,
	stride: i32,
	width: i32,
	height: i32,
	outRect: usize
): i32 {
	let minX = width;
	let maxX = -1;
	let minY = -1;
	let maxY = -1;
	for (let y = 0; y < height; y++) {
		const row = alpha + (<usize>y * <usize>stride);
		let x = 0;
		for (; x + 16 <= width; x += 16) {
			if (v128.any_true(v128.load(row + <usize>x))) break;
		}
		while (x < width && load<u8>(row + <usize>x) == 0) x++;
		if (x == width) continue;
		if (minY < 0) minY = y;
		maxY = y + 1;
		if (x < minX) minX = x;

		let rx = width;
		while (rx - 16 >= x) {
			if (v128.any_true(v128.load(row + <usize>(rx - 16)))) break;
			rx -= 16;
		}
		while (rx > x && load<u8>(row + <usize>(rx - 1)) == 0) rx--;
		if (rx > maxX) maxX = rx;
	}
	if (minY < 0) return 0;
	store<i32>(outRect, minX, 0);
	store<i32>(outRect, minY, 4);
	store<i32>(outRect, maxX, 8);
	store<i32>(outRect, maxY, 12);
	return 1;
}

/**
 * Find the tight bounding box of non-zero 16-bit samples in a 10/12-bit alpha plane using SIMD.
 * Writes [minX, minY, maxX, maxY] (exclusive max) as four i32s to `outRect`.
 * Returns 1 if any non-zero alpha exists, 0 if completely transparent.
 */
export function alphaBounds16(
	alpha: usize,
	strideBytes: i32,
	width: i32,
	height: i32,
	outRect: usize
): i32 {
	let minX = width;
	let maxX = -1;
	let minY = -1;
	let maxY = -1;
	for (let y = 0; y < height; y++) {
		const row = alpha + (<usize>y * <usize>strideBytes);
		let x = 0;
		for (; x + 8 <= width; x += 8) {
			if (v128.any_true(v128.load(row + (<usize>x << 1)))) break;
		}
		while (x < width && load<u16>(row + (<usize>x << 1)) == 0) x++;
		if (x == width) continue;
		if (minY < 0) minY = y;
		maxY = y + 1;
		if (x < minX) minX = x;

		let rx = width;
		while (rx - 8 >= x) {
			if (v128.any_true(v128.load(row + (<usize>(rx - 8) << 1)))) break;
			rx -= 8;
		}
		while (rx > x && load<u16>(row + (<usize>(rx - 1) << 1)) == 0) rx--;
		if (rx > maxX) maxX = rx;
	}
	if (minY < 0) return 0;
	store<i32>(outRect, minX, 0);
	store<i32>(outRect, minY, 4);
	store<i32>(outRect, maxX, 8);
	store<i32>(outRect, maxY, 12);
	return 1;
}

/** Convert 8/10/12-bit 4:4:4+alpha active region to 8-bit 4:2:0+alpha with alpha-weighted chroma. */
export function convertI444AToI420A(
	srcY: usize,
	srcU: usize,
	srcV: usize,
	srcA: usize,
	srcStrideBytes: i32,
	dstY: usize,
	dstU: usize,
	dstV: usize,
	dstA: usize,
	dstChromaA: usize,
	dstYStride: i32,
	dstCStride: i32,
	width: i32,
	height: i32,
	bitDepth: i32
): void {
	const halfW = width >> 1;
	const halfH = height >> 1;
	const srcStrideU = srcStrideBytes as usize;
	const dstYStrideU = dstYStride as usize;
	const dstCStrideU = dstCStride as usize;
	if (bitDepth == 8) {
		for (let by = 0; by < halfH; by++) {
			const sy0 = srcY + <usize>(by << 1) * srcStrideU;
			const sy1 = sy0 + srcStrideU;
			const su0 = srcU + <usize>(by << 1) * srcStrideU;
			const su1 = su0 + srcStrideU;
			const sv0 = srcV + <usize>(by << 1) * srcStrideU;
			const sv1 = sv0 + srcStrideU;
			const sa0 = srcA + <usize>(by << 1) * srcStrideU;
			const sa1 = sa0 + srcStrideU;
			const dy0 = dstY + <usize>(by << 1) * dstYStrideU;
			const dy1 = dy0 + dstYStrideU;
			const da0 = dstA + <usize>(by << 1) * dstYStrideU;
			const da1 = da0 + dstYStrideU;
			const du = dstU + <usize>by * dstCStrideU;
			const dv = dstV + <usize>by * dstCStrideU;
			const dca = dstChromaA + <usize>by * dstCStrideU;
			for (let bx = 0; bx < halfW; bx++) {
				const lx = <usize>(bx << 1);
				const a00 = load<u8>(sa0 + lx, 0) as i32;
				const a01 = load<u8>(sa0 + lx, 1) as i32;
				const a10 = load<u8>(sa1 + lx, 0) as i32;
				const a11 = load<u8>(sa1 + lx, 1) as i32;
				const sumA = a00 + a01 + a10 + a11;
				if (sumA == 0) {
					store<u16>(da0 + lx, 0);
					store<u16>(da1 + lx, 0);
					store<u8>(dca + <usize>bx, 0);
					store<u16>(dy0 + lx, 0x1010);
					store<u16>(dy1 + lx, 0x1010);
					store<u8>(du + <usize>bx, 128);
					store<u8>(dv + <usize>bx, 128);
					continue;
				}
				store<u8>(da0 + lx, a00 as u8, 0);
				store<u8>(da0 + lx, a01 as u8, 1);
				store<u8>(da1 + lx, a10 as u8, 0);
				store<u8>(da1 + lx, a11 as u8, 1);
				store<u8>(dca + <usize>bx, ((sumA + 2) >> 2) as u8);
				store<u16>(dy0 + lx, load<u16>(sy0 + lx));
				store<u16>(dy1 + lx, load<u16>(sy1 + lx));
				const halfSum = sumA >> 1;
				const uSum =
					a00 * (load<u8>(su0 + lx, 0) as i32) +
					a01 * (load<u8>(su0 + lx, 1) as i32) +
					a10 * (load<u8>(su1 + lx, 0) as i32) +
					a11 * (load<u8>(su1 + lx, 1) as i32);
				const vSum =
					a00 * (load<u8>(sv0 + lx, 0) as i32) +
					a01 * (load<u8>(sv0 + lx, 1) as i32) +
					a10 * (load<u8>(sv1 + lx, 0) as i32) +
					a11 * (load<u8>(sv1 + lx, 1) as i32);
				store<u8>(du + <usize>bx, ((uSum + halfSum) / sumA) as u8);
				store<u8>(dv + <usize>bx, ((vSum + halfSum) / sumA) as u8);
			}
		}
		return;
	}

	const cShift = bitDepth - 8;
	const cRound = 1 << (cShift - 1);
	const aRound = 1 << (bitDepth - 1);
	for (let by = 0; by < halfH; by++) {
		const sy0 = srcY + <usize>(by << 1) * srcStrideU;
		const sy1 = sy0 + srcStrideU;
		const su0 = srcU + <usize>(by << 1) * srcStrideU;
		const su1 = su0 + srcStrideU;
		const sv0 = srcV + <usize>(by << 1) * srcStrideU;
		const sv1 = sv0 + srcStrideU;
		const sa0 = srcA + <usize>(by << 1) * srcStrideU;
		const sa1 = sa0 + srcStrideU;
		const dy0 = dstY + <usize>(by << 1) * dstYStrideU;
		const dy1 = dy0 + dstYStrideU;
		const da0 = dstA + <usize>(by << 1) * dstYStrideU;
		const da1 = da0 + dstYStrideU;
		const du = dstU + <usize>by * dstCStrideU;
		const dv = dstV + <usize>by * dstCStrideU;
		const dca = dstChromaA + <usize>by * dstCStrideU;
		for (let bx = 0; bx < halfW; bx++) {
			const sx = <usize>(bx << 2);
			const lx = <usize>(bx << 1);
			const r0 = load<u32>(sa0 + sx);
			const r1 = load<u32>(sa1 + sx);
			if ((r0 | r1) == 0) {
				store<u16>(da0 + lx, 0);
				store<u16>(da1 + lx, 0);
				store<u8>(dca + <usize>bx, 0);
				store<u16>(dy0 + lx, 0x1010);
				store<u16>(dy1 + lx, 0x1010);
				store<u8>(du + <usize>bx, 128);
				store<u8>(dv + <usize>bx, 128);
				continue;
			}
			let a00 = (((r0 & 0xffff) as i32) * 255 + aRound) >> bitDepth;
			let a01 = ((((r0 >> 16) & 0xffff) as i32) * 255 + aRound) >> bitDepth;
			let a10 = (((r1 & 0xffff) as i32) * 255 + aRound) >> bitDepth;
			let a11 = ((((r1 >> 16) & 0xffff) as i32) * 255 + aRound) >> bitDepth;
			if (a00 > 255) a00 = 255;
			if (a01 > 255) a01 = 255;
			if (a10 > 255) a10 = 255;
			if (a11 > 255) a11 = 255;
			const sumA = a00 + a01 + a10 + a11;
			store<u8>(da0 + lx, a00 as u8, 0);
			store<u8>(da0 + lx, a01 as u8, 1);
			store<u8>(da1 + lx, a10 as u8, 0);
			store<u8>(da1 + lx, a11 as u8, 1);
			store<u8>(dca + <usize>bx, ((sumA + 2) >> 2) as u8);
			let y00 = ((load<u16>(sy0 + sx, 0) as i32) + cRound) >> cShift;
			let y01 = ((load<u16>(sy0 + sx, 2) as i32) + cRound) >> cShift;
			let y10 = ((load<u16>(sy1 + sx, 0) as i32) + cRound) >> cShift;
			let y11 = ((load<u16>(sy1 + sx, 2) as i32) + cRound) >> cShift;
			store<u8>(dy0 + lx, (y00 > 255 ? 255 : y00) as u8, 0);
			store<u8>(dy0 + lx, (y01 > 255 ? 255 : y01) as u8, 1);
			store<u8>(dy1 + lx, (y10 > 255 ? 255 : y10) as u8, 0);
			store<u8>(dy1 + lx, (y11 > 255 ? 255 : y11) as u8, 1);
			if (sumA == 0) {
				store<u8>(du + <usize>bx, 128);
				store<u8>(dv + <usize>bx, 128);
				continue;
			}
			let u00 = ((load<u16>(su0 + sx, 0) as i32) + cRound) >> cShift;
			let u01 = ((load<u16>(su0 + sx, 2) as i32) + cRound) >> cShift;
			let u10 = ((load<u16>(su1 + sx, 0) as i32) + cRound) >> cShift;
			let u11 = ((load<u16>(su1 + sx, 2) as i32) + cRound) >> cShift;
			if (u00 > 255) u00 = 255;
			if (u01 > 255) u01 = 255;
			if (u10 > 255) u10 = 255;
			if (u11 > 255) u11 = 255;
			let v00 = ((load<u16>(sv0 + sx, 0) as i32) + cRound) >> cShift;
			let v01 = ((load<u16>(sv0 + sx, 2) as i32) + cRound) >> cShift;
			let v10 = ((load<u16>(sv1 + sx, 0) as i32) + cRound) >> cShift;
			let v11 = ((load<u16>(sv1 + sx, 2) as i32) + cRound) >> cShift;
			if (v00 > 255) v00 = 255;
			if (v01 > 255) v01 = 255;
			if (v10 > 255) v10 = 255;
			if (v11 > 255) v11 = 255;
			const halfSum = sumA >> 1;
			store<u8>(
				du + <usize>bx,
				((a00 * u00 + a01 * u01 + a10 * u10 + a11 * u11 + halfSum) / sumA) as u8
			);
			store<u8>(
				dv + <usize>bx,
				((a00 * v00 + a01 * v01 + a10 * v10 + a11 * v11 + halfSum) / sumA) as u8
			);
		}
	}
}

/** Multiply two 8-bit masks (0..255): dst = round(a * b / 255). */
export function mulMasks(
	a: usize,
	aStride: i32,
	b: usize,
	bStride: i32,
	dst: usize,
	dstStride: i32,
	width: i32,
	height: i32
): void {
	for (let y = 0; y < height; y++) {
		let x = 0;
		for (; x + 16 <= width; x += 16) {
			const va = v128.load(a + <usize>x);
			const vb = v128.load(b + <usize>x);
			const lo = by255(i16x8.mul(i16x8.extend_low_i8x16_u(va), i16x8.extend_low_i8x16_u(vb)));
			const hi = by255(i16x8.mul(i16x8.extend_high_i8x16_u(va), i16x8.extend_high_i8x16_u(vb)));
			v128.store(dst + <usize>x, i8x16.narrow_i16x8_u(lo, hi));
		}
		for (; x < width; x++) {
			const prod = (load<u8>(a + <usize>x) as i32) * (load<u8>(b + <usize>x) as i32) + 128;
			store<u8>(dst + <usize>x, ((prod + (prod >> 8)) >> 8) as u8);
		}
		a += <usize>aStride;
		b += <usize>bStride;
		dst += <usize>dstStride;
	}
}

/** Filter one horizontal row of premultiplied (val*alpha) and alpha into 32-bit pairs (2 frac bits). */
function filterPremulRow(
	source: usize,
	srcAlpha: usize,
	dstP: usize,
	dstA: usize,
	starts: usize,
	weights: usize,
	taps: i32,
	width: i32
): void {
	const half = 1 << 11;
	for (let x = 0; x < width; x++) {
		const start = load<i32>(starts + (<usize>x << 2));
		const wBase = weights + (<usize>(x * taps) << 1);
		let sumP: i32 = 0;
		let sumA: i32 = 0;
		for (let t = 0; t < taps; t++) {
			const w = load<i16>(wBase + (<usize>t << 1)) as i32;
			if (w == 0) continue;
			const idx = <usize>(start + t);
			const a = load<u8>(srcAlpha + idx) as i32;
			if (a == 0) continue;
			sumA += a * w;
			sumP += (load<u8>(source + idx) as i32) * a * w;
		}
		store<i32>(dstP + (<usize>x << 2), (sumP + half) >> 12);
		store<i32>(dstA + (<usize>x << 2), (sumA + half) >> 12);
	}
}

/** Widen one row without horizontal filtering into 32-bit premul + alpha (2 frac bits). */
function widenPremulRow(
	source: usize,
	srcAlpha: usize,
	dstP: usize,
	dstA: usize,
	width: i32
): void {
	for (let x = 0; x < width; x++) {
		const a = load<u8>(srcAlpha + <usize>x) as i32;
		store<i32>(dstA + (<usize>x << 2), a << 2);
		store<i32>(dstP + (<usize>x << 2), a == 0 ? 0 : ((load<u8>(source + <usize>x) as i32) * a) << 2);
	}
}

/**
 * Separable premultiplied resample of an 8-bit plane and its 8-bit alpha plane.
 * Avoids dark halos along transparent edges. Writes unpremultiplied values to `dstVal`
 * and resampled alpha to `dstAlpha` (when `dstAlpha != 0`).
 * `scratch` holds `rowTaps * (width * 8 + 32) + rowTaps * 12 + 32` bytes.
 */
export function resamplePremul(
	source: usize,
	srcAlpha: usize,
	srcStride: i32,
	srcHeight: i32,
	dstVal: usize,
	dstAlpha: usize,
	dstStride: i32,
	width: i32,
	height: i32,
	columnStarts: usize,
	columnWeights: usize,
	columnTaps: i32,
	rowStarts: usize,
	rowWeights: usize,
	rowTaps: i32,
	scratch: usize
): void {
	const held = scratch;
	const orderP = scratch + (<usize>rowTaps << 2);
	const orderA = orderP + (<usize>rowTaps << 2);
	const rows = scratch + ((((<usize>rowTaps * 12) + 15) & ~15) as usize);
	const rowInts = (width + 3) & ~3;
	const slotBytes = (<usize>rowInts << 3);
	const aOffset = (<usize>rowInts << 2);
	for (let slot = 0; slot < rowTaps; slot++) store<i32>(held + (<usize>slot << 2), -1);

	for (let y = 0; y < height; y++) {
		const first = load<i32>(rowStarts + (<usize>y << 2));
		for (let tap = 0; tap < rowTaps; tap++) {
			let row = first + tap;
			row = row < 0 ? 0 : row >= srcHeight ? srcHeight - 1 : row;
			const slot = row % rowTaps;
			const slotBase = rows + <usize>slot * slotBytes;
			const rowP = slotBase;
			const rowA = slotBase + aOffset;
			if (load<i32>(held + (<usize>slot << 2)) != row) {
				const off = <usize>row * <usize>srcStride;
				if (columnStarts) {
					filterPremulRow(
						source + off,
						srcAlpha + off,
						rowP,
						rowA,
						columnStarts,
						columnWeights,
						columnTaps,
						width
					);
				} else {
					widenPremulRow(source + off, srcAlpha + off, rowP, rowA, width);
				}
				store<i32>(held + (<usize>slot << 2), row);
			}
			store<i32>(orderP + (<usize>tap << 2), rowP as i32);
			store<i32>(orderA + (<usize>tap << 2), rowA as i32);
		}
		const rwBase = rowWeights + (<usize>(y * rowTaps) << 1);
		for (let x = 0; x < width; x++) {
			let vp: i64 = 0;
			let va: i32 = 0;
			const xOff = <usize>x << 2;
			for (let tap = 0; tap < rowTaps; tap++) {
				const w = load<i16>(rwBase + (<usize>tap << 1)) as i32;
				if (w == 0) continue;
				const pa = (load<i32>(orderA + (<usize>tap << 2)) as usize) + xOff;
				const a = load<i32>(pa);
				if (a == 0) continue;
				va += a * w;
				const pp = (load<i32>(orderP + (<usize>tap << 2)) as usize) + xOff;
				vp += (<i64>load<i32>(pp)) * (<i64>w);
			}
			let aOut = va <= 0 ? 0 : (va + 65536) >> 17;
			if (aOut > 255) aOut = 255;
			if (dstAlpha != 0) store<u8>(dstAlpha + <usize>x, aOut as u8);
			if (aOut == 0 || va <= 0) {
				store<u8>(dstVal + <usize>x, 0);
			} else {
				let vOut = ((vp + ((<i64>va) >> 1)) / (<i64>va)) as i32;
				if (vOut < 0) vOut = 0;
				else if (vOut > 255) vOut = 255;
				store<u8>(dstVal + <usize>x, vOut as u8);
			}
		}
		dstVal += <usize>dstStride;
		if (dstAlpha != 0) dstAlpha += <usize>dstStride;
	}
}
