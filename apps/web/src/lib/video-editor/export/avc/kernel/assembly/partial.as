/**
 * Fast SIMD H.264 CABAC keyframe and partial-damage P-slice encoder.
 *
 * Encodes full IDR slices (`encodeKeySlice`) and sparse delta P-slices (`encodeDeltaSlice`) where
 * unchanged macroblocks emit `P_SKIP` (or zero-MV `P_16x16` when neighbour MVs make the inferred
 * skip vector non-zero) without transform, quantisation or motion search.
 */
import { predictInter, predictInterLuma } from './inter';
import {
	AVAILABLE_LEFT,
	AVAILABLE_TOP,
	AVAILABLE_TOP_LEFT,
	AVAILABLE_TOP_RIGHT,
	predictIntra16x16,
	predictIntra4x4,
	predictIntraChroma
} from './intra';
import {
	COEFS_PER_MB,
	COEF_CB_DC,
	COEF_CHROMA_AC,
	COEF_LUMA_DC,
	I_16X16,
	I_4X4,
	NZ_CB,
	NZ_CB_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_SKIP,
	Picture,
	Planes,
	blkToRas,
	chromaQp,
	parameters
} from './layout';
import { LEFT, TOP, predictVector16x16, skipVector, sliceFlags } from './motion-vectors';
import { predictIntraMode } from './neighbours';
import { copyMacroblocks } from './overlay';
import {
	EARLIER_TOP_RIGHT,
	addChromaResidual,
	addLumaResidual,
	blockNeighbours,
	intraNeighbours
} from './reconstruct';
import { dilate } from './regions';
import { addResidual4x4 } from './transform';

@external('env', 'growCoefs')
declare function growCoefs(): void;

const ROUND_INTER = 11;
const ROUND_INTRA = 21;
const FAR: f32 = 1e9;
/** Search limit in integer pixels around the starting candidate. */
const MAX_MV_PX = 16;

const mbTarget = changetype<Planes>(memory.data(20 + 384 + 16, 16));
const mbPred = changetype<Planes>(memory.data(20 + 384 + 16, 16));
const mbCand = changetype<Planes>(memory.data(20 + 384 + 16, 16));
const pBitCost: usize = memory.data(52 * 4, 16);
const pSkipSse: usize = memory.data(52 * 4, 16);
const pSkipMax: usize = memory.data(52, 16);
const pMbLevels: usize = memory.data(COEFS_PER_MB * 2, 64);
const pDcs: usize = memory.data(64, 16);
const pBlockPred: usize = memory.data(16, 16);
const pBlockCand: usize = memory.data(16, 16);
const pSpare: usize = memory.data(32, 16);

const QUANT: usize = memory.data<u16>([
	13107, 5243, 8066, 11916, 4660, 7490, 10082, 4194, 6554, 9362, 3647, 5825, 8192, 3355, 5243, 7282,
	2893, 4559
]);
const ZIGZAG_4X4: usize = memory.data<u8>([0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15]);

let qEven: v128 = i8x16.splat(0);
let qOdd: v128 = i8x16.splat(0);
let qOffset: v128 = i8x16.splat(0);
let qShift: i32 = 0;
let qQp: i32 = 0;
let qRound: i32 = 0;
let dcA: i32 = 0;
let dcB: i32 = 0;
let lastMaxDiff: i32 = 0;

function placeMb(planes: Planes): void {
	const at = (changetype<usize>(planes) + 20 + 15) & ~15;
	planes.width = 16;
	planes.height = 16;
	planes.y = at;
	planes.u = at + 256;
	planes.v = at + 320;
}

function initPartial(): void {
	if (mbTarget.width != 0) return;
	placeMb(mbTarget);
	placeMb(mbPred);
	placeMb(mbCand);
	const sixth: f64 = 1.122462048309373;
	let power: f64 = 1;
	for (let qp = 0; qp < 52; qp++, power *= sixth) {
		store<f32>(pBitCost + (qp << 2), <f32>(0.85 * 0.25 * power));
		const step = 0.625 * power;
		// Keep skip error strictly smaller than one quantiser step so subtle changes are never lost.
		const sse = <i32>(384.0 * min<f64>(4.0, max<f64>(0.25, (step * step) / 28.0)));
		store<i32>(pSkipSse + (qp << 2), sse);
		const maxD = <i32>min<f64>(8.0, max<f64>(2.0, step * 0.55));
		store<u8>(pSkipMax + qp, <u8>maxD);
	}
}

// @ts-ignore: decorator
@inline
function costOf(bits: f32, qp: i32): f32 {
	return bits * load<f32>(pBitCost + (qp << 2));
}

// @ts-ignore: decorator
@inline
function lumaAt(planes: Planes, mbX: i32, mbY: i32): usize {
	return planes.y + <usize>(mbY * 16 * planes.width + mbX * 16);
}

// @ts-ignore: decorator
@inline
function chromaOffset(planes: Planes, mbX: i32, mbY: i32): usize {
	return <usize>(mbY * 4 * planes.width + mbX * 8);
}

// @ts-ignore: decorator
@inline
function copy16(from: usize, fromStride: usize, to: usize, toStride: usize): void {
	for (let y = 0; y < 16; y++, from += fromStride, to += toStride) v128.store(to, v128.load(from));
}

// @ts-ignore: decorator
@inline
function copy8(from: usize, fromStride: usize, to: usize, toStride: usize): void {
	for (let y = 0; y < 8; y++, from += fromStride, to += toStride) store<u64>(to, load<u64>(from));
}

function copyMb(from: Planes, fromX: i32, fromY: i32, to: Planes, toX: i32, toY: i32): void {
	const a = chromaOffset(from, fromX, fromY);
	const b = chromaOffset(to, toX, toY);
	copy16(lumaAt(from, fromX, fromY), from.width, lumaAt(to, toX, toY), to.width);
	copy8(from.u + a, from.width >> 1, to.u + b, to.width >> 1);
	copy8(from.v + a, from.width >> 1, to.v + b, to.width >> 1);
}

// @ts-ignore: decorator
@inline
function squares(d: v128): v128 {
	return i32x4.dot_i16x8_s(d, d);
}

// @ts-ignore: decorator
@inline
function sumLanes(sum: v128): i32 {
	const half = i32x4.add(sum, i64x2.shuffle(sum, sum, 1, 0));
	return i32x4.extract_lane(half, 0) + i32x4.extract_lane(half, 1);
}

// @ts-ignore: decorator
@inline
function maxLaneU8(v: v128): i32 {
	let m = i8x16.max_u(v, i64x2.shuffle(v, v, 1, 0));
	m = i8x16.max_u(m, i32x4.shuffle(m, m, 1, 0, 1, 0));
	m = i8x16.max_u(m, i16x8.shuffle(m, m, 1, 0, 1, 0, 1, 0, 1, 0));
	return max<i32>(i8x16.extract_lane_u(m, 0), i8x16.extract_lane_u(m, 1));
}

/** Squared error and maximum sample diff (stored in `lastMaxDiff`) between `planes` and `mbTarget`. */
function errorAgainstTarget(planes: Planes, mbX: i32, mbY: i32): i32 {
	let sum = i32x4.splat(0);
	let peak = i8x16.splat(0);
	let at = lumaAt(planes, mbX, mbY);
	let t = mbTarget.y;
	for (let y = 0; y < 16; y++, at += planes.width, t += 16) {
		const a = v128.load(at);
		const b = v128.load(t);
		peak = i8x16.max_u(peak, v128.or(i8x16.sub_sat_u(a, b), i8x16.sub_sat_u(b, a)));
		sum = i32x4.add(
			sum,
			i32x4.add(
				squares(i16x8.sub(i16x8.extend_low_i8x16_u(a), i16x8.extend_low_i8x16_u(b))),
				squares(i16x8.sub(i16x8.extend_high_i8x16_u(a), i16x8.extend_high_i8x16_u(b)))
			)
		);
	}
	const chroma = chromaOffset(planes, mbX, mbY);
	const cs = planes.width >> 1;
	for (let plane = 0; plane < 2; plane++) {
		at = (plane == 0 ? planes.u : planes.v) + chroma;
		t = plane == 0 ? mbTarget.u : mbTarget.v;
		for (let y = 0; y < 8; y++, at += cs, t += 8) {
			const a8 = v128.load64_zero(at);
			const b8 = v128.load64_zero(t);
			peak = i8x16.max_u(peak, v128.or(i8x16.sub_sat_u(a8, b8), i8x16.sub_sat_u(b8, a8)));
			sum = i32x4.add(
				sum,
				squares(i16x8.sub(i16x8.extend_low_i8x16_u(a8), i16x8.extend_low_i8x16_u(b8)))
			);
		}
	}
	lastMaxDiff = maxLaneU8(peak);
	return sumLanes(sum);
}

/** 16x16 SAD between packed `mbTarget.y` and strided `refY`. */
function sad16Strided(refY: usize, stride: usize): i32 {
	let sum = i32x4.splat(0);
	let t = mbTarget.y;
	for (let y = 0; y < 16; y++, refY += stride, t += 16) {
		const a = v128.load(refY);
		const b = v128.load(t);
		const d = v128.or(i8x16.sub_sat_u(a, b), i8x16.sub_sat_u(b, a));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d)));
	}
	return sumLanes(sum);
}

function sad16(a: usize, b: usize): i32 {
	let sum = i32x4.splat(0);
	for (let i = 0; i < 256; i += 16) {
		const x = v128.load(a + i);
		const y = v128.load(b + i);
		const d = v128.or(i8x16.sub_sat_u(x, y), i8x16.sub_sat_u(y, x));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d)));
	}
	return sumLanes(sum);
}

function sad8(a: usize, b: usize): i32 {
	let sum = i32x4.splat(0);
	for (let i = 0; i < 64; i += 16) {
		const x = v128.load(a + i);
		const y = v128.load(b + i);
		const d = v128.or(i8x16.sub_sat_u(x, y), i8x16.sub_sat_u(y, x));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d)));
	}
	return sumLanes(sum);
}

/* Forward transform & quantiser */

function setQuantiser(qp: i32, rounding: i32): void {
	const row = QUANT + (qp % 6) * 6;
	const even = <u32>load<u16>(row);
	const odd = <u32>load<u16>(row, 2);
	const mixed = <u32>load<u16>(row, 4);
	qEven = i32x4.splat(even | (mixed << 16));
	qOdd = i32x4.splat(mixed | (odd << 16));
	qShift = 15 + qp / 6;
	qOffset = i32x4.splat(rounding << (qShift - 6));
	qQp = qp;
	qRound = rounding;
}

// @ts-ignore: decorator
@inline
function quantise(w: v128, multipliers: v128): v128 {
	const size = i16x8.abs(w);
	const low = i32x4.shr_u(i32x4.add(i32x4.extmul_low_i16x8_u(size, multipliers), qOffset), qShift);
	const high = i32x4.shr_u(
		i32x4.add(i32x4.extmul_high_i16x8_u(size, multipliers), qOffset),
		qShift
	);
	const sign = i16x8.shr_s(w, 15);
	return i16x8.sub(v128.xor(i16x8.narrow_i32x4_s(low, high), sign), sign);
}

function storeLevels(q0: v128, q1: v128, q2: v128, q3: v128, to: usize): i32 {
	const low = i64x2.shuffle(q0, q1, 0, 2);
	const high = i64x2.shuffle(q2, q3, 0, 2);
	const a = i16x8.shuffle(low, high, 0, 4, 1, 2, 5, 8, 12, 9);
	const b = i16x8.shuffle(low, high, 6, 3, 7, 10, 13, 14, 11, 15);
	v128.store(to, a);
	v128.store(to, b, 16);
	const zero = i8x16.splat(0);
	return 16 - popcnt(i8x16.bitmask(i8x16.narrow_i16x8_s(i16x8.eq(a, zero), i16x8.eq(b, zero))));
}

function codeRows(r0: v128, r1: v128, r2: v128, r3: v128, a: usize, b: usize, first: i32): i32 {
	let s = i16x8.add(r0, r3);
	let d = i16x8.sub(r0, r3);
	let t = i16x8.add(r1, r2);
	let e = i16x8.sub(r1, r2);
	const c0 = i16x8.add(s, t);
	const c1 = i16x8.add(i16x8.shl(d, 1), e);
	const c2 = i16x8.sub(s, t);
	const c3 = i16x8.sub(d, i16x8.shl(e, 1));
	const t0 = i16x8.shuffle(c0, c1, 0, 8, 1, 9, 4, 12, 5, 13);
	const t1 = i16x8.shuffle(c0, c1, 2, 10, 3, 11, 6, 14, 7, 15);
	const t2 = i16x8.shuffle(c2, c3, 0, 8, 1, 9, 4, 12, 5, 13);
	const t3 = i16x8.shuffle(c2, c3, 2, 10, 3, 11, 6, 14, 7, 15);
	const x0 = i32x4.shuffle(t0, t2, 0, 4, 2, 6);
	const x1 = i32x4.shuffle(t0, t2, 1, 5, 3, 7);
	const x2 = i32x4.shuffle(t1, t3, 0, 4, 2, 6);
	const x3 = i32x4.shuffle(t1, t3, 1, 5, 3, 7);
	s = i16x8.add(x0, x3);
	d = i16x8.sub(x0, x3);
	t = i16x8.add(x1, x2);
	e = i16x8.sub(x1, x2);
	const h0 = i16x8.add(s, t);
	dcA = i16x8.extract_lane_s(h0, 0);
	dcB = i16x8.extract_lane_s(h0, 4);
	let q0 = quantise(h0, qEven);
	const q1 = quantise(i16x8.add(i16x8.shl(d, 1), e), qOdd);
	const q2 = quantise(i16x8.sub(s, t), qEven);
	const q3 = quantise(i16x8.sub(d, i16x8.shl(e, 1)), qOdd);
	if (first == 1) q0 = i16x8.replace_lane(i16x8.replace_lane(q0, 0, 0), 4, 0);
	const any = v128.or(v128.or(q0, q1), v128.or(q2, q3));
	if (!v128.any_true(any)) return 0;
	return (
		storeLevels(q0, q1, q2, q3, a) |
		(storeLevels(
			i64x2.shuffle(q0, q0, 1, 0),
			i64x2.shuffle(q1, q1, 1, 0),
			i64x2.shuffle(q2, q2, 1, 0),
			i64x2.shuffle(q3, q3, 1, 0),
			b
		) <<
			16)
	);
}

// @ts-ignore: decorator
@inline
function diff8(a: usize, b: usize): v128 {
	return i16x8.sub(v128.load8x8_u(a), v128.load8x8_u(b));
}

// @ts-ignore: decorator
@inline
function diff4(a: usize, b: usize): v128 {
	return i16x8.sub(
		i16x8.extend_low_i8x16_u(v128.load32_zero(a)),
		i16x8.extend_low_i8x16_u(v128.load32_zero(b))
	);
}

function codePair(t: usize, ts: usize, p: usize, ps: usize, a: usize, b: usize, first: i32): i32 {
	return codeRows(
		diff8(t, p),
		diff8(t + ts, p + ps),
		diff8(t + 2 * ts, p + 2 * ps),
		diff8(t + 3 * ts, p + 3 * ps),
		a,
		b,
		first
	);
}

function quantiseDc(w: i32): i32 {
	const shift = qShift + 1;
	const scale = <i32>load<u16>(QUANT + (qQp % 6) * 6);
	const level = (abs(w) * scale + (qRound << (shift - 6))) >> shift;
	return w < 0 ? -level : level;
}

// @ts-ignore: decorator
@inline
function dcAt(i: i32): i32 {
	return load<i32>(pDcs + (i << 2));
}

function butterflies(step: i32, next: i32): void {
	for (let i = 0; i < 4; i++) {
		const at = i * next;
		const a = dcAt(at) + dcAt(at + step);
		const b = dcAt(at) - dcAt(at + step);
		const c = dcAt(at + 2 * step) + dcAt(at + 3 * step);
		const d = dcAt(at + 2 * step) - dcAt(at + 3 * step);
		store<i32>(pDcs + (at << 2), a + c);
		store<i32>(pDcs + ((at + step) << 2), a - c);
		store<i32>(pDcs + ((at + 2 * step) << 2), b - d);
		store<i32>(pDcs + ((at + 3 * step) << 2), b + d);
	}
}

function codeLumaDc(levels: usize): i32 {
	butterflies(1, 4);
	butterflies(4, 1);
	let count = 0;
	for (let i = 0; i < 16; i++) {
		const level = quantiseDc((dcAt(load<u8>(ZIGZAG_4X4 + i)) + 1) >> 1);
		store<i16>(levels + (i << 1), level);
		if (level != 0) count++;
	}
	return count;
}

function codeChromaDc(levels: usize): i32 {
	const a = dcAt(0) + dcAt(2);
	const b = dcAt(1) + dcAt(3);
	const c = dcAt(0) - dcAt(2);
	const d = dcAt(1) - dcAt(3);
	const l0 = quantiseDc(a + b);
	const l1 = quantiseDc(a - b);
	const l2 = quantiseDc(c + d);
	const l3 = quantiseDc(c - d);
	store<i16>(levels, l0);
	store<i16>(levels, l1, 2);
	store<i16>(levels, l2, 4);
	store<i16>(levels, l3, 6);
	return (l0 != 0 ? 1 : 0) + (l1 != 0 ? 1 : 0) + (l2 != 0 ? 1 : 0) + (l3 != 0 ? 1 : 0);
}

function clearLevels(p: Picture, mb: i32): usize {
	memory.fill(p.nonZero + mb * NZ_PER_MB, 0, NZ_PER_MB);
	memory.fill(pMbLevels, 0, COEFS_PER_MB * 2);
	return pMbLevels;
}

function packLevels(p: Picture, mb: i32): void {
	const start = p.coefEnd;
	if (start + COEFS_PER_MB > p.coefCapacity) growCoefs();
	let dst = p.coefs + (<usize>start << 1);
	const counts = p.nonZero + mb * NZ_PER_MB;
	const kind = <i32>load<u8>(p.kind + mb);
	if (kind == I_16X16 && load<u8>(counts + NZ_LUMA_DC) != 0) {
		v128.store(dst, v128.load(pMbLevels + COEF_LUMA_DC * 2));
		v128.store(dst, v128.load(pMbLevels + COEF_LUMA_DC * 2, 16), 16);
		dst += 32;
	}
	let nzLuma = i8x16.bitmask(i8x16.ne(v128.load(counts), i8x16.splat(0)));
	while (nzLuma != 0) {
		const blk = ctz<i32>(nzLuma);
		nzLuma &= nzLuma - 1;
		const src = pMbLevels + (blk << 5);
		v128.store(dst, v128.load(src));
		v128.store(dst, v128.load(src, 16), 16);
		dst += 32;
	}
	if (load<u8>(counts + NZ_CB_DC) != 0) {
		store<u64>(dst, load<u64>(pMbLevels + COEF_CB_DC * 2));
		dst += 8;
	}
	if (load<u8>(counts + NZ_CB_DC + 1) != 0) {
		store<u64>(dst, load<u64>(pMbLevels + (COEF_CB_DC + 4) * 2));
		dst += 8;
	}
	let nzChroma = i8x16.bitmask(i8x16.ne(v128.load64_zero(counts + NZ_CB), i8x16.splat(0))) & 0xff;
	while (nzChroma != 0) {
		const idx = ctz<i32>(nzChroma);
		nzChroma &= nzChroma - 1;
		const src = pMbLevels + ((COEF_CHROMA_AC + (idx << 4)) << 1);
		v128.store(dst, v128.load(src));
		v128.store(dst, v128.load(src, 16), 16);
		dst += 32;
	}
	store<i32>(p.coefStart + (mb << 2), start);
	p.coefEnd = <i32>((dst - p.coefs) >> 1);
}

function setMotion(p: Picture, mb: i32, ref: i32, vector: i32): void {
	memory.fill(p.ref + (mb << 2), <u8>ref, 4);
	const four = i32x4.splat(vector);
	const at = p.mv + (mb << 6);
	v128.store(at, four);
	v128.store(at, four, 16);
	v128.store(at, four, 32);
	v128.store(at, four, 48);
}

// @ts-ignore: decorator
@inline
function load4x4(at: usize, stride: usize): v128 {
	let rows = v128.load32_zero(at);
	rows = v128.load32_lane(at + stride, rows, 1);
	rows = v128.load32_lane(at + 2 * stride, rows, 2);
	return v128.load32_lane(at + 3 * stride, rows, 3);
}

// @ts-ignore: decorator
@inline
function store4x4(rows: v128, at: usize, stride: usize): void {
	v128.store32_lane(at, rows, 0);
	v128.store32_lane(at + stride, rows, 1);
	v128.store32_lane(at + 2 * stride, rows, 2);
	v128.store32_lane(at + 3 * stride, rows, 3);
}

function chooseBlockMode(
	p: Picture,
	mb: i32,
	flags: i32,
	neighbours: i32,
	qp: i32,
	luma: usize,
	stride: usize,
	ras: i32
): f32 {
	const at = luma + <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
	const wanted = load4x4(mbTarget.y + (ras >> 2) * 64 + (ras & 3) * 4, 16);
	const inner = ((EARLIER_TOP_RIGHT >> ras) & 1) != 0;
	const avail = blockNeighbours(neighbours, ras & 3, ras >> 2, 3, inner);
	const likely = predictIntraMode(p, mb, flags, ras);
	const left = (avail & AVAILABLE_LEFT) != 0;
	const top = (avail & AVAILABLE_TOP) != 0;
	const all = left && top && (avail & AVAILABLE_TOP_LEFT) != 0;
	const penalty = costOf(3, qp);
	let best = FAR;
	// Evaluate the 5 primary directional/DC modes plus the predicted mode for fast intra search.
	const limit = likely > 4 ? 6 : 5;
	for (let idx = 0; idx < limit; idx++) {
		const mode = idx < 5 ? idx : likely;
		if (mode == 0 || mode == 3 || mode == 7) {
			if (!top) continue;
		} else if (mode == 1 || mode == 8) {
			if (!left) continue;
		} else if (mode != 2 && !all) continue;
		predictIntra4x4(at, stride, pBlockCand, 4, mode, avail);
		const guess = v128.load(pBlockCand);
		const d = v128.or(i8x16.sub_sat_u(wanted, guess), i8x16.sub_sat_u(guess, wanted));
		const distance =
			<f32>sumLanes(i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d))) +
			(mode == likely ? 0 : penalty);
		if (distance >= best) continue;
		best = distance;
		store<u8>(p.intraMode + (mb << 4) + ras, mode);
		v128.store(pBlockPred, guess);
	}
	return best;
}

function chooseChroma(p: Picture, mb: i32, out: Planes, chroma: usize, neighbours: i32, qp: i32): void {
	const cs = out.width >> 1;
	let best = FAR;
	for (let mode = 0; mode < 4; mode++) {
		if (mode == 1 && (neighbours & AVAILABLE_LEFT) == 0) continue;
		if (mode == 2 && (neighbours & AVAILABLE_TOP) == 0) continue;
		if (mode == 3 && (neighbours & 11) != 11) continue;
		predictIntraChroma(out.u + chroma, cs, mbCand.u, 8, mode, neighbours);
		predictIntraChroma(out.v + chroma, cs, mbCand.v, 8, mode, neighbours);
		const distance =
			<f32>(sad8(mbTarget.u, mbCand.u) + sad8(mbTarget.v, mbCand.v)) +
			(mode == 0 ? 0 : costOf(3, qp));
		if (distance >= best) continue;
		best = distance;
		store<u8>(p.intraChromaMode + mb, mode);
		memory.copy(mbPred.u, mbCand.u, 128);
	}
}

function codeBlocks(
	p: Picture,
	mb: i32,
	neighbours: i32,
	qp: i32,
	luma: usize,
	stride: usize
): i32 {
	setQuantiser(qp, ROUND_INTRA);
	let cbp = 0;
	for (let blk = 0; blk < 16; blk++) {
		const ras = blkToRas(blk);
		const at = luma + <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
		const t = mbTarget.y + (ras >> 2) * 64 + (ras & 3) * 4;
		const inner = ((EARLIER_TOP_RIGHT >> ras) & 1) != 0;
		const avail = blockNeighbours(neighbours, ras & 3, ras >> 2, 3, inner);
		predictIntra4x4(at, stride, pBlockPred, 4, load<u8>(p.intraMode + (mb << 4) + ras), avail);
		store4x4(v128.load(pBlockPred), at, stride);
		const count =
			codeRows(
				diff4(t, pBlockPred),
				diff4(t + 16, pBlockPred + 4),
				diff4(t + 32, pBlockPred + 8),
				diff4(t + 48, pBlockPred + 12),
				pMbLevels + (blk << 5),
				pSpare,
				0
			) & 0xffff;
		if (count == 0) continue;
		store<u8>(p.nonZero + mb * NZ_PER_MB + blk, count);
		cbp |= 1 << (blk >> 2);
		addResidual4x4(pMbLevels + (blk << 5), count, 0, 0, qp, at, stride);
	}
	return cbp;
}

function codeWhole(p: Picture, mb: i32, qp: i32): i32 {
	const counts = p.nonZero + mb * NZ_PER_MB;
	setQuantiser(qp, ROUND_INTRA);
	let any = 0;
	for (let ras = 0; ras < 16; ras += 2) {
		const from = (ras >> 2) * 64 + (ras & 3) * 4;
		const a = pMbLevels + (blkToRas(ras) << 5);
		const count = codePair(mbTarget.y + from, 16, mbCand.y + from, 16, a, a + 32, 1);
		store<i32>(pDcs + (ras << 2), dcA);
		store<i32>(pDcs + (ras << 2), dcB, 4);
		store<u8>(counts + blkToRas(ras), count);
		store<u8>(counts + blkToRas(ras) + 1, count >> 16);
		any |= count;
	}
	store<u8>(counts + NZ_LUMA_DC, codeLumaDc(pMbLevels + COEF_LUMA_DC * 2));
	return any == 0 ? 0 : 15;
}

function codeChroma(p: Picture, mb: i32, qp: i32, rounding: i32): void {
	const counts = p.nonZero + mb * NZ_PER_MB;
	let coded = 0;
	for (let plane = 0; plane < 2; plane++) {
		const t = plane == 0 ? mbTarget.u : mbTarget.v;
		const from = plane == 0 ? mbPred.u : mbPred.v;
		setQuantiser(
			chromaQp(qp, plane == 0 ? parameters.chromaQpOffset : parameters.secondChromaQpOffset),
			rounding
		);
		for (let b = 0; b < 4; b += 2) {
			const at = pMbLevels + ((COEF_CHROMA_AC + (plane * 4 + b) * 16) << 1);
			const count = codePair(t + b * 16, 8, from + b * 16, 8, at, at + 32, 1);
			store<i32>(pDcs + (b << 2), dcA);
			store<i32>(pDcs + (b << 2), dcB, 4);
			if (count == 0) continue;
			store<u8>(counts + NZ_CB + plane * 4 + b, count);
			store<u8>(counts + NZ_CB + plane * 4 + b + 1, count >> 16);
			coded = 2;
		}
		const count = codeChromaDc(pMbLevels + ((COEF_CB_DC + plane * 4) << 1));
		store<u8>(counts + NZ_CB_DC + plane, count);
		if (count != 0 && coded == 0) coded = 1;
	}
	store<u8>(p.cbp + mb, <i32>load<u8>(p.cbp + mb) | (coded << 4));
}

function codeInterLuma(p: Picture, mb: i32, qp: i32): void {
	clearLevels(p, mb);
	const counts = p.nonZero + mb * NZ_PER_MB;
	setQuantiser(qp, ROUND_INTER);
	let cbp = 0;
	for (let ras = 0; ras < 16; ras += 2) {
		const from = (ras >> 2) * 64 + (ras & 3) * 4;
		const a = blkToRas(ras);
		const b = a + 1;
		const count = codePair(
			mbTarget.y + from,
			16,
			mbPred.y + from,
			16,
			pMbLevels + (a << 5),
			pMbLevels + (b << 5),
			0
		);
		if (count == 0) continue;
		store<u8>(counts + a, count);
		store<u8>(counts + b, count >> 16);
		cbp |= 1 << (a >> 2);
	}
	store<u8>(p.cbp + mb, cbp);
}

function encodeIntraMb(
	p: Picture,
	mb: i32,
	mbX: i32,
	mbY: i32,
	flags: i32,
	qp: i32,
	out: Planes,
	limit: f32
): bool {
	const neighbours = intraNeighbours(p, mb);
	const stride = out.width;
	const luma = lumaAt(out, mbX, mbY);
	let best = FAR;
	let bestMode = 2;
	for (let mode = 0; mode < 4; mode++) {
		if (mode == 0 && (neighbours & AVAILABLE_TOP) == 0) continue;
		if (mode == 1 && (neighbours & AVAILABLE_LEFT) == 0) continue;
		if (mode == 3 && (neighbours & 11) != 11) continue;
		predictIntra16x16(luma, stride, mbCand.y, 16, mode, neighbours);
		const distance = <f32>sad16(mbTarget.y, mbCand.y) + costOf(4, qp);
		if (distance >= best) continue;
		best = distance;
		bestMode = mode;
	}
	let blocks = false;
	if (best >= 1024) {
		copy16(mbTarget.y, 16, luma, stride);
		let small = costOf(24, qp);
		for (let blk = 0; blk < 16; blk++) {
			small += chooseBlockMode(p, mb, flags, neighbours, qp, luma, stride, blkToRas(blk));
			if (small >= best) break;
		}
		if (small < best) {
			blocks = true;
			best = small;
		}
	}
	if (best + costOf(8, qp) >= limit) return false;

	clearLevels(p, mb);
	setMotion(p, mb, -1, 0);
	store<u8>(p.kind + mb, blocks ? I_4X4 : I_16X16);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.qp + mb, qp);
	let cbp = 0;
	if (blocks) {
		cbp = codeBlocks(p, mb, neighbours, qp, luma, stride);
	} else {
		store<u8>(p.intra16Mode + mb, bestMode);
		predictIntra16x16(luma, stride, mbCand.y, 16, bestMode, neighbours);
		copy16(mbCand.y, 16, luma, stride);
		cbp = codeWhole(p, mb, qp);
	}
	store<u8>(p.cbp + mb, cbp);
	const chroma = chromaOffset(out, mbX, mbY);
	chooseChroma(p, mb, out, chroma, neighbours, qp);
	codeChroma(p, mb, qp, ROUND_INTRA);
	if (!blocks || load<u8>(p.cbp + mb) != 0) packLevels(p, mb);
	else store<i32>(p.coefStart + (mb << 2), -1);
	if (!blocks) addLumaResidual(p, mb, luma, stride);
	copy8(mbPred.u, 8, out.u + chroma, stride >> 1);
	copy8(mbPred.v, 8, out.v + chroma, stride >> 1);
	addChromaResidual(p, mb, 0, out.u + chroma, stride >> 1);
	addChromaResidual(p, mb, 1, out.v + chroma, stride >> 1);
	return true;
}

/* Fast motion search for changed inter macroblocks */

// @ts-ignore: decorator
@inline
function mvBits(delta: i32): i32 {
	const a = abs(delta);
	if (a == 0) return 1;
	if (a == 1) return 3;
	return 1 + ((31 - clz(a + 1)) << 1);
}

// @ts-ignore: decorator
@inline
function packMv(mvx: i32, mvy: i32): i32 {
	return (mvy << 16) | (mvx & 0xffff);
}

let bestMeCost: f32 = 0;
let bestMeX: i32 = 0;
let bestMeY: i32 = 0;

function tryIntMv(
	ref: Planes,
	mbX: i32,
	mbY: i32,
	dx: i32,
	dy: i32,
	predX: i32,
	predY: i32,
	svX: i32,
	svY: i32,
	qp: i32
): bool {
	if (dx < -MAX_MV_PX || dx > MAX_MV_PX || dy < -MAX_MV_PX || dy > MAX_MV_PX) return false;
	const rx = mbX * 16 + dx;
	const ry = mbY * 16 + dy;
	if (rx < 0 || ry < 0 || rx + 16 > ref.width || ry + 16 > ref.height) return false;
	const mvx = dx << 2;
	const mvy = dy << 2;
	const bits = mvx == svX && mvy == svY ? 0 : mvBits(mvx - predX) + mvBits(mvy - predY);
	const cost = <f32>sad16Strided(ref.y + <usize>(ry * ref.width + rx), ref.width) + costOf(<f32>bits, qp);
	if (cost >= bestMeCost) return false;
	bestMeCost = cost;
	bestMeX = mvx;
	bestMeY = mvy;
	return true;
}

function tryFracMv(
	ref: Planes,
	mbX: i32,
	mbY: i32,
	mvx: i32,
	mvy: i32,
	predX: i32,
	predY: i32,
	svX: i32,
	svY: i32,
	qp: i32
): void {
	const limit = MAX_MV_PX << 2;
	if (mvx < -limit || mvx > limit || mvy < -limit || mvy > limit) return;
	predictInterLuma(ref, mbX * 16, mbY * 16, 16, 16, mvx, mvy, mbCand, 0, 0);
	const bits = mvx == svX && mvy == svY ? 0 : mvBits(mvx - predX) + mvBits(mvy - predY);
	const cost = <f32>sad16(mbTarget.y, mbCand.y) + costOf(<f32>bits, qp);
	if (cost >= bestMeCost) return;
	bestMeCost = cost;
	bestMeX = mvx;
	bestMeY = mvy;
}

/**
 * Encode a full IDR I-slice from `target` into `p` and pre-deblock reconstructed `out`.
 * Caller must set `parameters` before calling and deblock `out` afterwards.
 */
export function encodeKeySlice(p: Picture, target: Planes, out: Planes, qp: i32): void {
	initPartial();
	const mbWidth = p.mbWidth;
	const mbCount = p.mbCount;
	p.coefEnd = 0;
	memory.fill(p.slice, 0, mbCount);
	let mbX = -1;
	let mbY = 0;
	for (let mb = 0; mb < mbCount; mb++) {
		if (++mbX == mbWidth) {
			mbX = 0;
			mbY++;
		}
		copyMb(target, mbX, mbY, mbTarget, 0, 0);
		const flags = sliceFlags(mb, mbX, 0, mbWidth);
		encodeIntraMb(p, mb, mbX, mbY, flags, qp, out, FAR * 2);
	}
}

/**
 * Encode a partial-damage P-slice. Unchanged macroblocks (`unchanged[mb] != 0` and
 * `borderTouched[mb] == 0`) are coded directly as `P_SKIP` (or zero-MV `P_16x16` when the inferred
 * skip vector is non-zero). Changed macroblocks run fast diamond ME + intra fallback.
 *
 * Copies only the 2-MB halo around dirty macroblocks from `ref` into `out` before encoding, and
 * fills `deblockMask` (MBs needing deblocking) and `changedMask` (actually coded MBs). Returns the
 * number of coded macroblocks (0 means the entire frame can be emitted as a cached all-P_SKIP).
 */
export function encodeDeltaSlice(
	p: Picture,
	target: Planes,
	ref: Planes,
	out: Planes,
	unchanged: usize,
	borderTouched: usize,
	motionHints: usize,
	qp: i32,
	deblockMask: usize,
	changedMask: usize,
	copyInMask: usize
): i32 {
	initPartial();
	const mbWidth = p.mbWidth;
	const mbHeight = p.mbHeight;
	const mbCount = p.mbCount;

	// Mark macroblocks that need inspection (dirty or border-touched from prior deblocking).
	memory.fill(changedMask, 0, mbCount);
	let anyCandidate = 0;
	for (let mb = 0; mb < mbCount; mb++) {
		if (
			unchanged == 0 ||
			load<u8>(unchanged + mb) == 0 ||
			(borderTouched != 0 && load<u8>(borderTouched + mb) != 0)
		) {
			store<u8>(changedMask + mb, 1);
			anyCandidate = 1;
		}
	}
	if (anyCandidate == 0) return 0;

	// Copy only the 2-MB halo around candidates from `ref` into `out` so intra & deblocking see exact neighbours.
	dilate(changedMask, copyInMask, mbWidth, mbHeight, 2);
	copyMacroblocks(ref, out, copyInMask);

	// Initialise slice metadata cleanly for every macroblock.
	p.coefEnd = 0;
	memory.fill(p.slice, 0, mbCount);
	memory.fill(p.kind, <u8>P_SKIP, mbCount);
	memory.fill(p.ref, 0, mbCount << 2);
	memory.fill(p.mv, 0, mbCount << 6);
	memory.fill(p.transform8x8, 0, mbCount);
	memory.fill(p.intraChromaMode, 0, mbCount);
	memory.fill(p.cbp, 0, mbCount);
	memory.fill(p.qp, <u8>qp, mbCount);
	memory.fill(p.nonZero, 0, mbCount * NZ_PER_MB);
	memory.fill(p.coefStart, 0xff, mbCount << 2);

	const sseLimit = load<i32>(pSkipSse + (qp << 2));
	const maxLimit = <i32>load<u8>(pSkipMax + qp);
	let codedCount = 0;
	let mbX = -1;
	let mbY = 0;

	for (let mb = 0; mb < mbCount; mb++) {
		if (++mbX == mbWidth) {
			mbX = 0;
			mbY++;
		}
		const flags = sliceFlags(mb, mbX, 0, mbWidth);
		if (load<u8>(changedMask + mb) == 0) {
			// Guaranteed unchanged: P_SKIP unless neighbour MVs make skipVector non-zero.
			if (
				(flags & (LEFT | TOP)) == (LEFT | TOP) &&
				(load<i32>(p.mv + ((mb - 1) << 6)) != 0 || load<i8>(p.ref + ((mb - 1) << 2)) != 0) &&
				(load<i32>(p.mv + ((mb - mbWidth) << 6)) != 0 ||
					load<i8>(p.ref + ((mb - mbWidth) << 2)) != 0)
			) {
				if (skipVector(p, mb, flags) != 0) store<u8>(p.kind + mb, P_16X16);
			}
			continue;
		}
		// Reset candidate mark; will be set back to 1 only if we actually code this macroblock.
		store<u8>(changedMask + mb, 0);
		copyMb(target, mbX, mbY, mbTarget, 0, 0);

		// Check whether (0,0) reference already matches target within tight tolerance.
		const sse0 = errorAgainstTarget(ref, mbX, mbY);
		const isBorderOnly = unchanged != 0 && load<u8>(unchanged + mb) != 0;
		const effSse = isBorderOnly ? min(sseLimit, 512) : sseLimit;
		const effMax = isBorderOnly ? min(maxLimit, 3) : maxLimit;
		if (sse0 <= effSse && lastMaxDiff <= effMax) {
			if (skipVector(p, mb, flags) != 0) store<u8>(p.kind + mb, P_16X16);
			continue;
		}

		// Motion estimation against `ref`.
		const sv = skipVector(p, mb, flags);
		const svX = <i32>(<i16>sv);
		const svY = sv >> 16;
		const pred = predictVector16x16(p, mb, flags, 0);
		const predX = <i32>(<i16>pred);
		const predY = pred >> 16;

		bestMeCost = FAR;
		bestMeX = 0;
		bestMeY = 0;

		tryIntMv(ref, mbX, mbY, 0, 0, predX, predY, svX, svY, qp);
		const pIx = (predX + 2) >> 2;
		const pIy = (predY + 2) >> 2;
		if (pIx != 0 || pIy != 0) tryIntMv(ref, mbX, mbY, pIx, pIy, predX, predY, svX, svY, qp);
		if (motionHints != 0) {
			const hx = <i32>load<i16>(motionHints + (mb << 2));
			const hy = <i32>load<i16>(motionHints + (mb << 2), 2);
			if (hx != 0 || hy != 0) {
				tryIntMv(ref, mbX, mbY, (hx + 2) >> 2, (hy + 2) >> 2, predX, predY, svX, svY, qp);
			}
		}

		// Fast 2-scale diamond integer search around best starting point.
		let cx = bestMeX >> 2;
		let cy = bestMeY >> 2;
		for (let step = 2; step >= 1; step--) {
			for (let iter = 0; iter < 2; iter++) {
				let moved = false;
				const ox = cx;
				const oy = cy;
				if (tryIntMv(ref, mbX, mbY, ox - step, oy, predX, predY, svX, svY, qp)) {
					cx = ox - step;
					cy = oy;
					moved = true;
				}
				if (tryIntMv(ref, mbX, mbY, ox + step, oy, predX, predY, svX, svY, qp)) {
					cx = ox + step;
					cy = oy;
					moved = true;
				}
				if (tryIntMv(ref, mbX, mbY, ox, oy - step, predX, predY, svX, svY, qp)) {
					cx = ox;
					cy = oy - step;
					moved = true;
				}
				if (tryIntMv(ref, mbX, mbY, ox, oy + step, predX, predY, svX, svY, qp)) {
					cx = ox;
					cy = oy + step;
					moved = true;
				}
				if (!moved) break;
			}
		}

		// Optional half-pel refinement when integer residual is meaningful.
		if (bestMeCost > 1024) {
			const bx = bestMeX;
			const by = bestMeY;
			tryFracMv(ref, mbX, mbY, bx - 2, by, predX, predY, svX, svY, qp);
			tryFracMv(ref, mbX, mbY, bx + 2, by, predX, predY, svX, svY, qp);
			tryFracMv(ref, mbX, mbY, bx, by - 2, predX, predY, svX, svY, qp);
			tryFracMv(ref, mbX, mbY, bx, by + 2, predX, predY, svX, svY, qp);
		}
		if (sv != 0 && (svX != bestMeX || svY != bestMeY)) {
			tryFracMv(ref, mbX, mbY, svX, svY, predX, predY, svX, svY, qp);
		}

		// Try intra when inter prediction error is large (new captions, scene cuts, uncovered areas).
		if (bestMeCost > 1600 && encodeIntraMb(p, mb, mbX, mbY, flags, qp, out, bestMeCost)) {
			store<u8>(changedMask + mb, 1);
			codedCount++;
			continue;
		}

		const chosenMv = packMv(bestMeX, bestMeY);
		predictInter(ref, mbX * 16, mbY * 16, 16, 16, bestMeX, bestMeY, mbPred, 0, 0);
		setMotion(p, mb, 0, chosenMv);
		store<u8>(p.kind + mb, P_16X16);
		codeInterLuma(p, mb, qp);
		codeChroma(p, mb, qp, ROUND_INTER);
		const cbp = <i32>load<u8>(p.cbp + mb);
		if (cbp != 0) packLevels(p, mb);
		else store<i32>(p.coefStart + (mb << 2), -1);
		copyMb(mbPred, 0, 0, out, mbX, mbY);
		if (cbp != 0) {
			if ((cbp & 15) != 0) addLumaResidual(p, mb, lumaAt(out, mbX, mbY), out.width);
			const chroma = chromaOffset(out, mbX, mbY);
			addChromaResidual(p, mb, 0, out.u + chroma, out.width >> 1);
			addChromaResidual(p, mb, 1, out.v + chroma, out.width >> 1);
		}
		if (cbp == 0 && chosenMv == sv) store<u8>(p.kind + mb, P_SKIP);
		if (cbp != 0 || chosenMv != 0) {
			store<u8>(changedMask + mb, 1);
			codedCount++;
		}
	}

	if (codedCount == 0) return 0;

	// Build exact deblock mask: every coded MB plus its right and bottom neighbours whose left/top
	// edges border a coded MB (all other edges have bS == 0).
	memory.fill(deblockMask, 0, mbCount);
	for (let y = 0; y < mbHeight; y++) {
		const row = y * mbWidth;
		for (let x = 0; x < mbWidth; x++) {
			const mb = row + x;
			if (load<u8>(changedMask + mb) == 0) continue;
			store<u8>(deblockMask + mb, 1);
			if (x + 1 < mbWidth) store<u8>(deblockMask + mb + 1, 1);
			if (y + 1 < mbHeight) store<u8>(deblockMask + mb + mbWidth, 1);
		}
	}
	return codedCount;
}

/**
 * Compute copy-back mask (8-connected 1-MB halo around `changedMask`) and record `borderTouched`
 * for static macroblocks adjacent to `changedMask` whose border pixels may have been deblocked.
 */
export function finishPartialMasks(
	changedMask: usize,
	copyBackMask: usize,
	borderTouched: usize,
	mbWidth: i32,
	mbHeight: i32
): void {
	dilate(changedMask, copyBackMask, mbWidth, mbHeight, 1);
	const count = mbWidth * mbHeight;
	for (let mb = 0; mb < count; mb++) {
		store<u8>(
			borderTouched + mb,
			load<u8>(copyBackMask + mb) != 0 && load<u8>(changedMask + mb) == 0 ? 1 : 0
		);
	}
}
