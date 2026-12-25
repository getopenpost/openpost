/**
 * Loops over 8-bit planes for the in-memory compositor. See ../kernel.ts for the TypeScript side.
 *
 * Addresses are bytes in the imported memory. Loads may read up to 32 bytes past the end of a row,
 * so rows need that much padding after them.
 */

export { applyLook, bakeLattice } from './look';
export { applyHdrLook10, applyHdrLook8, bakeHdrLattice, bt709I420ToRgba, halvePlane16 } from './hdr';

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
