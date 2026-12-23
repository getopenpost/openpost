/**
 * Dequantisation with flat scaling lists and the inverse transforms (8.5). Levels come in scan
 * order, and the residual is added to the prediction that is already in the destination.
 */

/** Dequantisation factors of a 4x4 block for QP 0 to 5: even positions, odd positions, the rest. */
const NORM_4X4: usize = memory.data<u8>([
	10, 16, 13, 11, 18, 14, 13, 20, 16, 14, 23, 18, 16, 25, 20, 18, 29, 23
]);
/** As above for the six position classes of an 8x8 block. */
const NORM_8X8: usize = memory.data<u8>([
	20, 18, 32, 19, 25, 24, 22, 19, 35, 21, 28, 26, 26, 23, 42, 24, 33, 31, 28, 25, 45, 26, 35, 33,
	32, 28, 51, 30, 40, 38, 36, 32, 58, 34, 46, 43
]);
/** Raster position (x + 8 * y) of each scan position of an 8x8 block. */
const ZIGZAG_8X8: usize = memory.data<u8>([
	0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
	13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
	45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
]);
/** By x & 3 + 4 * (y & 3): the class of a position in an 8x8 block. */
const CLASS_8X8: usize = memory.data<u8>([0, 3, 4, 3, 3, 1, 5, 1, 4, 5, 2, 5, 3, 1, 5, 1]);

/** Precomputed per-QP 4x4 scales (no division per block) and zigzag-ordered 8x8 norms. */
export const SCALE_EVEN: usize = memory.data(52 * 4, 16);
export const SCALE_C02: usize = memory.data(52 * 4, 16);
export const SCALE_C13: usize = memory.data(52 * 4, 16);
const NORM_8X8_ZZ: usize = memory.data(6 * 64, 16);
const COL_POS_8X8_ZZ: usize = memory.data(64, 16);
export const QP_DIV6: usize = memory.data(52, 16);
export const QP_MOD6: usize = memory.data(52, 16);

export function buildTransformTables(): void {
	for (let qp = 0; qp < 52; qp++) {
		const rem = qp % 6;
		const shift = qp / 6;
		store<u8>(QP_MOD6 + qp, <u8>rem);
		store<u8>(QP_DIV6 + qp, <u8>shift);
		const even = <i32>load<u8>(NORM_4X4 + rem * 3) << shift;
		const odd = <i32>load<u8>(NORM_4X4 + rem * 3 + 1) << shift;
		const mixed = <i32>load<u8>(NORM_4X4 + rem * 3 + 2) << shift;
		store<i32>(SCALE_EVEN + (qp << 2), even);
		store<i32>(SCALE_C02 + (qp << 2), (even & 0xffff) | (mixed << 16));
		store<i32>(SCALE_C13 + (qp << 2), (mixed & 0xffff) | (odd << 16));
	}
	for (let i = 0; i < 64; i++) {
		const raster = <i32>load<u8>(ZIGZAG_8X8 + i);
		const x = raster & 7;
		const y = raster >> 3;
		store<u8>(COL_POS_8X8_ZZ + i, <u8>(x * 8 + y));
		const cls = <i32>load<u8>(CLASS_8X8 + (x & 3) + ((y & 3) << 2));
		for (let rem = 0; rem < 6; rem++) {
			store<u8>(NORM_8X8_ZZ + rem * 64 + i, load<u8>(NORM_8X8 + rem * 6 + cls));
		}
	}
}

// @ts-ignore: decorator
@inline
function lowHalves(a: v128, b: v128): v128 {
	return i64x2.shuffle(a, b, 0, 2);
}

/** Two rows of four samples plus their residual. */
// @ts-ignore: decorator
@inline
function addRows(at: usize, below: usize, residual: v128): void {
	const samples = i16x8.extend_low_i8x16_u(v128.load32_lane(below, v128.load32_zero(at), 1));
	const sum = i16x8.add(samples, i16x8.shr_s(residual, 6));
	const bytes = i8x16.narrow_i16x8_u(sum, sum);
	v128.store32_lane(at, bytes, 0);
	v128.store32_lane(below, bytes, 1);
}

/** Add a DC-only residual of a 4x4 block. `dc` is dequantised. */
export function addDc4x4(dc: i32, at: usize, stride: usize): void {
	const d = (dc + 32) >> 6;
	if (d == 0) return;
	const delta = i16x8.splat(<i16>d);
	let s01 = i16x8.add(i16x8.extend_low_i8x16_u(v128.load32_lane(at + stride, v128.load32_zero(at), 1)), delta);
	let b01 = i8x16.narrow_i16x8_u(s01, s01);
	v128.store32_lane(at, b01, 0);
	v128.store32_lane(at + stride, b01, 1);
	at += stride << 1;
	s01 = i16x8.add(i16x8.extend_low_i8x16_u(v128.load32_lane(at + stride, v128.load32_zero(at), 1)), delta);
	b01 = i8x16.narrow_i16x8_u(s01, s01);
	v128.store32_lane(at, b01, 0);
	v128.store32_lane(at + stride, b01, 1);
}

/**
 * Add four horizontally adjacent 4x4 DC-only residuals across 4 rows of 16 samples in one SIMD
 * pass (for DC-only Intra16x16 macroblocks). `dcs4` points to four `i32` dequantised DCs.
 */
export function addDcRow16(dcs4: usize, at: usize, stride: usize): void {
	const d = i32x4.shr_s(i32x4.add(v128.load(dcs4), i32x4.splat(32)), 6);
	if (!v128.any_true(d)) return;
	const d16 = i16x8.narrow_i32x4_s(d, d);
	const loDelta = i16x8.shuffle(d16, d16, 0, 0, 0, 0, 1, 1, 1, 1);
	const hiDelta = i16x8.shuffle(d16, d16, 2, 2, 2, 2, 3, 3, 3, 3);
	for (let y = 0; y < 4; y++, at += stride) {
		const row = v128.load(at);
		const lo = i16x8.add(i16x8.extend_low_i8x16_u(row), loDelta);
		const hi = i16x8.add(i16x8.extend_high_i8x16_u(row), hiDelta);
		v128.store(at, i8x16.narrow_i16x8_u(lo, hi));
	}
}

/** Add 2x2 chroma DC-only residuals across an 8x8 chroma plane. `dcs` holds four `i32` DCs. */
export function addDcChroma8x8(dcs: usize, at: usize, stride: usize): void {
	const d = i32x4.shr_s(i32x4.add(v128.load(dcs), i32x4.splat(32)), 6);
	if (!v128.any_true(d)) return;
	const d16 = i16x8.narrow_i32x4_s(d, d);
	const topDelta = i16x8.shuffle(d16, d16, 0, 0, 0, 0, 1, 1, 1, 1);
	if (v128.any_true(topDelta)) {
		for (let y = 0; y < 4; y++, at += stride) {
			const sum = i16x8.add(v128.load8x8_u(at), topDelta);
			v128.store64_lane(at, i8x16.narrow_i16x8_u(sum, sum), 0);
		}
	} else {
		at += stride << 2;
	}
	const botDelta = i16x8.shuffle(d16, d16, 2, 2, 2, 2, 3, 3, 3, 3);
	if (v128.any_true(botDelta)) {
		for (let y = 0; y < 4; y++, at += stride) {
			const sum = i16x8.add(v128.load8x8_u(at), botDelta);
			v128.store64_lane(at, i8x16.narrow_i16x8_u(sum, sum), 0);
		}
	}
}

/** Core 4x4 inverse transform using preloaded per-QP scale vectors. */
// @ts-ignore: decorator
@inline
export function addResidual4x4Scaled(
	levels: usize,
	count: i32,
	first: i32,
	dc: i32,
	even: i32,
	s02: v128,
	s13: v128,
	at: usize,
	stride: usize
): void {
	const w0 = first == 0 ? <i32>load<i16>(levels) * even : dc;
	if (first == 0 && count == 1 && w0 != 0) {
		addDc4x4(w0, at, stride);
		return;
	}
	const a = v128.load(levels);
	const b = v128.load(levels, 16);
	const c02 = i16x8.replace_lane(
		i16x8.mul(i16x8.shuffle(a, b, 0, 2, 3, 9, 5, 7, 11, 14), s02),
		0,
		<i16>w0
	);
	const c13 = i16x8.mul(i16x8.shuffle(a, b, 1, 4, 8, 10, 6, 12, 13, 15), s13);
	const c2 = i64x2.shuffle(c02, c02, 1, 1);
	const c3 = i64x2.shuffle(c13, c13, 1, 1);
	let e = i16x8.add(c02, c2);
	let f = i16x8.sub(c02, c2);
	let g = i16x8.sub(i16x8.shr_s(c13, 1), c3);
	let h = i16x8.add(c13, i16x8.shr_s(c3, 1));
	const t0 = i16x8.shuffle(i16x8.add(e, h), i16x8.add(f, g), 0, 8, 1, 9, 2, 10, 3, 11);
	const t1 = i16x8.shuffle(i16x8.sub(f, g), i16x8.sub(e, h), 0, 8, 1, 9, 2, 10, 3, 11);
	const r01 = i32x4.shuffle(t0, t1, 0, 4, 1, 5);
	const r23 = i32x4.shuffle(t0, t1, 2, 6, 3, 7);
	const r1 = i64x2.shuffle(r01, r01, 1, 1);
	const r3 = i64x2.shuffle(r23, r23, 1, 1);
	const round = i16x8.splat(32);
	e = i16x8.add(i16x8.add(r01, r23), round);
	f = i16x8.add(i16x8.sub(r01, r23), round);
	g = i16x8.sub(i16x8.shr_s(r1, 1), r3);
	h = i16x8.add(r1, i16x8.shr_s(r3, 1));
	addRows(at, at + stride, lowHalves(i16x8.add(e, h), i16x8.add(f, g)));
	at += stride << 1;
	addRows(at, at + stride, lowHalves(i16x8.sub(f, g), i16x8.sub(e, h)));
}

// @ts-ignore: decorator
@inline
function addPairRow(atA: usize, atB: usize, res: v128): void {
	const s = i16x8.extend_low_i8x16_u(v128.load32_lane(atB, v128.load32_zero(atA), 1));
	const sum = i16x8.add(s, i16x8.shr_s(res, 6));
	const bytes = i8x16.narrow_i16x8_u(sum, sum);
	v128.store32_lane(atA, bytes, 0);
	v128.store32_lane(atB, bytes, 1);
}

/**
 * Add two 4x4 inverse transforms simultaneously in 128-bit SIMD (lanes 0..3 for block A, lanes
 * 4..7 for block B). When `overrideDc` is true, replaces lane 0 of each block with `dcA` / `dcB`.
 */
export function addResidual4x4Pair(
	levA: usize,
	levB: usize,
	overrideDc: bool,
	dcA: i32,
	dcB: i32,
	s02: v128,
	s13: v128,
	atA: usize,
	atB: usize,
	stride: usize
): void {
	const a0 = v128.load(levA);
	const a1 = v128.load(levA, 16);
	const b0 = v128.load(levB);
	const b1 = v128.load(levB, 16);
	let ac02 = i16x8.mul(i16x8.shuffle(a0, a1, 0, 2, 3, 9, 5, 7, 11, 14), s02);
	const ac13 = i16x8.mul(i16x8.shuffle(a0, a1, 1, 4, 8, 10, 6, 12, 13, 15), s13);
	let bc02 = i16x8.mul(i16x8.shuffle(b0, b1, 0, 2, 3, 9, 5, 7, 11, 14), s02);
	const bc13 = i16x8.mul(i16x8.shuffle(b0, b1, 1, 4, 8, 10, 6, 12, 13, 15), s13);
	if (overrideDc) {
		ac02 = i16x8.replace_lane(ac02, 0, <i16>dcA);
		bc02 = i16x8.replace_lane(bc02, 0, <i16>dcB);
	}
	const c0 = i64x2.shuffle(ac02, bc02, 0, 2);
	const c2 = i64x2.shuffle(ac02, bc02, 1, 3);
	const c1 = i64x2.shuffle(ac13, bc13, 0, 2);
	const c3 = i64x2.shuffle(ac13, bc13, 1, 3);
	let e = i16x8.add(c0, c2);
	let f = i16x8.sub(c0, c2);
	let g = i16x8.sub(i16x8.shr_s(c1, 1), c3);
	let h = i16x8.add(c1, i16x8.shr_s(c3, 1));
	const v0 = i16x8.add(e, h);
	const v1 = i16x8.add(f, g);
	const v2 = i16x8.sub(f, g);
	const v3 = i16x8.sub(e, h);
	const p0 = i16x8.shuffle(v0, v1, 0, 8, 1, 9, 4, 12, 5, 13);
	const p1 = i16x8.shuffle(v2, v3, 0, 8, 1, 9, 4, 12, 5, 13);
	const p2 = i16x8.shuffle(v0, v1, 2, 10, 3, 11, 6, 14, 7, 15);
	const p3 = i16x8.shuffle(v2, v3, 2, 10, 3, 11, 6, 14, 7, 15);
	const r0 = i32x4.shuffle(p0, p1, 0, 4, 2, 6);
	const r1 = i32x4.shuffle(p0, p1, 1, 5, 3, 7);
	const r2 = i32x4.shuffle(p2, p3, 0, 4, 2, 6);
	const r3 = i32x4.shuffle(p2, p3, 1, 5, 3, 7);
	const round = i16x8.splat(32);
	e = i16x8.add(i16x8.add(r0, r2), round);
	f = i16x8.add(i16x8.sub(r0, r2), round);
	g = i16x8.sub(i16x8.shr_s(r1, 1), r3);
	h = i16x8.add(r1, i16x8.shr_s(r3, 1));
	addPairRow(atA, atB, i16x8.add(e, h));
	atA += stride;
	atB += stride;
	addPairRow(atA, atB, i16x8.add(f, g));
	atA += stride;
	atB += stride;
	addPairRow(atA, atB, i16x8.sub(f, g));
	atA += stride;
	atB += stride;
	addPairRow(atA, atB, i16x8.sub(e, h));
}

/**
 * Add a 4x4 block's inverse transform. `count` is its number of nonzero levels from scan position
 * `first` on. With `first` 1 the DC comes dequantised in `dc`.
 */
export function addResidual4x4(
	levels: usize,
	count: i32,
	first: i32,
	dc: i32,
	qp: i32,
	at: usize,
	stride: usize
): void {
	const qOff = <usize>qp << 2;
	addResidual4x4Scaled(
		levels,
		count,
		first,
		dc,
		load<i32>(SCALE_EVEN + qOff),
		i32x4.splat(load<i32>(SCALE_C02 + qOff)),
		i32x4.splat(load<i32>(SCALE_C13 + qOff)),
		at,
		stride
	);
}

/** Eight columns of eight coefficients each. */
const work: usize = memory.data(128, 16);

let w0: v128 = i8x16.splat(0);
let w1: v128 = i8x16.splat(0);
let w2: v128 = i8x16.splat(0);
let w3: v128 = i8x16.splat(0);
let w4: v128 = i8x16.splat(0);
let w5: v128 = i8x16.splat(0);
let w6: v128 = i8x16.splat(0);
let w7: v128 = i8x16.splat(0);

/** The 8 point inverse transform across w0 to w7. */
function inverse8(): void {
	const a0 = i16x8.add(w0, w4);
	const a2 = i16x8.sub(w0, w4);
	const a4 = i16x8.sub(i16x8.shr_s(w2, 1), w6);
	const a6 = i16x8.add(w2, i16x8.shr_s(w6, 1));
	const a1 = i16x8.sub(i16x8.sub(i16x8.sub(w5, w3), w7), i16x8.shr_s(w7, 1));
	const a3 = i16x8.sub(i16x8.sub(i16x8.add(w1, w7), w3), i16x8.shr_s(w3, 1));
	const a5 = i16x8.add(i16x8.add(i16x8.sub(w7, w1), w5), i16x8.shr_s(w5, 1));
	const a7 = i16x8.add(i16x8.add(i16x8.add(w3, w5), w1), i16x8.shr_s(w1, 1));
	const b0 = i16x8.add(a0, a6);
	const b2 = i16x8.add(a2, a4);
	const b4 = i16x8.sub(a2, a4);
	const b6 = i16x8.sub(a0, a6);
	const b1 = i16x8.add(a1, i16x8.shr_s(a7, 2));
	const b7 = i16x8.sub(a7, i16x8.shr_s(a1, 2));
	const b3 = i16x8.add(a3, i16x8.shr_s(a5, 2));
	const b5 = i16x8.sub(i16x8.shr_s(a3, 2), a5);
	w0 = i16x8.add(b0, b7);
	w1 = i16x8.add(b2, b5);
	w2 = i16x8.add(b4, b3);
	w3 = i16x8.add(b6, b1);
	w4 = i16x8.sub(b6, b1);
	w5 = i16x8.sub(b4, b3);
	w6 = i16x8.sub(b2, b5);
	w7 = i16x8.sub(b0, b7);
}

function transpose8(): void {
	const a0 = i16x8.shuffle(w0, w1, 0, 8, 1, 9, 2, 10, 3, 11);
	const a1 = i16x8.shuffle(w2, w3, 0, 8, 1, 9, 2, 10, 3, 11);
	const a2 = i16x8.shuffle(w4, w5, 0, 8, 1, 9, 2, 10, 3, 11);
	const a3 = i16x8.shuffle(w6, w7, 0, 8, 1, 9, 2, 10, 3, 11);
	const a4 = i16x8.shuffle(w0, w1, 4, 12, 5, 13, 6, 14, 7, 15);
	const a5 = i16x8.shuffle(w2, w3, 4, 12, 5, 13, 6, 14, 7, 15);
	const a6 = i16x8.shuffle(w4, w5, 4, 12, 5, 13, 6, 14, 7, 15);
	const a7 = i16x8.shuffle(w6, w7, 4, 12, 5, 13, 6, 14, 7, 15);
	const b0 = i32x4.shuffle(a0, a1, 0, 4, 1, 5);
	const b1 = i32x4.shuffle(a0, a1, 2, 6, 3, 7);
	const b2 = i32x4.shuffle(a2, a3, 0, 4, 1, 5);
	const b3 = i32x4.shuffle(a2, a3, 2, 6, 3, 7);
	const b4 = i32x4.shuffle(a4, a5, 0, 4, 1, 5);
	const b5 = i32x4.shuffle(a4, a5, 2, 6, 3, 7);
	const b6 = i32x4.shuffle(a6, a7, 0, 4, 1, 5);
	const b7 = i32x4.shuffle(a6, a7, 2, 6, 3, 7);
	w0 = i64x2.shuffle(b0, b2, 0, 2);
	w1 = i64x2.shuffle(b0, b2, 1, 3);
	w2 = i64x2.shuffle(b1, b3, 0, 2);
	w3 = i64x2.shuffle(b1, b3, 1, 3);
	w4 = i64x2.shuffle(b4, b6, 0, 2);
	w5 = i64x2.shuffle(b4, b6, 1, 3);
	w6 = i64x2.shuffle(b5, b7, 0, 2);
	w7 = i64x2.shuffle(b5, b7, 1, 3);
}

// @ts-ignore: decorator
@inline
function addRow8(at: usize, residual: v128): void {
	const sum = i16x8.add(
		v128.load8x8_u(at),
		i16x8.shr_s(i16x8.add(residual, i16x8.splat(32)), 6)
	);
	v128.store64_lane(at, i8x16.narrow_i16x8_u(sum, sum), 0);
}

/** Dequantise an 8x8 block with `count` nonzero levels and add its inverse transform. */
export function addResidual8x8(
	levels: usize,
	count: i32,
	qp: i32,
	at: usize,
	stride: usize
): void {
	const rem = <i32>load<u8>(QP_MOD6 + qp);
	const shift = <i32>load<u8>(QP_DIV6 + qp);
	const normBase = NORM_8X8_ZZ + rem * 64;
	const dcLevel = <i32>load<i16>(levels);
	if (count == 1 && dcLevel != 0) {
		const scale0 = <i32>load<u8>(normBase);
		const d = (((dcLevel * (scale0 << shift) + 2) >> 2) + 32) >> 6;
		if (d == 0) return;
		const delta = i16x8.splat(<i16>d);
		for (let y = 0; y < 8; y++, at += stride) {
			const sum = i16x8.add(v128.load8x8_u(at), delta);
			v128.store64_lane(at, i8x16.narrow_i16x8_u(sum, sum), 0);
		}
		return;
	}
	let left = count;
	for (let base = 0; base < 64 && left > 0; base += 8) {
		const chunk = v128.load(levels + (base << 1));
		if (!v128.any_true(chunk)) continue;
		let mask = i16x8.bitmask(i16x8.ne(chunk, i16x8.splat(0)));
		while (mask != 0) {
			const bit = ctz<i32>(mask);
			mask &= mask - 1;
			const i = base + bit;
			const level = <i32>load<i16>(levels + (i << 1));
			const scale = <i32>load<u8>(normBase + i);
			const colPos = <usize>load<u8>(COL_POS_8X8_ZZ + i);
			store<i16>(work + (colPos << 1), (level * (scale << shift) + 2) >> 2);
			left--;
		}
	}
	w0 = v128.load(work, 0);
	w1 = v128.load(work, 16);
	w2 = v128.load(work, 32);
	w3 = v128.load(work, 48);
	w4 = v128.load(work, 64);
	w5 = v128.load(work, 80);
	w6 = v128.load(work, 96);
	w7 = v128.load(work, 112);
	memory.fill(work, 0, 128);
	inverse8();
	transpose8();
	inverse8();
	addRow8(at, w0);
	addRow8((at += stride), w1);
	addRow8((at += stride), w2);
	addRow8((at += stride), w3);
	addRow8((at += stride), w4);
	addRow8((at += stride), w5);
	addRow8((at += stride), w6);
	addRow8((at += stride), w7);
}

/** Intra16x16 DC levels to 16 dequantised DCs (i32) by `ras`. */
export function inverseLumaDc(levels: usize, qp: i32, out: usize): void {
	const a = v128.load(levels);
	const b = v128.load(levels, 16);
	let c0 = i32x4.extend_low_i16x8_s(i16x8.shuffle(a, b, 0, 2, 3, 9, 0, 0, 0, 0));
	let c1 = i32x4.extend_low_i16x8_s(i16x8.shuffle(a, b, 1, 4, 8, 10, 0, 0, 0, 0));
	let c2 = i32x4.extend_low_i16x8_s(i16x8.shuffle(a, b, 5, 7, 11, 14, 0, 0, 0, 0));
	let c3 = i32x4.extend_low_i16x8_s(i16x8.shuffle(a, b, 6, 12, 13, 15, 0, 0, 0, 0));
	const scale = i32x4.splat(load<i32>(SCALE_EVEN + (<usize>qp << 2)));
	const two = i32x4.splat(2);
	for (let pass = 0; pass < 2; pass++) {
		const s = i32x4.add(c0, c1);
		const d = i32x4.sub(c0, c1);
		const t = i32x4.add(c2, c3);
		const e = i32x4.sub(c2, c3);
		const o0 = i32x4.add(s, t);
		const o1 = i32x4.sub(s, t);
		const o2 = i32x4.sub(d, e);
		const o3 = i32x4.add(d, e);
		const t0 = i32x4.shuffle(o0, o1, 0, 4, 1, 5);
		const t1 = i32x4.shuffle(o2, o3, 0, 4, 1, 5);
		const t2 = i32x4.shuffle(o0, o1, 2, 6, 3, 7);
		const t3 = i32x4.shuffle(o2, o3, 2, 6, 3, 7);
		c0 = i64x2.shuffle(t0, t1, 0, 2);
		c1 = i64x2.shuffle(t0, t1, 1, 3);
		c2 = i64x2.shuffle(t2, t3, 0, 2);
		c3 = i64x2.shuffle(t2, t3, 1, 3);
	}
	const t0 = i32x4.shuffle(c0, c1, 0, 4, 1, 5);
	const t1 = i32x4.shuffle(c2, c3, 0, 4, 1, 5);
	const t2 = i32x4.shuffle(c0, c1, 2, 6, 3, 7);
	const t3 = i32x4.shuffle(c2, c3, 2, 6, 3, 7);
	v128.store(out, i32x4.shr_s(i32x4.add(i32x4.mul(i64x2.shuffle(t0, t1, 0, 2), scale), two), 2));
	v128.store(
		out,
		i32x4.shr_s(i32x4.add(i32x4.mul(i64x2.shuffle(t0, t1, 1, 3), scale), two), 2),
		16
	);
	v128.store(
		out,
		i32x4.shr_s(i32x4.add(i32x4.mul(i64x2.shuffle(t2, t3, 0, 2), scale), two), 2),
		32
	);
	v128.store(
		out,
		i32x4.shr_s(i32x4.add(i32x4.mul(i64x2.shuffle(t2, t3, 1, 3), scale), two), 2),
		48
	);
}

/** Chroma DC levels to the four dequantised DCs (i32) of one plane. `qp` is the chroma QP. */
export function inverseChromaDc(levels: usize, qp: i32, out: usize): void {
	const a = <i32>load<i16>(levels);
	const b = <i32>load<i16>(levels, 2);
	const c = <i32>load<i16>(levels, 4);
	const d = <i32>load<i16>(levels, 6);
	const scale = load<i32>(SCALE_EVEN + (<usize>qp << 2));
	store<i32>(out, ((a + b + c + d) * scale) >> 1);
	store<i32>(out, ((a - b + c - d) * scale) >> 1, 4);
	store<i32>(out, ((a + b - c - d) * scale) >> 1, 8);
	store<i32>(out, ((a - b - c + d) * scale) >> 1, 12);
}
