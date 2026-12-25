/**
 * Changes parsed pictures so that they show what is drawn on them. One call goes through a whole
 * picture: it leaves alone every macroblock that comes out as before or close enough, and encodes
 * the rest again. See gop-splicer.ts for the idea.
 */
import { predictInter } from './inter';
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
	I_PCM,
	NZ_CB,
	NZ_CB_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_SKIP,
	PRED_L0,
	PRED_L1,
	Picture,
	Planes,
	SLICE_REFS,
	blkToRas,
	chromaQp,
	parameters,
	references,
	referencesL1,
	sliceTypes
} from './layout';
import { skipVector, sliceFlags } from './motion-vectors';
import { predictIntraMode } from './neighbours';
import {
	EARLIER_TOP_RIGHT,
	addChromaResidual,
	addLumaResidual,
	blockNeighbours,
	intraNeighbours,
	reconstructMacroblock
} from './reconstruct';
import { dilate, followMotion, mayReach, overlaps, stepsToCover } from './regions';
import { addResidual4x4 } from './transform';

@external('env', 'growCoefs')
declare function growCoefs(): void;

/** `KernelPatch` of patch-cover.ts: a `PicturePatch` in this memory. */
@unmanaged
class Patch {
	x: i32;
	y: i32;
	width: i32;
	height: i32;
	luma: usize;
	lumaAlpha: usize;
	u: usize;
	v: usize;
	chromaAlpha: usize;
}

/** `Frame` of gop-splicer.ts. */
@unmanaged
class Frame {
	source: Planes;
	output: Planes;
	/** Macroblocks of `output` that hold samples, or 0 when it is `source`. */
	filled: usize;
	/** 4x4 blocks where `output` differs from `source`, or 0 when it does not. */
	changed: usize;
	/** 4x4 blocks that were decoded, or 0 when all were. */
	known: usize;
	/** The samples around `changed`, `right` and `bottom` not included. */
	left: i32;
	top: i32;
	right: i32;
	bottom: i32;
}

/** `Redraw` of overlay-encoder.ts. All maps have a byte per macroblock. */
@unmanaged
class Job {
	cover: usize;
	/** What happened to each macroblock, one of the values below. */
	state: usize;
	/** Macroblocks that got other syntax. */
	own: usize;
	/** Macroblocks with source samples, or 0 when all have them. */
	reconstructed: usize;
	/** Addresses of patches, bottom first. */
	patches: usize;
	patchCount: i32;
	/** By slice * SLICE_REFS + reference index: the frames, and room for their marks. */
	frames: usize;
	marks: usize;
	/** By slice: whether it is a P slice, and the index of its newest reference. */
	slices: usize;
	sliceCount: i32;
	minQp: i32;
	maxQp: i32;
	/** Results: macroblocks encoded again outside the patches, and those stored as samples. */
	repaired: i32;
	stored: i32;
	/** Maps for the filter: changes may show in `near`, and are looked for in `used`. */
	near: usize;
	used: usize;
	filter: usize;
	/** The macroblocks around `filter`. */
	x0: i32;
	y0: i32;
	x1: i32;
	y1: i32;
	/** The least margin around the expected changes that would have been enough. */
	margin: i32;
	/** L1 reference frames and changed-block marks by slice * SLICE_REFS + ref1. */
	framesL1: usize;
	marksL1: usize;
}

const DONE = 0;
/** Source samples are missing that turn out to matter. */
const PLAN_TOO_SMALL = 1;

/** Values of `state`. The first is for other syntax with the same samples. */
const RECODED = 1;
/** Other samples before the filter. */
const DIFFERENT = 2;

/** How far around a change the filter runs, and how far its result counts. */
const FILTER_MARGIN = 4;
const FILTER_REACH = 2;

/** Rounding of the quantiser in 1/64 of a step. */
const ROUND_INTER = 11;
const ROUND_INTRA = 21;
const ROUND_NEAREST = 32;

const FAR: f32 = 1e9;

const target = changetype<Planes>(memory.data(20 + 384 + 16, 16));
let prediction = changetype<Planes>(memory.data(20 + 384 + 16, 16));
let candidate = changetype<Planes>(memory.data(20 + 384 + 16, 16));
/** Cost of one bit in sums of absolute differences, by QP. */
const bitCost: usize = memory.data(52 * 4, 16);
/**
 * The largest squared error, over luma and chroma, that a macroblock may keep, by QP. A quantiser
 * step q leaves an error of about q * q / 12, so this is no worse than coding it again.
 */
const keptError: usize = memory.data(52 * 4, 16);

function placeMacroblock(planes: Planes): void {
	const at = (changetype<usize>(planes) + 20 + 15) & ~15;
	planes.width = 16;
	planes.height = 16;
	planes.y = at;
	planes.u = at + 256;
	planes.v = at + 320;
}

function begin(): void {
	if (target.width != 0) return;
	placeMacroblock(target);
	placeMacroblock(prediction);
	placeMacroblock(candidate);
	// 2 ** (1 / 6)
	const sixth: f64 = 1.122462048309373;
	let power: f64 = 1;
	for (let qp = 0; qp < 52; qp++, power *= sixth) {
		store<f32>(bitCost + (qp << 2), <f32>(0.85 * 0.25 * power));
		const step = 0.625 * power;
		store<i32>(keptError + (qp << 2), <i32>(384 * min<f64>(1, max<f64>(0.5, (step * step) / 16))));
	}
}

// @ts-ignore: decorator
@inline
function costOf(bits: f32, qp: i32): f32 {
	return bits * load<f32>(bitCost + (qp << 2));
}
// @ts-ignore: decorator
@inline
function keptAt(qp: i32): i32 {
	return load<i32>(keptError + (qp << 2));
}

/* Samples */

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

function copy16(from: usize, fromStride: usize, to: usize, toStride: usize): void {
	for (let y = 0; y < 16; y++, from += fromStride, to += toStride) v128.store(to, v128.load(from));
}
function copy8(from: usize, fromStride: usize, to: usize, toStride: usize): void {
	for (let y = 0; y < 8; y++, from += fromStride, to += toStride) store<u64>(to, load<u64>(from));
}

function copyMacroblock(from: Planes, fromX: i32, fromY: i32, to: Planes, toX: i32, toY: i32): void {
	const a = chromaOffset(from, fromX, fromY);
	const b = chromaOffset(to, toX, toY);
	copy16(lumaAt(from, fromX, fromY), from.width, lumaAt(to, toX, toY), to.width);
	copy8(from.u + a, from.width >> 1, to.u + b, to.width >> 1);
	copy8(from.v + a, from.width >> 1, to.v + b, to.width >> 1);
}

/** Copy the macroblocks set in `only`, or all of them when it is 0. */
export function copyMacroblocks(from: Planes, to: Planes, only: usize): void {
	const width = from.width >> 4;
	const height = from.height >> 4;
	if (only == 0) {
		const samples = from.width * from.height;
		memory.copy(to.y, from.y, samples);
		memory.copy(to.u, from.u, samples >> 2);
		memory.copy(to.v, from.v, samples >> 2);
		return;
	}
	const stride = from.width;
	const cs = stride >> 1;
	for (let mbY = 0; mbY < height; mbY++, only += width) {
		for (let mbX = 0; mbX < width; mbX++) {
			if (load<u8>(only + mbX) == 0) continue;
			const first = mbX;
			while (mbX < width && load<u8>(only + mbX) != 0) mbX++;
			const length = (mbX - first) * 16;
			const luma = lumaAt(from, first, mbY) - from.y;
			for (let y = 0; y < 16; y++)
				memory.copy(to.y + luma + y * stride, from.y + luma + y * stride, length);
			const chroma = chromaOffset(from, first, mbY);
			for (let y = 0; y < 8; y++) {
				memory.copy(to.u + chroma + y * cs, from.u + chroma + y * cs, length >> 1);
				memory.copy(to.v + chroma + y * cs, from.v + chroma + y * cs, length >> 1);
			}
		}
	}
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

/** Squared error over luma and chroma between a macroblock of a picture and `target`. */
function errorAgainstTarget(planes: Planes, mbX: i32, mbY: i32): i32 {
	let sum = i32x4.splat(0);
	let at = lumaAt(planes, mbX, mbY);
	let t = target.y;
	for (let y = 0; y < 16; y++, at += planes.width, t += 16) {
		const a = v128.load(at);
		const b = v128.load(t);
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
		t = plane == 0 ? target.u : target.v;
		for (let y = 0; y < 8; y++, at += cs, t += 8)
			sum = i32x4.add(sum, squares(i16x8.sub(v128.load8x8_u(at), v128.load8x8_u(t))));
	}
	return sumLanes(sum);
}

/** Sum of absolute differences between 16 or 8 square blocks with rows next to each other. */
function distance16(a: usize, b: usize): i32 {
	let sum = i32x4.splat(0);
	for (let i = 0; i < 256; i += 16) {
		const x = v128.load(a + i);
		const y = v128.load(b + i);
		const d = v128.or(i8x16.sub_sat_u(x, y), i8x16.sub_sat_u(y, x));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d)));
	}
	return sumLanes(sum);
}
function distance8(a: usize, b: usize): i32 {
	let sum = i32x4.splat(0);
	for (let i = 0; i < 64; i += 16) {
		const x = v128.load(a + i);
		const y = v128.load(b + i);
		const d = v128.or(i8x16.sub_sat_u(x, y), i8x16.sub_sat_u(y, x));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d)));
	}
	return sumLanes(sum);
}

/* Patches */

const cutValues: usize = memory.data(512, 16);
const cutAlphas: usize = memory.data(256, 16);

/**
 * Blend one plane of a patch over `size` square samples at (x, y) that lie in rows of `size`. The
 * same arithmetic as `blendPicturePatch`.
 */
function blend(
	samples: usize,
	x: i32,
	y: i32,
	size: i32,
	values: usize,
	alphas: usize,
	patchX: i32,
	patchY: i32,
	width: i32,
	height: i32
): void {
	let stride = width;
	const left = x - patchX;
	const top = y - patchY;
	if (left >= 0 && top >= 0 && left + size <= width && top + size <= height) {
		values += (top * width + left) << 1;
		alphas += top * width + left;
	} else {
		// Reaches over the edge: take the part there is, with nothing around it.
		const from = max(left, 0);
		const length = min(left + size, width) - from;
		if (length <= 0) return;
		memory.fill(cutValues, 0, (size * size) << 1);
		memory.fill(cutAlphas, 0, size * size);
		for (let row = max(top, 0); row < min(top + size, height); row++) {
			const to = (row - top) * size + from - left;
			memory.copy(cutValues + (to << 1), values + ((row * width + from) << 1), length << 1);
			memory.copy(cutAlphas + to, alphas + (row * width + from), length);
		}
		values = cutValues;
		alphas = cutAlphas;
		stride = size;
	}
	const full = i16x8.splat(255);
	const half = i16x8.splat(128);
	const zero = i16x8.splat(0);
	for (let row = 0; row < size; row++, samples += size, values += stride << 1, alphas += stride) {
		for (let i = 0; i < size; i += 8) {
			const alpha = v128.load8x8_u(alphas + i);
			const old = v128.load8x8_u(samples + i);
			const sum = i16x8.add(
				i16x8.add(i16x8.mul(old, i16x8.sub(full, alpha)), v128.load(values + (i << 1))),
				half
			);
			const mixed = i16x8.shr_u(i16x8.add(sum, i16x8.shr_u(sum, 8)), 8);
			const shown = v128.bitselect(old, mixed, i16x8.eq(alpha, zero));
			v128.store64_lane(samples + i, i8x16.narrow_i16x8_u(shown, shown), 0);
		}
	}
}

function drawPatches(job: Job, mbX: i32, mbY: i32): void {
	const x = mbX * 16;
	const y = mbY * 16;
	for (let i = 0; i < job.patchCount; i++) {
		const patch = changetype<Patch>(load<usize>(job.patches + (i << 2)));
		if (patch.x >= x + 16 || patch.x + patch.width <= x) continue;
		if (patch.y >= y + 16 || patch.y + patch.height <= y) continue;
		const w = patch.width;
		const h = patch.height;
		blend(target.y, x, y, 16, patch.luma, patch.lumaAlpha, patch.x, patch.y, w, h);
		const left = patch.x >> 1;
		const top = patch.y >> 1;
		blend(target.u, x >> 1, y >> 1, 8, patch.u, patch.chromaAlpha, left, top, w >> 1, h >> 1);
		blend(target.v, x >> 1, y >> 1, 8, patch.v, patch.chromaAlpha, left, top, w >> 1, h >> 1);
	}
}

/* Forward transform and quantiser */

/** Multipliers by QP % 6 for the even, the odd and the other positions. */
const QUANT: usize = memory.data<u16>([
	13107, 5243, 8066, 11916, 4660, 7490, 10082, 4194, 6554, 9362, 3647, 5825, 8192, 3355, 5243, 7282,
	2893, 4559
]);
let evenColumn: v128 = i8x16.splat(0);
let oddColumn: v128 = i8x16.splat(0);
let quantOffset: v128 = i8x16.splat(0);
let quantShift: i32 = 0;
let quantQp: i32 = 0;
let quantRounding: i32 = 0;

function setQuantiser(qp: i32, rounding: i32): void {
	const row = QUANT + (qp % 6) * 6;
	const even = <u32>load<u16>(row);
	const odd = <u32>load<u16>(row, 2);
	const mixed = <u32>load<u16>(row, 4);
	evenColumn = i32x4.splat(even | (mixed << 16));
	oddColumn = i32x4.splat(mixed | (odd << 16));
	quantShift = 15 + qp / 6;
	quantOffset = i32x4.splat(rounding << (quantShift - 6));
	quantQp = qp;
	quantRounding = rounding;
}

/** Unquantised DCs of the last two blocks. */
let dcA: i32 = 0;
let dcB: i32 = 0;

// @ts-ignore: decorator
@inline
function quantise(w: v128, multipliers: v128): v128 {
	const size = i16x8.abs(w);
	const low = i32x4.shr_u(
		i32x4.add(i32x4.extmul_low_i16x8_u(size, multipliers), quantOffset),
		quantShift
	);
	const high = i32x4.shr_u(
		i32x4.add(i32x4.extmul_high_i16x8_u(size, multipliers), quantOffset),
		quantShift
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

/**
 * Transform and quantise two 4x4 blocks from their residual, four samples of each in a row. Levels
 * go to `a` and `b`, which must be zero already. Returns their counts, `b` in the upper 16 bits.
 * With `first` 1 the DCs stay out.
 */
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
	let q0 = quantise(h0, evenColumn);
	const q1 = quantise(i16x8.add(i16x8.shl(d, 1), e), oddColumn);
	const q2 = quantise(i16x8.sub(s, t), evenColumn);
	const q3 = quantise(i16x8.sub(d, i16x8.shl(e, 1)), oddColumn);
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
function difference(a: usize, b: usize): v128 {
	return i16x8.sub(v128.load8x8_u(a), v128.load8x8_u(b));
}

/** `codeRows` for two blocks next to each other, `t` minus `p`. */
function codePair(t: usize, ts: usize, p: usize, ps: usize, a: usize, b: usize, first: i32): i32 {
	return codeRows(
		difference(t, p),
		difference(t + ts, p + ps),
		difference(t + 2 * ts, p + 2 * ps),
		difference(t + 3 * ts, p + 3 * ps),
		a,
		b,
		first
	);
}

/** Quantise a transformed DC with half the usual scale. */
function quantiseDc(w: i32): i32 {
	const shift = quantShift + 1;
	const scale = <i32>load<u16>(QUANT + (quantQp % 6) * 6);
	const level = (abs(w) * scale + (quantRounding << (shift - 6))) >> shift;
	return w < 0 ? -level : level;
}

/** Raster position of each scan position of a 4x4 block. */
const ZIGZAG_4X4: usize = memory.data<u8>([0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15]);
/** DCs of the current macroblock or chroma plane. */
const dcs: usize = memory.data(64, 16);

// @ts-ignore: decorator
@inline
function dcAt(i: i32): i32 {
	return load<i32>(dcs + (i << 2));
}

function butterflies(step: i32, next: i32): void {
	for (let i = 0; i < 4; i++) {
		const at = i * next;
		const a = dcAt(at) + dcAt(at + step);
		const b = dcAt(at) - dcAt(at + step);
		const c = dcAt(at + 2 * step) + dcAt(at + 3 * step);
		const d = dcAt(at + 2 * step) - dcAt(at + 3 * step);
		store<i32>(dcs + (at << 2), a + c);
		store<i32>(dcs + ((at + step) << 2), a - c);
		store<i32>(dcs + ((at + 2 * step) << 2), b - d);
		store<i32>(dcs + ((at + 3 * step) << 2), b + d);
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

/* One macroblock */

/** Flat staging buffer for the macroblock currently being encoded, then packed into `p.coefs`. */
const mbLevels: usize = memory.data(COEFS_PER_MB * 2, 64);

/** Zeroed staging levels and counts. Returns the address of the staging buffer. */
function clearLevels(p: Picture, mb: i32): usize {
	memory.fill(p.nonZero + mb * NZ_PER_MB, 0, NZ_PER_MB);
	memory.fill(mbLevels, 0, COEFS_PER_MB * 2);
	return mbLevels;
}

// @ts-ignore: decorator
@inline
function levelsOf(_p: Picture, _mb: i32): usize {
	return mbLevels;
}

/** Pack non-zero blocks of `mb` from `mbLevels` into `p.coefs` in canonical scan order. */
function packLevels(p: Picture, mb: i32, atStart: i32 = -1): void {
	const start = atStart >= 0 ? atStart : p.coefEnd;
	if (start + COEFS_PER_MB > p.coefCapacity) growCoefs();
	let dst = p.coefs + (<usize>start << 1);
	const counts = p.nonZero + mb * NZ_PER_MB;
	const kind = <i32>load<u8>(p.kind + mb);
	if (kind == I_16X16 && load<u8>(counts + NZ_LUMA_DC) != 0) {
		v128.store(dst, v128.load(mbLevels + COEF_LUMA_DC * 2));
		v128.store(dst, v128.load(mbLevels + COEF_LUMA_DC * 2, 16), 16);
		dst += 32;
	}
	let nzLuma = i8x16.bitmask(i8x16.ne(v128.load(counts), i8x16.splat(0)));
	while (nzLuma != 0) {
		const blk = ctz<i32>(nzLuma);
		nzLuma &= nzLuma - 1;
		const src = mbLevels + (blk << 5);
		v128.store(dst, v128.load(src));
		v128.store(dst, v128.load(src, 16), 16);
		dst += 32;
	}
	if (load<u8>(counts + NZ_CB_DC) != 0) {
		store<u64>(dst, load<u64>(mbLevels + COEF_CB_DC * 2));
		dst += 8;
	}
	if (load<u8>(counts + NZ_CB_DC + 1) != 0) {
		store<u64>(dst, load<u64>(mbLevels + (COEF_CB_DC + 4) * 2));
		dst += 8;
	}
	let nzChroma = i8x16.bitmask(i8x16.ne(v128.load64_zero(counts + NZ_CB), i8x16.splat(0))) & 0xff;
	while (nzChroma != 0) {
		const idx = ctz<i32>(nzChroma);
		nzChroma &= nzChroma - 1;
		const src = mbLevels + ((COEF_CHROMA_AC + (idx << 4)) << 1);
		v128.store(dst, v128.load(src));
		v128.store(dst, v128.load(src, 16), 16);
		dst += 32;
	}
	store<i32>(p.coefStart + (mb << 2), start);
	p.coefEnd = <i32>((dst - p.coefs) >> 1);
}

function setMotion(p: Picture, mb: i32, ref: i32, vector: i32): void {
	memory.fill(p.ref + (mb << 2), <u8>ref, 4);
	memory.fill(p.ref1 + (mb << 2), 0xff, 4);
	memory.fill(p.predFlag + (mb << 2), <u8>(ref >= 0 ? PRED_L0 : 0), 4);
	store<u8>(p.directFlag + mb, 0);
	const four = i32x4.splat(vector);
	const at = p.mv + (mb << 6);
	v128.store(at, four);
	v128.store(at, four, 16);
	v128.store(at, four, 32);
	v128.store(at, four, 48);
	const zero = i32x4.splat(0);
	const at1 = p.mv1 + (mb << 6);
	v128.store(at1, zero);
	v128.store(at1, zero, 16);
	v128.store(at1, zero, 32);
	v128.store(at1, zero, 48);
}

/** Luma levels of an inter macroblock against `prediction`. Starts its coded block pattern. */
function codeLuma(p: Picture, mb: i32, qp: i32): void {
	const levels = clearLevels(p, mb);
	const counts = p.nonZero + mb * NZ_PER_MB;
	setQuantiser(qp, ROUND_INTER);
	let cbp = 0;
	for (let ras = 0; ras < 16; ras += 2) {
		const from = (ras >> 2) * 64 + (ras & 3) * 4;
		const a = blkToRas(ras);
		const b = a + 1;
		const count = codePair(
			target.y + from,
			16,
			prediction.y + from,
			16,
			levels + (a << 5),
			levels + (b << 5),
			0
		);
		if (count == 0) continue;
		store<u8>(counts + a, count);
		store<u8>(counts + b, count >> 16);
		cbp |= 1 << (a >> 2);
	}
	store<u8>(p.cbp + mb, cbp);
}

/** Chroma levels against `prediction`, added to the coded block pattern. */
function codeChroma(p: Picture, mb: i32, qp: i32, rounding: i32): void {
	const levels = levelsOf(p, mb);
	const counts = p.nonZero + mb * NZ_PER_MB;
	let coded = 0;
	for (let plane = 0; plane < 2; plane++) {
		const t = plane == 0 ? target.u : target.v;
		const from = plane == 0 ? prediction.u : prediction.v;
		setQuantiser(
			chromaQp(qp, plane == 0 ? parameters.chromaQpOffset : parameters.secondChromaQpOffset),
			rounding
		);
		for (let b = 0; b < 4; b += 2) {
			const at = levels + ((COEF_CHROMA_AC + (plane * 4 + b) * 16) << 1);
			const count = codePair(t + b * 16, 8, from + b * 16, 8, at, at + 32, 1);
			store<i32>(dcs + (b << 2), dcA);
			store<i32>(dcs + (b << 2), dcB, 4);
			if (count == 0) continue;
			store<u8>(counts + NZ_CB + plane * 4 + b, count);
			store<u8>(counts + NZ_CB + plane * 4 + b + 1, count >> 16);
			coded = 2;
		}
		const count = codeChromaDc(levels + ((COEF_CB_DC + plane * 4) << 1));
		store<u8>(counts + NZ_CB_DC + plane, count);
		if (count != 0 && coded == 0) coded = 1;
	}
	store<u8>(p.cbp + mb, <i32>load<u8>(p.cbp + mb) | (coded << 4));
}

/** Copy `prediction` to its place and add the residual. */
function finishInter(p: Picture, mb: i32, out: Planes, mbX: i32, mbY: i32): void {
	copyMacroblock(prediction, 0, 0, out, mbX, mbY);
	const cbp = <i32>load<u8>(p.cbp + mb);
	if (cbp == 0) return;
	if ((cbp & 15) != 0) addLumaResidual(p, mb, lumaAt(out, mbX, mbY), out.width);
	const chroma = chromaOffset(out, mbX, mbY);
	addChromaResidual(p, mb, 0, out.u + chroma, out.width >> 1);
	addChromaResidual(p, mb, 1, out.v + chroma, out.width >> 1);
}

/* References */

/** Copy the source samples that a block reads into the output, where they are still missing. */
function fill(frame: Frame, left: i32, top: i32, right: i32, bottom: i32): void {
	const filled = frame.filled;
	if (filled == 0) return;
	const output = frame.output;
	const width = output.width >> 4;
	const lastX = width - 1;
	const lastY = (output.height >> 4) - 1;
	const x0 = min(max(left >> 4, 0), lastX);
	const x1 = min(max(right >> 4, 0), lastX);
	const y0 = min(max(top >> 4, 0), lastY);
	const y1 = min(max(bottom >> 4, 0), lastY);
	for (let y = y0; y <= y1; y++)
		for (let x = x0; x <= x1; x++) {
			const at = filled + (y * width + x);
			if (load<u8>(at) != 0) continue;
			store<u8>(at, 1);
			copyMacroblock(frame.source, x, y, output, x, y);
		}
}

/** Give a frame's output every sample that it shares with the source. */
export function fillFrame(frame: Frame): void {
	fill(frame, 0, 0, frame.output.width - 1, frame.output.height - 1);
}

/** Whether a macroblock's worth of samples may be read at a vector. Makes sure they are there. */
function reads(frame: Frame, mbX: i32, mbY: i32, vector: i32): bool {
	const mvx = <i32>(<i16>vector);
	const mvy = vector >> 16;
	const left = mbX * 16 + (mvx >> 2) - (mvx & 3 ? 2 : 0);
	const top = mbY * 16 + (mvy >> 2) - (mvy & 3 ? 2 : 0);
	const right = mbX * 16 + (mvx >> 2) + 15 + (mvx & 7 ? 3 : 0);
	const bottom = mbY * 16 + (mvy >> 2) + 15 + (mvy & 7 ? 3 : 0);
	const width = frame.output.width >> 4;
	const height = frame.output.height >> 4;
	if (frame.known != 0 && overlaps(frame.known, 0xffff, width, height, left, top, right, bottom))
		return false;
	fill(frame, left, top, right, bottom);
	return true;
}

/* Choosing */

let bestDistance: f32 = 0;
let bestVector: i32 = 0;

/** Predict from a vector and keep it when it is the best so far. */
function tryVector(reference: Frame, mbX: i32, mbY: i32, vector: i32, cost: f32): void {
	if (!reads(reference, mbX, mbY, vector)) return;
	predictInter(
		reference.output,
		mbX * 16,
		mbY * 16,
		16,
		16,
		<i32>(<i16>vector),
		vector >> 16,
		candidate,
		0,
		0
	);
	const distance = <f32>distance16(target.y, candidate.y) + cost;
	if (distance >= bestDistance) return;
	bestDistance = distance;
	bestVector = vector;
	const other = candidate;
	candidate = prediction;
	prediction = other;
}

/** Prediction of the last block that `chooseBlockMode` looked at. */
const blockPrediction: usize = memory.data(16, 16);
const blockCandidate: usize = memory.data(16, 16);

// @ts-ignore: decorator
@inline
function load4x4(at: usize, stride: usize): v128 {
	let rows = v128.load32_zero(at);
	rows = v128.load32_lane(at + stride, rows, 1);
	rows = v128.load32_lane(at + 2 * stride, rows, 2);
	return v128.load32_lane(at + 3 * stride, rows, 3);
}
function store4x4(rows: v128, at: usize, stride: usize): void {
	v128.store32_lane(at, rows, 0);
	v128.store32_lane(at + stride, rows, 1);
	v128.store32_lane(at + 2 * stride, rows, 2);
	v128.store32_lane(at + 3 * stride, rows, 3);
}

/** Pick the Intra4x4 mode of one block, leaving its prediction in `blockPrediction`. */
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
	const wanted = load4x4(target.y + (ras >> 2) * 64 + (ras & 3) * 4, 16);
	const inner = ((EARLIER_TOP_RIGHT >> ras) & 1) != 0;
	const avail = blockNeighbours(neighbours, ras & 3, ras >> 2, 3, inner);
	const likely = predictIntraMode(p, mb, flags, ras);
	const left = (avail & AVAILABLE_LEFT) != 0;
	const top = (avail & AVAILABLE_TOP) != 0;
	const all = left && top && (avail & AVAILABLE_TOP_LEFT) != 0;
	const penalty = costOf(3, qp);
	let best = FAR;
	for (let mode = 0; mode < 9; mode++) {
		if (mode == 0 || mode == 3 || mode == 7) {
			if (!top) continue;
		} else if (mode == 1 || mode == 8) {
			if (!left) continue;
		} else if (mode != 2 && !all) continue;
		predictIntra4x4(at, stride, blockCandidate, 4, mode, avail);
		const guess = v128.load(blockCandidate);
		const d = v128.or(i8x16.sub_sat_u(wanted, guess), i8x16.sub_sat_u(guess, wanted));
		const distance =
			<f32>sumLanes(i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(d))) +
			(mode == likely ? 0 : penalty);
		if (distance >= best) continue;
		best = distance;
		store<u8>(p.intraMode + (mb << 4) + ras, mode);
		v128.store(blockPrediction, guess);
	}
	return best;
}

/** Pick the chroma mode, leaving its prediction in `prediction`. */
function chooseChroma(p: Picture, mb: i32, out: Planes, chroma: usize, neighbours: i32, qp: i32): void {
	const cs = out.width >> 1;
	let best = FAR;
	for (let mode = 0; mode < 4; mode++) {
		if (mode == 1 && (neighbours & AVAILABLE_LEFT) == 0) continue;
		if (mode == 2 && (neighbours & AVAILABLE_TOP) == 0) continue;
		if (mode == 3 && (neighbours & 11) != 11) continue;
		predictIntraChroma(out.u + chroma, cs, candidate.u, 8, mode, neighbours);
		predictIntraChroma(out.v + chroma, cs, candidate.v, 8, mode, neighbours);
		const distance =
			<f32>(distance8(target.u, candidate.u) + distance8(target.v, candidate.v)) +
			(mode == 0 ? 0 : costOf(3, qp));
		if (distance >= best) continue;
		best = distance;
		store<u8>(p.intraChromaMode + mb, mode);
		memory.copy(prediction.u, candidate.u, 128);
	}
}

const spare: usize = memory.data(32, 16);

// @ts-ignore: decorator
@inline
function fourDifferences(a: usize, b: usize): v128 {
	return i16x8.sub(
		i16x8.extend_low_i8x16_u(v128.load32_zero(a)),
		i16x8.extend_low_i8x16_u(v128.load32_zero(b))
	);
}

/** Intra4x4 luma with the modes chosen before, block by block. Returns the luma part of the coded block pattern. */
function codeBlocks(
	p: Picture,
	mb: i32,
	neighbours: i32,
	qp: i32,
	luma: usize,
	stride: usize
): i32 {
	const levels = levelsOf(p, mb);
	setQuantiser(qp, ROUND_INTRA);
	let cbp = 0;
	for (let blk = 0; blk < 16; blk++) {
		const ras = blkToRas(blk);
		const at = luma + <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
		const t = target.y + (ras >> 2) * 64 + (ras & 3) * 4;
		const inner = ((EARLIER_TOP_RIGHT >> ras) & 1) != 0;
		const avail = blockNeighbours(neighbours, ras & 3, ras >> 2, 3, inner);
		predictIntra4x4(at, stride, blockPrediction, 4, load<u8>(p.intraMode + (mb << 4) + ras), avail);
		store4x4(v128.load(blockPrediction), at, stride);
		const count =
			codeRows(
				fourDifferences(t, blockPrediction),
				fourDifferences(t + 16, blockPrediction + 4),
				fourDifferences(t + 32, blockPrediction + 8),
				fourDifferences(t + 48, blockPrediction + 12),
				levels + (blk << 5),
				spare,
				0
			) & 0xffff;
		if (count == 0) continue;
		store<u8>(p.nonZero + mb * NZ_PER_MB + blk, count);
		cbp |= 1 << (blk >> 2);
		addResidual4x4(levels + (blk << 5), count, 0, 0, qp, at, stride);
	}
	return cbp;
}

/** Intra16x16 luma levels against `candidate`. Returns the luma part of the coded block pattern. */
function codeWhole(p: Picture, mb: i32, qp: i32): i32 {
	const levels = levelsOf(p, mb);
	const counts = p.nonZero + mb * NZ_PER_MB;
	setQuantiser(qp, ROUND_INTRA);
	let any = 0;
	for (let ras = 0; ras < 16; ras += 2) {
		const from = (ras >> 2) * 64 + (ras & 3) * 4;
		const a = levels + (blkToRas(ras) << 5);
		const count = codePair(target.y + from, 16, candidate.y + from, 16, a, a + 32, 1);
		store<i32>(dcs + (ras << 2), dcA);
		store<i32>(dcs + (ras << 2), dcB, 4);
		store<u8>(counts + blkToRas(ras), count);
		store<u8>(counts + blkToRas(ras) + 1, count >> 16);
		any |= count;
	}
	store<u8>(counts + NZ_LUMA_DC, codeLumaDc(levels + COEF_LUMA_DC * 2));
	return any == 0 ? 0 : 15;
}

/** Encode a macroblock with intra prediction. Returns false when that is no better than `limit`. */
function encodeIntra(p: Picture, mb: i32, mbX: i32, mbY: i32, flags: i32, qp: i32, out: Planes, limit: f32): bool {
	const neighbours = intraNeighbours(p, mb);
	const stride = out.width;
	const luma = lumaAt(out, mbX, mbY);
	let best = FAR;
	let bestMode = 2;
	for (let mode = 0; mode < 4; mode++) {
		if (mode == 0 && (neighbours & AVAILABLE_TOP) == 0) continue;
		if (mode == 1 && (neighbours & AVAILABLE_LEFT) == 0) continue;
		if (mode == 3 && (neighbours & 11) != 11) continue;
		predictIntra16x16(luma, stride, candidate.y, 16, mode, neighbours);
		const distance = <f32>distance16(target.y, candidate.y) + costOf(4, qp);
		if (distance >= best) continue;
		best = distance;
		bestMode = mode;
	}
	let blocks = false;
	if (best >= 512) {
		// The blocks inside predict from the target, which is close to what they will predict from.
		copy16(target.y, 16, luma, stride);
		let small = costOf(24, qp);
		for (let blk = 0; blk < 16; blk++)
			small += chooseBlockMode(p, mb, flags, neighbours, qp, luma, stride, blkToRas(blk));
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
	if (blocks) cbp = codeBlocks(p, mb, neighbours, qp, luma, stride);
	else {
		store<u8>(p.intra16Mode + mb, bestMode);
		predictIntra16x16(luma, stride, candidate.y, 16, bestMode, neighbours);
		copy16(candidate.y, 16, luma, stride);
		cbp = codeWhole(p, mb, qp);
	}
	store<u8>(p.cbp + mb, cbp);
	const chroma = chromaOffset(out, mbX, mbY);
	chooseChroma(p, mb, out, chroma, neighbours, qp);
	codeChroma(p, mb, qp, ROUND_INTRA);
	if (!blocks || load<u8>(p.cbp + mb) != 0) packLevels(p, mb);
	else store<i32>(p.coefStart + (mb << 2), -1);
	if (!blocks) addLumaResidual(p, mb, luma, stride);
	copy8(prediction.u, 8, out.u + chroma, stride >> 1);
	copy8(prediction.v, 8, out.v + chroma, stride >> 1);
	addChromaResidual(p, mb, 0, out.u + chroma, stride >> 1);
	addChromaResidual(p, mb, 1, out.v + chroma, stride >> 1);
	return true;
}

/**
 * Encode a macroblock of a P slice, predicting from `reference`, the picture at `ref` in its list.
 * `intra` allows intra prediction. Returns false when the reference is missing.
 */
function encodeInter(
	p: Picture,
	mb: i32,
	mbX: i32,
	mbY: i32,
	flags: i32,
	reference: Frame,
	ref: i32,
	qp: i32,
	out: Planes,
	intra: bool,
	isB: bool
): bool {
	if (!reads(reference, mbX, mbY, 0)) return false;
	const skip = isB ? 0 : skipVector(p, mb, flags);
	// What did not move and is close already needs no levels.
	const still = errorAgainstTarget(reference.output, mbX, mbY) <= keptAt(qp);
	if (still) {
		copyMacroblock(reference.output, mbX, mbY, out, mbX, mbY);
		bestVector = 0;
		store<u8>(p.cbp + mb, 0);
		store<i32>(p.coefStart + (mb << 2), -1);
		memory.fill(p.nonZero + mb * NZ_PER_MB, 0, NZ_PER_MB);
	} else {
		const first = p.mv + (mb << 6);
		let own = 0;
		if (
			<i32>load<u8>(p.kind + mb) < I_4X4 &&
			(!isB || (load<u8>(p.predFlag + (mb << 2)) & PRED_L0) != 0) &&
			<i32>load<i8>(p.ref + (mb << 2)) == ref
		)
			own = load<i32>(first);
		bestDistance = FAR;
		tryVector(reference, mbX, mbY, 0, 0);
		if (!isB && skip != 0 && ref == 0) tryVector(reference, mbX, mbY, skip, 0);
		if (own != 0 && (isB || own != skip)) tryVector(reference, mbX, mbY, own, costOf(8, qp));
		if (intra && bestDistance > 1024) {
			// `candidate` is free, and what intra prediction leaves in `prediction` is chroma only.
			if (encodeIntra(p, mb, mbX, mbY, flags, qp, out, bestDistance)) return true;
		}
	}
	setMotion(p, mb, ref, bestVector);
	store<u8>(p.kind + mb, P_16X16);
	store<u8>(p.intraChromaMode + mb, 0);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.qp + mb, qp);
	if (!still) {
		codeLuma(p, mb, qp);
		codeChroma(p, mb, qp, ROUND_INTER);
		if (load<u8>(p.cbp + mb) != 0) packLevels(p, mb);
		else store<i32>(p.coefStart + (mb << 2), -1);
		finishInter(p, mb, out, mbX, mbY);
	}
	if (!isB && load<u8>(p.cbp + mb) == 0 && ref == 0 && bestVector == skip) {
		store<u8>(p.kind + mb, P_SKIP);
	}
	return true;
}

/* Exact macroblocks */

/** By sample, what to add to four times the residual so that the result comes out right. */
const nudges: usize = memory.data(128, 16);
/** How often to try, and the bits from which plain samples are cheaper. */
const TRIES = 64;
const PLAIN_BITS = 2900;
let bits: i32 = 0;

/** Roughly what 16 levels cost. */
function addBits(levels: usize): void {
	for (let i = 0; i < 16; i++) {
		const level = abs(<i32>load<i16>(levels + (i << 1)));
		bits += level == 0 ? 1 : 3 + 2 * (31 - clz(level));
	}
}

/** Moves on with every nudge. Steps of the same size would soon go round in circles. */
let step: i32 = 0;

/** Push the nudges against an error. Returns whether there was none. */
function nudge(at: usize, got: usize, wanted: usize, four: bool): bool {
	const error = four ? fourDifferences(got, wanted) : difference(got, wanted);
	if (!v128.any_true(error)) return true;
	step = step * 1103515245 + 12345;
	v128.store(at, i16x8.sub(v128.load(at), i16x8.mul(error, i16x8.splat(<i16>(1 + ((step >>> 16) & 3))))));
	return false;
}

function exactBlock(levels: usize, t: usize, at: usize, stride: usize): i32 {
	memory.fill(nudges, 0, 64);
	for (let attempt = 0; attempt < TRIES; attempt++) {
		// Rounding a little up or down leads to other levels when nudging alone does not.
		quantOffset = i32x4.splat((ROUND_NEAREST - (attempt & 15)) << (quantShift - 6));
		memory.fill(levels, 0, 32);
		const count =
			codeRows(
				i16x8.add(i16x8.shl(fourDifferences(t, blockPrediction), 2), v128.load(nudges)),
				i16x8.add(i16x8.shl(fourDifferences(t + 16, blockPrediction + 4), 2), v128.load(nudges, 16)),
				i16x8.add(i16x8.shl(fourDifferences(t + 32, blockPrediction + 8), 2), v128.load(nudges, 32)),
				i16x8.add(i16x8.shl(fourDifferences(t + 48, blockPrediction + 12), 2), v128.load(nudges, 48)),
				levels,
				spare,
				0
			) & 0xffff;
		store4x4(v128.load(blockPrediction), at, stride);
		if (count != 0) addResidual4x4(levels, count, 0, 0, 0, at, stride);
		let right = true;
		for (let y = 0; y < 4; y++)
			if (!nudge(nudges + (y << 4), at + y * stride, t + (y << 4), true)) right = false;
		if (right) return count;
	}
	return -1;
}

function exactChroma(p: Picture, mb: i32, plane: i32, at: usize, stride: usize, savedEnd: i32): bool {
	const levels = levelsOf(p, mb);
	const counts = p.nonZero + mb * NZ_PER_MB;
	const t = plane == 0 ? target.u : target.v;
	const from = plane == 0 ? prediction.u : prediction.v;
	const ac = levels + ((COEF_CHROMA_AC + plane * 64) << 1);
	const dc = levels + ((COEF_CB_DC + plane * 4) << 1);
	setQuantiser(
		chromaQp(0, plane == 0 ? parameters.chromaQpOffset : parameters.secondChromaQpOffset),
		ROUND_NEAREST
	);
	quantShift += 2;
	quantOffset = i32x4.shl(quantOffset, 2);
	memory.fill(nudges, 0, 128);
	for (let attempt = 0; attempt < TRIES; attempt++) {
		memory.fill(ac, 0, 128);
		for (let b = 0; b < 4; b += 2) {
			const row = b * 16;
			const n = nudges + b * 32;
			const count = codeRows(
				i16x8.add(i16x8.shl(difference(t + row, from + row), 2), v128.load(n)),
				i16x8.add(i16x8.shl(difference(t + row + 8, from + row + 8), 2), v128.load(n, 16)),
				i16x8.add(i16x8.shl(difference(t + row + 16, from + row + 16), 2), v128.load(n, 32)),
				i16x8.add(i16x8.shl(difference(t + row + 24, from + row + 24), 2), v128.load(n, 48)),
				ac + (b << 5),
				ac + (b << 5) + 32,
				1
			);
			store<i32>(dcs + (b << 2), dcA);
			store<i32>(dcs + (b << 2), dcB, 4);
			store<u8>(counts + NZ_CB + plane * 4 + b, count);
			store<u8>(counts + NZ_CB + plane * 4 + b + 1, count >> 16);
		}
		store<u8>(counts + NZ_CB_DC + plane, codeChromaDc(dc));
		packLevels(p, mb, savedEnd);
		copy8(from, 8, at, stride);
		addChromaResidual(p, mb, plane, at, stride);
		let right = true;
		for (let y = 0; y < 8; y++)
			if (!nudge(nudges + (y << 4), at + y * stride, t + (y << 3), false)) right = false;
		if (!right) continue;
		for (let b = 0; b < 4; b++) addBits(ac + (b << 5));
		return true;
	}
	return false;
}

/**
 * Encode a macroblock so that it comes out as `target` to the last bit, at QP 0 and with intra
 * prediction. Returns false when that fails or costs more than plain samples.
 */
function encodeExact(p: Picture, mb: i32, mbX: i32, mbY: i32, flags: i32, out: Planes): bool {
	const savedEnd = p.coefEnd;
	const neighbours = intraNeighbours(p, mb);
	const stride = out.width;
	const luma = lumaAt(out, mbX, mbY);
	const levels = clearLevels(p, mb);
	setMotion(p, mb, -1, 0);
	store<u8>(p.kind + mb, I_4X4);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.qp + mb, 0);
	bits = 60;
	step = 0;
	let cbp = 0;
	setQuantiser(0, ROUND_NEAREST);
	// For four times the residual.
	quantShift += 2;
	quantOffset = i32x4.shl(quantOffset, 2);
	for (let blk = 0; blk < 16; blk++) {
		const ras = blkToRas(blk);
		chooseBlockMode(p, mb, flags, neighbours, 0, luma, stride, ras);
		const count = exactBlock(
			levels + (blk << 5),
			target.y + (ras >> 2) * 64 + (ras & 3) * 4,
			luma + <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4,
			stride
		);
		if (count < 0) return false;
		store<u8>(p.nonZero + mb * NZ_PER_MB + blk, count);
		if (count == 0) continue;
		cbp |= 1 << (blk >> 2);
		addBits(levels + (blk << 5));
	}
	// All chroma levels, for `addChromaResidual`.
	store<u8>(p.cbp + mb, cbp | 32);
	const chroma = chromaOffset(out, mbX, mbY);
	chooseChroma(p, mb, out, chroma, neighbours, 0);
	if (
		exactChroma(p, mb, 0, out.u + chroma, stride >> 1, savedEnd) &&
		exactChroma(p, mb, 1, out.v + chroma, stride >> 1, savedEnd) &&
		bits < PLAIN_BITS
	) {
		return true;
	}
	p.coefEnd = savedEnd;
	return false;
}

function widen(from: usize, to: usize, count: i32): void {
	for (let i = 0; i < count; i += 8) v128.store(to + (i << 1), v128.load8x8_u(from + i));
}

/** Code `target` as it is. Exact, for about 3072 bits. */
function storeSamples(p: Picture, mb: i32): void {
	const start = p.coefEnd;
	if (start + 384 > p.coefCapacity) growCoefs();
	p.coefEnd = start + 384;
	store<i32>(p.coefStart + (mb << 2), start);
	const levels = p.coefs + (<usize>start << 1);
	setMotion(p, mb, -1, 0);
	store<u8>(p.kind + mb, I_PCM);
	store<u8>(p.intraChromaMode + mb, 0);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.cbp + mb, 47);
	memory.fill(p.nonZero + mb * NZ_PER_MB, 16, NZ_PER_MB);
	widen(target.y, levels, 256);
	widen(target.u, levels + 512, 64);
	widen(target.v, levels + 640, 64);
}

/* The whole picture */

// @ts-ignore: decorator
@inline
function isSet(map: usize, mb: i32): bool {
	return load<u8>(map + mb) != 0;
}

/** Whether an intra macroblock has a neighbour with other samples before the filter. */
function besideDifferent(p: Picture, state: usize, mb: i32): bool {
	const above = mb - p.mbWidth;
	const near = intraNeighbours(p, mb);
	return (
		((near & AVAILABLE_LEFT) != 0 && load<u8>(state + mb - 1) == DIFFERENT) ||
		((near & AVAILABLE_TOP) != 0 && load<u8>(state + above) == DIFFERENT) ||
		((near & AVAILABLE_TOP_LEFT) != 0 && load<u8>(state + above - 1) == DIFFERENT) ||
		((near & AVAILABLE_TOP_RIGHT) != 0 && load<u8>(state + above + 1) == DIFFERENT)
	);
}

function neighboursKnown(p: Picture, mb: i32, reconstructed: usize): bool {
	if (reconstructed == 0) return true;
	const above = mb - p.mbWidth;
	const near = intraNeighbours(p, mb);
	return (
		((near & AVAILABLE_LEFT) == 0 || isSet(reconstructed, mb - 1)) &&
		((near & AVAILABLE_TOP) == 0 || isSet(reconstructed, above)) &&
		((near & AVAILABLE_TOP_LEFT) == 0 || isSet(reconstructed, above - 1)) &&
		((near & AVAILABLE_TOP_RIGHT) == 0 || isSet(reconstructed, above + 1))
	);
}

/** Copy to the output what an inter macroblock predicts from (L0 and, for B slices, L1). */
function fillReferences(
	p: Picture,
	mb: i32,
	mbX: i32,
	mbY: i32,
	frames: usize,
	framesL1: usize,
	isB: bool
): void {
	const kind = <i32>load<u8>(p.kind + mb);
	const single = kind == P_16X16 || (kind == 0 && !isB);
	const size = single ? 16 : 4;
	const step = single ? 16 : 1;
	const pfBase = p.predFlag + (mb << 2);
	for (let ras = 0; ras < 16; ras += step) {
		const b8 = (ras >> 3) * 2 + ((ras & 3) >> 1);
		const pf = isB ? <i32>load<u8>(pfBase + b8) : PRED_L0;
		if ((pf & PRED_L0) != 0) {
			const vector = p.mv + ((mb * 16 + ras) << 2);
			const ref = <usize>load<u8>(p.ref + (mb << 2) + b8);
			const x = mbX * 16 + (ras & 3) * 4 + (<i32>load<i16>(vector) >> 2);
			const y = mbY * 16 + (ras >> 2) * 4 + (<i32>load<i16>(vector, 2) >> 2);
			fill(changetype<Frame>(load<usize>(frames + (ref << 2))), x - 2, y - 2, x + size + 2, y + size + 2);
		}
		if (isB && (pf & PRED_L1) != 0) {
			const vector1 = p.mv1 + ((mb * 16 + ras) << 2);
			const ref1 = <usize>load<u8>(p.ref1 + (mb << 2) + b8);
			const x = mbX * 16 + (ras & 3) * 4 + (<i32>load<i16>(vector1) >> 2);
			const y = mbY * 16 + (ras >> 2) * 4 + (<i32>load<i16>(vector1, 2) >> 2);
			fill(changetype<Frame>(load<usize>(framesL1 + (ref1 << 2))), x - 2, y - 2, x + size + 2, y + size + 2);
		}
	}
}

/**
 * Give every macroblock its place in the output picture. `frame.output` starts with the source's
 * samples before the filter and ends with the output's, also before it. The parameters must be set.
 */
export function redraw(p: Picture, job: Job, frame: Frame): i32 {
	begin();
	const count = p.mbCount;
	const width = p.mbWidth;
	const cover = job.cover;
	const state = job.state;
	const own = job.own;
	const reconstructed = job.reconstructed;
	const output = frame.output;
	for (let i = 0; i < job.sliceCount * SLICE_REFS; i++) {
		const other = changetype<Frame>(load<usize>(job.frames + (i << 2)));
		const missing = changetype<usize>(other) == 0;
		store<usize>(references + (i << 2), missing ? 0 : changetype<usize>(other.output));
		store<usize>(job.marks + (i << 2), missing ? 0 : other.changed);
		if (job.framesL1 != 0) {
			const other1 = changetype<Frame>(load<usize>(job.framesL1 + (i << 2)));
			const missing1 = changetype<usize>(other1) == 0;
			store<usize>(referencesL1 + (i << 2), missing1 ? 0 : changetype<usize>(other1.output));
			store<usize>(job.marksL1 + (i << 2), missing1 ? 0 : other1.changed);
		}
	}
	memory.fill(state, 0, count);
	memory.fill(own, 0, count);
	job.repaired = 0;
	job.stored = 0;
	let slice = -1;
	let first = 0;
	let inter = false;
	let isB = false;
	let newest = 0;
	let frames: usize = 0;
	let framesL1: usize = 0;
	let marks: usize = 0;
	let marksL1: usize = 0;
	let lists: usize = 0;
	let mbX = -1;
	let mbY = 0;
	for (let mb = 0; mb < count; mb++) {
		if (++mbX == width) {
			mbX = 0;
			mbY++;
		}
		if (<i32>load<u8>(p.slice + mb) != slice) {
			slice = load<u8>(p.slice + mb);
			first = mb;
			inter = load<i32>(job.slices + (slice << 3)) != 0;
			isB = load<u8>(sliceTypes + slice) == 1;
			newest = load<i32>(job.slices + (slice << 3), 4);
			const off = slice * SLICE_REFS * 4;
			frames = job.frames + off;
			framesL1 = job.framesL1 != 0 ? job.framesL1 + off : 0;
			marks = job.marks + off;
			marksL1 = job.marksL1 != 0 ? job.marksL1 + off : 0;
			lists = references + off;
		}
		const covered = isSet(cover, mb);
		const kind = <i32>load<u8>(p.kind + mb);
		if (!covered) {
			if (kind == I_PCM) continue;
			if (kind >= I_4X4) {
				if (!besideDifferent(p, state, mb)) continue;
			} else {
				if (!isB && kind <= P_16X16) {
					const from = changetype<Frame>(load<usize>(frames + (<usize>load<u8>(p.ref + (mb << 2)) << 2)));
					if (from.changed == 0 || !mayReach(p, mb, from.left, from.top, from.right, from.bottom)) continue;
				}
				if (!followMotion(p, mb, 0xffff, marks, false, marksL1)) continue;
			}
		}
		if (reconstructed != 0 && !isSet(reconstructed, mb)) return PLAN_TOO_SMALL;
		const flags = sliceFlags(mb, mbX, first, width);
		if (covered) {
			copyMacroblock(frame.source, mbX, mbY, target, 0, 0);
			drawPatches(job, mbX, mbY);
			store<u8>(state + mb, DIFFERENT);
		} else {
			copyMacroblock(output, mbX, mbY, target, 0, 0);
			if (kind < I_4X4) fillReferences(p, mb, mbX, mbY, frames, framesL1, isB);
			reconstructMacroblock(p, mb, lists, output);
			const error = errorAgainstTarget(output, mbX, mbY);
			if (error == 0) continue;
			if (inter && error <= keptAt(load<i8>(p.qp + mb))) {
				store<u8>(state + mb, DIFFERENT);
				continue;
			}
			job.repaired++;
			if (!inter) {
				// Everything to the right and below may predict from here, so it must stay exact.
				if (!neighboursKnown(p, mb, reconstructed)) return PLAN_TOO_SMALL;
				if (!encodeExact(p, mb, mbX, mbY, flags, output)) {
					storeSamples(p, mb);
					copyMacroblock(target, 0, 0, output, mbX, mbY);
					job.stored++;
				}
				store<u8>(state + mb, RECODED);
				store<u8>(own + mb, 1);
				continue;
			}
			store<u8>(state + mb, DIFFERENT);
		}
		store<u8>(own + mb, 1);
		const sourceQp = <i32>load<i8>(p.qp + mb);
		const qp = min(job.maxQp, covered ? max(job.minQp, sourceQp) : sourceQp);
		const intra = neighboursKnown(p, mb, reconstructed);
		if (inter) {
			const reference = changetype<Frame>(load<usize>(frames + (newest << 2)));
			if (!encodeInter(p, mb, mbX, mbY, flags, reference, newest, qp, output, intra, isB)) {
				return PLAN_TOO_SMALL;
			}
		} else {
			if (!intra) return PLAN_TOO_SMALL;
			encodeIntra(p, mb, mbX, mbY, flags, qp, output, FAR * 2);
		}
	}
	return DONE;
}

/**
 * Find where to filter the output again: around everything that `redraw` changed. `expected` has the
 * macroblocks that the plan expected to change, or is 0 without a plan. `scratch` is a map.
 */
export function startFilter(p: Picture, job: Job, frame: Frame, expected: usize, scratch: usize): i32 {
	const width = p.mbWidth;
	const height = p.mbHeight;
	const count = p.mbCount;
	dilate(job.state, job.near, width, height, FILTER_REACH - 1);
	dilate(job.state, job.used, width, height, FILTER_REACH);
	dilate(job.state, job.filter, width, height, FILTER_MARGIN);
	if (expected != 0)
		job.margin = max(job.margin, stepsToCover(expected, job.used, width, height, 16, scratch));
	const reconstructed = job.reconstructed;
	const known = frame.known;
	let x0 = width;
	let y0 = -1;
	let x1 = 0;
	let y1 = 0;
	let mb = 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++, mb++) {
			if (!isSet(job.filter, mb)) continue;
			if (known != 0 && isSet(job.used, mb) && load<u16>(known + (mb << 1)) != 0xffff) return PLAN_TOO_SMALL;
			if (reconstructed != 0 && !isSet(reconstructed, mb)) {
				store<u8>(job.filter + mb, 0);
				continue;
			}
			x0 = min(x0, x);
			x1 = max(x1, x + 1);
			if (y0 < 0) y0 = y;
			y1 = y + 1;
		}
	}
	job.x0 = x0;
	job.y0 = max(y0, 0);
	job.x1 = x1;
	job.y1 = y1;
	return DONE;
}

/** The 4x4 blocks of a macroblock, chroma included, where two pictures differ. */
function differentBlocks(a: Planes, b: Planes, mbX: i32, mbY: i32): i32 {
	const stride = a.width;
	const first = lumaAt(a, mbX, mbY);
	const second = lumaAt(b, mbX, mbY);
	const chroma = chromaOffset(a, mbX, mbY);
	const cs = stride >> 1;
	const zero = i8x16.splat(0);
	let blocks = 0;
	for (let row = 0; row < 4; row++) {
		let any = zero;
		for (let y = row * 4; y < row * 4 + 4; y++)
			any = v128.or(any, v128.xor(v128.load(first + y * stride), v128.load(second + y * stride)));
		for (let y = row * 2; y < row * 2 + 2; y++) {
			const at = chroma + y * cs;
			const d = v128.or(
				v128.xor(v128.load64_zero(a.u + at), v128.load64_zero(b.u + at)),
				v128.xor(v128.load64_zero(a.v + at), v128.load64_zero(b.v + at))
			);
			any = v128.or(any, i16x8.extend_low_i8x16_u(d));
		}
		blocks |= i32x4.bitmask(i32x4.ne(any, zero)) << (row * 4);
	}
	return blocks;
}

/**
 * Find where the filtered output still differs from the source. A ring of equal macroblocks around
 * the differences shows that the filter carried them no further.
 */
export function endFilter(p: Picture, job: Job, frame: Frame): i32 {
	const width = p.mbWidth;
	const height = p.mbHeight;
	const changed = frame.changed;
	const filled = frame.filled;
	memory.fill(changed, 0, p.mbCount << 1);
	memory.fill(filled, 0, p.mbCount);
	let left = width;
	let right = 0;
	let top = height;
	let bottom = 0;
	let mb = 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++, mb++) {
			if (!isSet(job.used, mb)) continue;
			store<u8>(filled + mb, 1);
			const blocks = differentBlocks(frame.source, frame.output, x, y);
			if (blocks == 0) continue;
			if (!isSet(job.near, mb)) return PLAN_TOO_SMALL;
			store<u16>(changed + (mb << 1), blocks);
			left = min(left, x);
			right = max(right, x + 1);
			top = min(top, y);
			bottom = y + 1;
		}
	}
	frame.left = left * 16;
	frame.top = top * 16;
	frame.right = right * 16;
	frame.bottom = bottom * 16;
	if (right == 0) {
		// Where nothing differs, the source serves for both.
		frame.output = frame.source;
		frame.filled = 0;
		frame.changed = 0;
	}
	return DONE;
}
