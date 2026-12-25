/**
 * WebAssembly SIMD hot loops for the monochrome tone transcoder:
 * - `reconstructToneSource`: exact luma + single-plane weighted chroma `W` source reconstruction.
 * - `toneMapLuma` / `toneMapLumaW`: limited-range BT.709 4:2:0 (or `Y + W`) to tone-mapped luma.
 * - `prepareToneOutput`: bulk-copy reused source syntax into the output picture.
 * - `encodeToneSlice`: fused per-MB tone map (`target == 0`), matched `P_SKIP(0,0)` skip,
 *   luma-only inter prediction, 16-row SIMD active block selection, 4x4 forward transform,
 *   quantisation, DC transforms, and paired 4x4 inverse residual update.
 */

import { predictInterLuma } from './inter';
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
	COEF_CR_DC,
	COEF_LUMA_DC,
	I_16X16,
	I_4X4,
	I_PCM,
	NZ_CB,
	NZ_CB_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_16X8,
	P_8X16,
	P_SKIP,
	Picture,
	Planes,
	SUB_4X4,
	SUB_4X8,
	SUB_8X4,
	blkToRas,
	chromaQp,
	parameters
} from './layout';
import { skipVector, sliceFlags } from './motion-vectors';
import { addChromaResidual, addLumaResidual } from './reconstruct';
import {
	QP_DIV6,
	QP_MOD6,
	SCALE_C02,
	SCALE_C13,
	SCALE_EVEN,
	addDc4x4,
	addResidual4x4Pair,
	addResidual4x4Scaled
} from './transform';

@external('env', 'growCoefs')
declare function growCoefs(): void;

export const ROUND_INTER = 15;
export const ROUND_INTRA = 20;
const MIN_QP = 18;
const MIN_PATCH_QP = 16;
const BASE_MAX_QP = 26;
const MAX_PATCH_QP = 22;
const HARD_MAX_QP = 34;

/** Even-even, odd-odd, mixed forward quantisation multipliers by QP % 6. */
const QUANT_CLASS: usize = memory.data<u16>([
	13107, 5243, 8066,
	11916, 4660, 7490,
	10082, 4194, 6554,
	9362, 3647, 5825,
	8192, 3355, 5243,
	7282, 2893, 4559
]);

/** Zigzag position classes: 0 = even, 1 = odd, 2 = mixed. */
const ZZ_CLASS: usize = memory.data<u8>([
	0, 2, 2, 0, 1, 0, 2, 2, 2, 2, 1, 0, 1, 2, 2, 1
]);

/** Raster position of each 4x4 zigzag scan position. */
const ZIGZAG_4X4: usize = memory.data<u8>([
	0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15
]);

/** Precomputed i32x4 quantiser multiplier tables: 6 * 16 * 4 = 384 bytes, 16-byte aligned. */
const QUANT_ZZ: usize = memory.data(6 * 64, 16);
export const ZERO_SAD_INTER: usize = memory.data(52 * 2, 16);
export const ZERO_SAD_INTRA: usize = memory.data(52 * 2, 16);

/** Scratch for Intra16x16 / chroma DC transforms and temporary 4x4 levels. */
export const toneDcs: usize = memory.data(64, 16);
export const tempBlock: usize = memory.data(32, 16);

const EARLIER_TOP_RIGHT = 0x5750;

export function buildToneTables(): void {
	for (let rem = 0; rem < 6; rem++) {
		const cBase = QUANT_CLASS + rem * 6;
		const qBase = QUANT_ZZ + rem * 64;
		for (let i = 0; i < 16; i++) {
			const cls = <i32>load<u8>(ZZ_CLASS + i);
			store<i32>(qBase + (i << 2), <i32>load<u16>(cBase + (cls << 1)));
		}
	}
	for (let qp = 0; qp < 52; qp++) {
		const rem = qp % 6;
		const shift = 15 + qp / 6;
		const one = 1 << shift;
		const qe = <i32>load<u16>(QUANT_CLASS + rem * 6);
		const qo = <i32>load<u16>(QUANT_CLASS + rem * 6 + 2);
		const qm = <i32>load<u16>(QUANT_CLASS + rem * 6 + 4);
		const numInter = one - (ROUND_INTER << (shift - 6)) - 1;
		const zInter = min(numInter / qe, min(numInter / (qm << 1), numInter / (qo << 2)));
		store<u16>(ZERO_SAD_INTER + (qp << 1), <u16>zInter);
		const numIntra = one - (ROUND_INTRA << (shift - 6)) - 1;
		const zIntra = min(numIntra / qe, min(numIntra / (qm << 1), numIntra / (qo << 2)));
		store<u16>(ZERO_SAD_INTRA + (qp << 1), <u16>zIntra);
	}
}

/** Bulk-copy reused source syntax into `out` and reset per-macroblock coding fields. */
export function prepareToneOutput(src: Picture, out: Picture): void {
	const n = <usize>out.mbCount;
	out.coefEnd = 0;
	memory.fill(out.nonZero, 0, n * NZ_PER_MB);
	memory.fill(out.transform8x8, 0, n);
	memory.fill(out.intraChromaMode, 0, n);
	memory.fill(out.coefStart, 0xff, n << 2);
	memory.fill(out.cbp, 0, n);
	memory.copy(out.kind, src.kind, n);
	memory.copy(out.slice, src.slice, n);
	memory.copy(out.ref, src.ref, n << 2);
	memory.copy(out.mv, src.mv, n << 6);
	memory.copy(out.sub, src.sub, n << 2);
	memory.copy(out.intraMode, src.intraMode, n << 4);
	memory.copy(out.intra16Mode, src.intra16Mode, n);
}

// @ts-ignore: decorator
@inline
function refPlanes(at: usize, lists: usize): Planes {
	return changetype<Planes>(load<usize>(lists + (<usize>load<u8>(at) << 2)));
}

// --- Tone mapping (full-frame and per-MB L1-hot fused path) ---

// @ts-ignore: decorator
@inline
function map4Pair(
	src0: usize,
	src1: usize,
	dst0: usize,
	dst1: usize,
	l0: usize,
	l1: usize
): void {
	const a0 = <u32>load<u8>(l0 + load<u8>(src0));
	const a1 = <u32>load<u8>(l0 + load<u8>(src0, 1));
	const a2 = <u32>load<u8>(l1 + load<u8>(src0, 2));
	const a3 = <u32>load<u8>(l1 + load<u8>(src0, 3));
	store<u32>(dst0, a0 | (a1 << 8) | (a2 << 16) | (a3 << 24));

	const b0 = <u32>load<u8>(l0 + load<u8>(src1));
	const b1 = <u32>load<u8>(l0 + load<u8>(src1, 1));
	const b2 = <u32>load<u8>(l1 + load<u8>(src1, 2));
	const b3 = <u32>load<u8>(l1 + load<u8>(src1, 3));
	store<u32>(dst1, b0 | (b1 << 8) | (b2 << 16) | (b3 << 24));
}

/**
 * Map a limited-range BT.709 4:2:0 plane `src` into tone-mapped luma `dstY`.
 * `cb` and `cr` are 9-bit fixed-point weights (denominator 512).
 * `paddedLuma` holds 512 bytes with `paddedLuma[128 + g] = luma[clamp(g, 0, 255)]`.
 */
export function toneMapLuma(
	src: Planes,
	dstY: usize,
	cb: i32,
	cr: i32,
	paddedLuma: usize
): void {
	const width = src.width;
	const height = src.height;
	const cw = width >> 1;
	const ch = height >> 1;
	const srcY = src.y;
	const srcU = src.u;
	const srcV = src.v;
	const vCb = i16x8.splat(<i16>cb);
	const vCr = i16x8.splat(<i16>cr);
	const c128 = i16x8.splat(128);
	const c256 = i16x8.splat(256);

	for (let cy = 0; cy < ch; cy++) {
		const uRow = srcU + <usize>(cy * cw);
		const vRow = srcV + <usize>(cy * cw);
		let y0 = srcY + <usize>((cy << 1) * width);
		let y1 = y0 + <usize>width;
		let d0 = dstY + <usize>((cy << 1) * width);
		let d1 = d0 + <usize>width;

		for (let cx = 0; cx < cw; cx += 8, y0 += 16, y1 += 16, d0 += 16, d1 += 16) {
			const u8 = i16x8.extend_low_i8x16_u(v128.load64_zero(uRow + <usize>cx));
			const v8 = i16x8.extend_low_i8x16_u(v128.load64_zero(vRow + <usize>cx));
			const delta = i16x8.shr_s(
				i16x8.add(
					i16x8.add(i16x8.mul(i16x8.sub(u8, c128), vCb), i16x8.mul(i16x8.sub(v8, c128), vCr)),
					c256
				),
				9
			);
			const base = i16x8.add(delta, c128);

			map4Pair(
				y0,
				y1,
				d0,
				d1,
				paddedLuma + <usize>i16x8.extract_lane_u(base, 0),
				paddedLuma + <usize>i16x8.extract_lane_u(base, 1)
			);
			map4Pair(
				y0 + 4,
				y1 + 4,
				d0 + 4,
				d1 + 4,
				paddedLuma + <usize>i16x8.extract_lane_u(base, 2),
				paddedLuma + <usize>i16x8.extract_lane_u(base, 3)
			);
			map4Pair(
				y0 + 8,
				y1 + 8,
				d0 + 8,
				d1 + 8,
				paddedLuma + <usize>i16x8.extract_lane_u(base, 4),
				paddedLuma + <usize>i16x8.extract_lane_u(base, 5)
			);
			map4Pair(
				y0 + 12,
				y1 + 12,
				d0 + 12,
				d1 + 12,
				paddedLuma + <usize>i16x8.extract_lane_u(base, 6),
				paddedLuma + <usize>i16x8.extract_lane_u(base, 7)
			);
		}
	}
}

// --- Luma-only inter macroblock helper ---

function predictInterLumaMacroblock(
	p: Picture,
	mb: i32,
	kind: i32,
	x: i32,
	y: i32,
	lists: usize,
	out: Planes
): void {
	const v = p.mv + (mb << 6);
	const r = p.ref + (mb << 2);
	if (kind <= P_16X16) {
		predictInterLuma(refPlanes(r, lists), x, y, 16, 16, load<i16>(v), load<i16>(v + 2), out, x, y);
	} else if (kind == P_16X8) {
		predictInterLuma(refPlanes(r, lists), x, y, 16, 8, load<i16>(v), load<i16>(v + 2), out, x, y);
		predictInterLuma(
			refPlanes(r + 2, lists),
			x,
			y + 8,
			16,
			8,
			load<i16>(v + 32),
			load<i16>(v + 34),
			out,
			x,
			y + 8
		);
	} else if (kind == P_8X16) {
		predictInterLuma(refPlanes(r, lists), x, y, 8, 16, load<i16>(v), load<i16>(v + 2), out, x, y);
		predictInterLuma(
			refPlanes(r + 1, lists),
			x + 8,
			y,
			8,
			16,
			load<i16>(v + 8),
			load<i16>(v + 10),
			out,
			x + 8,
			y
		);
	} else {
		for (let b8 = 0; b8 < 4; b8++) {
			const sub = <i32>load<u8>(p.sub + (mb << 2) + b8);
			const from = refPlanes(r + b8, lists);
			const w = sub == SUB_4X8 || sub == SUB_4X4 ? 4 : 8;
			const h = sub == SUB_8X4 || sub == SUB_4X4 ? 4 : 8;
			const bx = (b8 & 1) * 8;
			const by = (b8 >> 1) * 8;
			for (let py = by; py < by + 8; py += h) {
				for (let px = bx; px < bx + 8; px += w) {
					const at = v + ((py + (px >> 2)) << 2);
					predictInterLuma(
						from,
						x + px,
						y + py,
						w,
						h,
						load<i16>(at),
						load<i16>(at + 2),
						out,
						x + px,
						y + py
					);
				}
			}
		}
	}
}

// --- Intra helpers & residual coding ---

// @ts-ignore: decorator
@inline
function usable(p: Picture, mb: i32, neighbour: i32): bool {
	return (
		load<u8>(p.slice + neighbour) == load<u8>(p.slice + mb) &&
		(parameters.constrainedIntraPred == 0 || <i32>load<u8>(p.kind + neighbour) >= I_4X4)
	);
}

export function intraNeighbours(p: Picture, mb: i32, column: i32): i32 {
	const width = p.mbWidth;
	let bits = 0;
	if (column > 0 && usable(p, mb, mb - 1)) bits |= AVAILABLE_LEFT;
	if (mb < width) return bits;
	if (usable(p, mb, mb - width)) bits |= AVAILABLE_TOP;
	if (column > 0 && usable(p, mb, mb - width - 1)) bits |= AVAILABLE_TOP_LEFT;
	if (column + 1 < width && usable(p, mb, mb - width + 1)) bits |= AVAILABLE_TOP_RIGHT;
	return bits;
}

// @ts-ignore: decorator
@inline
export function blockNeighbours4x4(outer: i32, ras: i32): i32 {
	const x = ras & 3;
	const y = ras >> 2;
	const left = x > 0 || (outer & AVAILABLE_LEFT) != 0;
	const top = y > 0 || (outer & AVAILABLE_TOP) != 0;
	const topLeft =
		x > 0 ? top : y > 0 ? (outer & AVAILABLE_LEFT) != 0 : (outer & AVAILABLE_TOP_LEFT) != 0;
	const innerTopRight = ((EARLIER_TOP_RIGHT >> ras) & 1) != 0;
	const topRight =
		y > 0 ? innerTopRight : x < 3 ? top : (outer & AVAILABLE_TOP_RIGHT) != 0;
	return (
		(left ? AVAILABLE_LEFT : 0) |
		(top ? AVAILABLE_TOP : 0) |
		(topRight ? AVAILABLE_TOP_RIGHT : 0) |
		(topLeft ? AVAILABLE_TOP_LEFT : 0)
	);
}

/** Flat staging buffer for one macroblock's levels before packing non-zero blocks into `out.coefs`. */
export const toneLevels: usize = memory.data(COEFS_PER_MB * 2, 64);

// @ts-ignore: decorator
@inline
export function ensureCoefRoom(p: Picture, need: i32): i32 {
	const start = p.coefEnd;
	if (start + need > p.coefCapacity) growCoefs();
	return start;
}

/** Pack non-zero luma blocks of `mb` from `toneLevels` into `p.coefs`. */
export function packLumaLevels(p: Picture, mb: i32, isI16: bool): void {
	const start = ensureCoefRoom(p, COEFS_PER_MB);
	let dst = p.coefs + (<usize>start << 1);
	const counts = p.nonZero + mb * NZ_PER_MB;
	if (isI16 && load<u8>(counts + NZ_LUMA_DC) != 0) {
		v128.store(dst, v128.load(toneLevels + COEF_LUMA_DC * 2));
		v128.store(dst, v128.load(toneLevels + COEF_LUMA_DC * 2, 16), 16);
		dst += 32;
	}
	let nzLuma = i8x16.bitmask(i8x16.ne(v128.load(counts), i8x16.splat(0)));
	while (nzLuma != 0) {
		const blk = ctz<i32>(nzLuma);
		nzLuma &= nzLuma - 1;
		const src = toneLevels + (blk << 5);
		v128.store(dst, v128.load(src));
		v128.store(dst, v128.load(src, 16), 16);
		dst += 32;
	}
	store<i32>(p.coefStart + (mb << 2), start);
	p.coefEnd = <i32>((dst - p.coefs) >> 1);
}

// @ts-ignore: decorator
@inline
function absDiffU8(a: v128, b: v128): v128 {
	return i8x16.sub(i8x16.max_u(a, b), i8x16.min_u(a, b));
}

/**
 * Single 16-row SIMD pass over a 16x16 macroblock returning a 16-bit bitmask (bit `ras`) of 4x4
 * blocks whose exact SAD exceeds `zeroSad`. Returns 0 if every pixel is within `mbLimit`.
 */
export function activeBlocksSadMask(
	src: usize,
	srcStride: usize,
	pred: usize,
	predStride: usize,
	zeroSad: i32,
	mbLimit: i32
): i32 {
	const vZero = i32x4.splat(zeroSad);
	const ss2 = srcStride << 1;
	const ss3 = ss2 + srcStride;
	const ss4 = srcStride << 2;
	const ps2 = predStride << 1;
	const ps3 = ps2 + predStride;
	const ps4 = predStride << 2;
	let mask = 0;
	let allMax = v128.splat<u8>(0);

	for (let by = 0; by < 16; by += 4, src += ss4, pred += ps4) {
		const d0 = absDiffU8(v128.load(src), v128.load(pred));
		const d1 = absDiffU8(v128.load(src + srcStride), v128.load(pred + predStride));
		const d2 = absDiffU8(v128.load(src + ss2), v128.load(pred + ps2));
		const d3 = absDiffU8(v128.load(src + ss3), v128.load(pred + ps3));
		if (mbLimit != 0) {
			allMax = i8x16.max_u(allMax, i8x16.max_u(i8x16.max_u(d0, d1), i8x16.max_u(d2, d3)));
		}
		const sum01 = i16x8.add(i16x8.extadd_pairwise_i8x16_u(d0), i16x8.extadd_pairwise_i8x16_u(d1));
		const sum23 = i16x8.add(i16x8.extadd_pairwise_i8x16_u(d2), i16x8.extadd_pairwise_i8x16_u(d3));
		const sad4 = i32x4.extadd_pairwise_i16x8_u(i16x8.add(sum01, sum23));
		mask |= i32x4.bitmask(i32x4.gt_u(sad4, vZero)) << by;
	}
	if (mbLimit != 0 && !v128.any_true(i8x16.gt_u(allMax, i8x16.splat(<u8>mbLimit)))) return 0;
	return mask;
}

/**
 * Fused 16x16 integer-pel reference copy into `pred` plus exact 4x4 SAD active-block mask against
 * `src`. Avoids re-reading the newly written prediction from memory.
 */
function copyAndActiveBlocksMask(
	ref: usize,
	src: usize,
	srcStride: usize,
	pred: usize,
	predStride: usize,
	zeroSad: i32,
	mbLimit: i32
): i32 {
	const vZero = i32x4.splat(zeroSad);
	const ss2 = srcStride << 1;
	const ss3 = ss2 + srcStride;
	const ss4 = srcStride << 2;
	const ps2 = predStride << 1;
	const ps3 = ps2 + predStride;
	const ps4 = predStride << 2;
	let mask = 0;
	let allMax = v128.splat<u8>(0);

	for (let by = 0; by < 16; by += 4, ref += ps4, src += ss4, pred += ps4) {
		const p0 = v128.load(ref);
		v128.store(pred, p0);
		const d0 = absDiffU8(v128.load(src), p0);

		const p1 = v128.load(ref + predStride);
		v128.store(pred + predStride, p1);
		const d1 = absDiffU8(v128.load(src + srcStride), p1);

		const p2 = v128.load(ref + ps2);
		v128.store(pred + ps2, p2);
		const d2 = absDiffU8(v128.load(src + ss2), p2);

		const p3 = v128.load(ref + ps3);
		v128.store(pred + ps3, p3);
		const d3 = absDiffU8(v128.load(src + ss3), p3);

		if (mbLimit != 0) {
			allMax = i8x16.max_u(allMax, i8x16.max_u(i8x16.max_u(d0, d1), i8x16.max_u(d2, d3)));
		}
		const sum01 = i16x8.add(i16x8.extadd_pairwise_i8x16_u(d0), i16x8.extadd_pairwise_i8x16_u(d1));
		const sum23 = i16x8.add(i16x8.extadd_pairwise_i8x16_u(d2), i16x8.extadd_pairwise_i8x16_u(d3));
		const sad4 = i32x4.extadd_pairwise_i16x8_u(i16x8.add(sum01, sum23));
		mask |= i32x4.bitmask(i32x4.gt_u(sad4, vZero)) << by;
	}
	if (mbLimit != 0 && !v128.any_true(i8x16.gt_u(allMax, i8x16.splat(<u8>mbLimit)))) return 0;
	return mask;
}

/**
 * Single 16-row SIMD pass for Intra16x16: writes all 16 signed 4x4 DC sums to `toneDcs` and
 * returns a 16-bit mask (bit `ras`) of blocks whose residual span `max - min` exceeds `acSpan`.
 */
export function intra16DcAndAcMask(
	src: usize,
	srcStride: usize,
	pred: usize,
	predStride: usize,
	acSpan: i32
): i32 {
	const vSpan = i16x8.splat(<i16>acSpan);
	let mask = 0;
	for (let by = 0; by < 4; by++) {
		const t0 = v128.load(src);
		const p0 = v128.load(pred);
		let dL = i16x8.sub(i16x8.extend_low_i8x16_u(t0), i16x8.extend_low_i8x16_u(p0));
		let dR = i16x8.sub(i16x8.extend_high_i8x16_u(t0), i16x8.extend_high_i8x16_u(p0));
		let sumL = dL;
		let minL = dL;
		let maxL = dL;
		let sumR = dR;
		let minR = dR;
		let maxR = dR;
		src += srcStride;
		pred += predStride;

		for (let r = 1; r < 4; r++, src += srcStride, pred += predStride) {
			const tr = v128.load(src);
			const pr = v128.load(pred);
			dL = i16x8.sub(i16x8.extend_low_i8x16_u(tr), i16x8.extend_low_i8x16_u(pr));
			dR = i16x8.sub(i16x8.extend_high_i8x16_u(tr), i16x8.extend_high_i8x16_u(pr));
			sumL = i16x8.add(sumL, dL);
			minL = i16x8.min_s(minL, dL);
			maxL = i16x8.max_s(maxL, dL);
			sumR = i16x8.add(sumR, dR);
			minR = i16x8.min_s(minR, dR);
			maxR = i16x8.max_s(maxR, dR);
		}

		const sL2 = i32x4.extadd_pairwise_i16x8_s(sumL);
		const sR2 = i32x4.extadd_pairwise_i16x8_s(sumR);
		const dc4 = i32x4.add(
			i32x4.shuffle(sL2, sR2, 0, 2, 4, 6),
			i32x4.shuffle(sL2, sR2, 1, 3, 5, 7)
		);
		v128.store(toneDcs + (by << 4), dc4);

		const mL1 = i16x8.max_s(maxL, i16x8.shuffle(maxL, maxL, 1, 0, 3, 2, 5, 4, 7, 6));
		const mL2 = i16x8.max_s(mL1, i32x4.shuffle(mL1, mL1, 1, 0, 3, 2));
		const nL1 = i16x8.min_s(minL, i16x8.shuffle(minL, minL, 1, 0, 3, 2, 5, 4, 7, 6));
		const nL2 = i16x8.min_s(nL1, i32x4.shuffle(nL1, nL1, 1, 0, 3, 2));

		const mR1 = i16x8.max_s(maxR, i16x8.shuffle(maxR, maxR, 1, 0, 3, 2, 5, 4, 7, 6));
		const mR2 = i16x8.max_s(mR1, i32x4.shuffle(mR1, mR1, 1, 0, 3, 2));
		const nR1 = i16x8.min_s(minR, i16x8.shuffle(minR, minR, 1, 0, 3, 2, 5, 4, 7, 6));
		const nR2 = i16x8.min_s(nR1, i32x4.shuffle(nR1, nR1, 1, 0, 3, 2));

		const spanL = i16x8.sub(mL2, nL2);
		const spanR = i16x8.sub(mR2, nR2);
		const spans = i16x8.shuffle(spanL, spanR, 0, 4, 8, 12, 0, 4, 8, 12);
		mask |= (i16x8.bitmask(i16x8.gt_s(spans, vSpan)) & 15) << (by << 2);
	}
	return mask;
}

// @ts-ignore: decorator
@inline
function quant4(v: v128, qMul: v128, vOffset: v128, shift: i32): v128 {
	const sign = i32x4.shr_s(v, 31);
	const q = i32x4.shr_s(i32x4.add(i32x4.mul(i32x4.abs(v), qMul), vOffset), shift);
	return i32x4.sub(v128.xor(q, sign), sign);
}

/**
 * SIMD 4x4 forward integer transform and quantisation.
 */
export function codeBlock4x4Simd(
	src: usize,
	srcStride: usize,
	pred: usize,
	predStride: usize,
	qp: i32,
	rounding: i32,
	zeroSad: i32,
	fastLimit: i32,
	dstLevels: usize,
	acOnly: bool,
	checkZero: bool,
	dcOut: usize
): i32 {
	const t01 = i16x8.extend_low_i8x16_u(v128.load32_lane(src + srcStride, v128.load32_zero(src), 1));
	const o01 = i16x8.extend_low_i8x16_u(v128.load32_lane(pred + predStride, v128.load32_zero(pred), 1));
	const d01 = i16x8.sub(t01, o01);
	const s2 = src + (srcStride << 1);
	const p2 = pred + (predStride << 1);
	const t23 = i16x8.extend_low_i8x16_u(v128.load32_lane(s2 + srcStride, v128.load32_zero(s2), 1));
	const o23 = i16x8.extend_low_i8x16_u(v128.load32_lane(p2 + predStride, v128.load32_zero(p2), 1));
	const d23 = i16x8.sub(t23, o23);

	if (checkZero) {
		const a01 = i16x8.abs(d01);
		const a23 = i16x8.abs(d23);
		const maxD = i16x8.max_s(a01, a23);
		if (!v128.any_true(i16x8.gt_s(maxD, i16x8.splat(<i16>fastLimit)))) return 0;
		const sum8 = i16x8.add(a01, a23);
		const sum4 = i16x8.add(sum8, i64x2.shuffle(sum8, sum8, 1, 0));
		const sum2 = i16x8.add(sum4, i32x4.shuffle(sum4, sum4, 1, 0, 3, 2));
		const sad = <i32>i16x8.extract_lane_u(sum2, 0) + <i32>i16x8.extract_lane_u(sum2, 1);
		if (sad <= zeroSad) return 0;
	} else if (acOnly && dcOut != 0 && !v128.any_true(v128.or(d01, d23))) {
		store<i32>(dcOut, 0);
		return 0;
	}

	const d32 = i64x2.shuffle(d23, d23, 1, 0);
	const sum1 = i16x8.add(d01, d32);
	const dif1 = i16x8.sub(d01, d32);
	const sum1s = i64x2.shuffle(sum1, sum1, 1, 0);
	const dif1s = i64x2.shuffle(dif1, dif1, 1, 0);
	const v0 = i16x8.add(sum1, sum1s);
	const v2 = i16x8.sub(sum1, sum1s);
	const v1 = i16x8.add(i16x8.shl(dif1, 1), dif1s);
	const v3 = i16x8.sub(dif1, i16x8.shl(dif1s, 1));
	const v01 = i64x2.shuffle(v0, v1, 0, 2);
	const v23 = i64x2.shuffle(v2, v3, 0, 2);

	const tr0 = i16x8.shuffle(v01, v23, 0, 4, 8, 12, 1, 5, 9, 13);
	const tr1 = i16x8.shuffle(v01, v23, 2, 6, 10, 14, 3, 7, 11, 15);

	const tr1s = i64x2.shuffle(tr1, tr1, 1, 0);
	const sum2 = i16x8.add(tr0, tr1s);
	const dif2 = i16x8.sub(tr0, tr1s);
	const sum2s = i64x2.shuffle(sum2, sum2, 1, 0);
	const dif2s = i64x2.shuffle(dif2, dif2, 1, 0);
	const w0 = i16x8.add(sum2, sum2s);
	const w2 = i16x8.sub(sum2, sum2s);
	const w1 = i16x8.add(i16x8.shl(dif2, 1), dif2s);
	const w3 = i16x8.sub(dif2, i16x8.shl(dif2s, 1));
	const w01 = i64x2.shuffle(w0, w1, 0, 2);
	const w23 = i64x2.shuffle(w2, w3, 0, 2);

	const z0 = i16x8.shuffle(w01, w23, 0, 4, 1, 2, 5, 8, 12, 9);
	const z1 = i16x8.shuffle(w01, w23, 6, 3, 7, 10, 13, 14, 11, 15);
	if (dcOut != 0) store<i32>(dcOut, i16x8.extract_lane_s(z0, 0));

	const rem = <i32>load<u8>(QP_MOD6 + qp);
	const shift = 15 + <i32>load<u8>(QP_DIV6 + qp);
	const vOffset = i32x4.splat(rounding << (shift - 6));
	const qBase = QUANT_ZZ + rem * 64;

	const q0 = quant4(i32x4.extend_low_i16x8_s(z0), v128.load(qBase), vOffset, shift);
	const q1 = quant4(i32x4.extend_high_i16x8_s(z0), v128.load(qBase, 16), vOffset, shift);
	const q2 = quant4(i32x4.extend_low_i16x8_s(z1), v128.load(qBase, 32), vOffset, shift);
	const q3 = quant4(i32x4.extend_high_i16x8_s(z1), v128.load(qBase, 48), vOffset, shift);

	let out0 = i16x8.narrow_i32x4_s(q0, q1);
	const out1 = i16x8.narrow_i32x4_s(q2, q3);
	if (acOnly) out0 = i16x8.replace_lane(out0, 0, 0);

	const zero = i16x8.splat(0);
	const mask = i16x8.bitmask(i16x8.ne(out0, zero)) | (i16x8.bitmask(i16x8.ne(out1, zero)) << 8);
	if (mask == 0) return 0;
	v128.store(dstLevels, out0);
	v128.store(dstLevels, out1, 16);
	return popcnt<i32>(mask);
}

// @ts-ignore: decorator
@inline
function quantiseDc(w: i32, qp: i32, rounding: i32): i32 {
	const shift = 16 + <i32>load<u8>(QP_DIV6 + qp);
	const q = <i32>load<u16>(QUANT_CLASS + <i32>load<u8>(QP_MOD6 + qp) * 6);
	const abs = w < 0 ? -w : w;
	const level = (abs * q + (rounding << (shift - 6))) >> shift;
	return w < 0 ? -level : level;
}

/** 4x4 Hadamard and quantisation for Intra16x16 luma DC. */
export function forwardLumaDc(dc: usize, qp: i32, rounding: i32, levels: usize): i32 {
	for (let i = 0; i < 16; i += 4) {
		const a = load<i32>(dc + (i << 2)) + load<i32>(dc + ((i + 1) << 2));
		const b = load<i32>(dc + (i << 2)) - load<i32>(dc + ((i + 1) << 2));
		const c = load<i32>(dc + ((i + 2) << 2)) + load<i32>(dc + ((i + 3) << 2));
		const d = load<i32>(dc + ((i + 2) << 2)) - load<i32>(dc + ((i + 3) << 2));
		store<i32>(dc + (i << 2), a + c);
		store<i32>(dc + ((i + 1) << 2), a - c);
		store<i32>(dc + ((i + 2) << 2), b - d);
		store<i32>(dc + ((i + 3) << 2), b + d);
	}
	for (let i = 0; i < 4; i++) {
		const a = load<i32>(dc + (i << 2)) + load<i32>(dc + ((i + 4) << 2));
		const b = load<i32>(dc + (i << 2)) - load<i32>(dc + ((i + 4) << 2));
		const c = load<i32>(dc + ((i + 8) << 2)) + load<i32>(dc + ((i + 12) << 2));
		const d = load<i32>(dc + ((i + 8) << 2)) - load<i32>(dc + ((i + 12) << 2));
		store<i32>(dc + (i << 2), a + c);
		store<i32>(dc + ((i + 4) << 2), a - c);
		store<i32>(dc + ((i + 8) << 2), b - d);
		store<i32>(dc + ((i + 12) << 2), b + d);
	}
	let count = 0;
	for (let i = 0; i < 16; i++) {
		const ras = <i32>load<u8>(ZIGZAG_4X4 + i);
		const level = quantiseDc((load<i32>(dc + (ras << 2)) + 1) >> 1, qp, rounding);
		store<i16>(levels + (i << 1), <i16>level);
		if (level != 0) count++;
	}
	return count;
}

/** 2x2 Hadamard and quantisation for one chroma plane's DCs. */
function forwardChromaDc(dc: usize, qp: i32, rounding: i32, levels: usize): i32 {
	const a = load<i32>(dc);
	const b = load<i32>(dc + 4);
	const c = load<i32>(dc + 8);
	const d = load<i32>(dc + 12);
	const l0 = quantiseDc(a + b + c + d, qp, rounding);
	const l1 = quantiseDc(a - b + c - d, qp, rounding);
	const l2 = quantiseDc(a + b - c - d, qp, rounding);
	const l3 = quantiseDc(a - b - c + d, qp, rounding);
	store<i16>(levels, <i16>l0);
	store<i16>(levels + 2, <i16>l1);
	store<i16>(levels + 4, <i16>l2);
	store<i16>(levels + 6, <i16>l3);
	return (l0 != 0 ? 1 : 0) + (l1 != 0 ? 1 : 0) + (l2 != 0 ? 1 : 0) + (l3 != 0 ? 1 : 0);
}

/** Code both chroma planes of `mb` towards `target.u/v` against predictions already in `planes`. */
export function codeChromaMb(
	out: Picture,
	mb: i32,
	qp: i32,
	rounding: i32,
	target: Planes,
	planes: Planes,
	cpos: usize,
	cs: usize
): i32 {
	const counts = out.nonZero + mb * NZ_PER_MB;
	let coded = 0;

	for (let plane = 0; plane < 2; plane++) {
		const tBase = (plane == 0 ? target.u : target.v) + cpos;
		const pBase = (plane == 0 ? planes.u : planes.v) + cpos;
		const ownQp = chromaQp(
			qp,
			plane == 0 ? parameters.chromaQpOffset : parameters.secondChromaQpOffset
		);
		for (let b = 0; b < 4; b++) {
			const off = <usize>(b >> 1) * 4 * cs + (b & 1) * 4;
			const count = codeBlock4x4Simd(
				tBase + off,
				cs,
				pBase + off,
				cs,
				ownQp,
				rounding,
				0,
				0,
				tempBlock,
				true,
				false,
				toneDcs + (b << 2)
			);
			if (count != 0) {
				const at = toneLevels + (COEF_CHROMA_AC + (plane * 4 + b) * 16) * 2;
				v128.store(at, v128.load(tempBlock));
				v128.store(at, v128.load(tempBlock, 16), 16);
				store<u8>(counts + NZ_CB + plane * 4 + b, <u8>count);
				coded = 2;
			}
		}
		const dcCount = forwardChromaDc(toneDcs, ownQp, rounding, tempBlock);
		if (dcCount != 0) {
			const dcAt = toneLevels + (plane == 0 ? COEF_CB_DC : COEF_CR_DC) * 2;
			store<u64>(dcAt, load<u64>(tempBlock));
			store<u8>(counts + NZ_CB_DC + plane, <u8>dcCount);
			if (coded == 0) coded = 1;
		}
	}

	if (coded != 0) {
		const start = ensureCoefRoom(out, 136);
		if (load<i32>(out.coefStart + (mb << 2)) < 0) store<i32>(out.coefStart + (mb << 2), start);
		let dst = out.coefs + (<usize>start << 1);
		if (load<u8>(counts + NZ_CB_DC) != 0) {
			store<u64>(dst, load<u64>(toneLevels + COEF_CB_DC * 2));
			dst += 8;
		}
		if (load<u8>(counts + NZ_CB_DC + 1) != 0) {
			store<u64>(dst, load<u64>(toneLevels + COEF_CR_DC * 2));
			dst += 8;
		}
		let nzChroma = i8x16.bitmask(i8x16.ne(v128.load64_zero(counts + NZ_CB), i8x16.splat(0))) & 0xff;
		while (nzChroma != 0) {
			const idx = ctz<i32>(nzChroma);
			nzChroma &= nzChroma - 1;
			const src = toneLevels + ((COEF_CHROMA_AC + (idx << 4)) << 1);
			v128.store(dst, v128.load(src));
			v128.store(dst, v128.load(src, 16), 16);
			dst += 32;
		}
		out.coefEnd = <i32>((dst - out.coefs) >> 1);
		const cbp = (<i32>load<u8>(out.cbp + mb) & 15) | (coded << 4);
		store<u8>(out.cbp + mb, <u8>cbp);
		store<i8>(out.qp + mb, <i8>qp);
		addChromaResidual(out, mb, 0, planes.u + cpos, cs);
		addChromaResidual(out, mb, 1, planes.v + cpos, cs);
	}
	return coded;
}

/** Copy one 16x16 luma block from `src` to `dst` (both stride `stride`). */
// @ts-ignore: decorator
@inline
function copyLuma16x16(src: usize, dst: usize, stride: usize): void {
	const s2 = stride << 1;
	const s3 = s2 + stride;
	const s4 = stride << 2;
	for (let r = 0; r < 16; r += 4, src += s4, dst += s4) {
		v128.store(dst, v128.load(src));
		v128.store(dst + stride, v128.load(src + stride));
		v128.store(dst + s2, v128.load(src + s2));
		v128.store(dst + s3, v128.load(src + s3));
	}
}

/** Encode one slice of `src` towards `target` into `out` and update `planes`. */
export function encodeToneSlice(
	src: Picture,
	out: Picture,
	target: Planes,
	planes: Planes,
	matched: usize,
	lists: usize,
	firstMb: i32,
	endMb: i32,
	sliceQp: i32,
	rcAdj: i32,
	coverMask: usize,
	chromaMask: usize
): i32 {
	const mbWidth = out.mbWidth;
	const stride = <usize>planes.width;
	const planeWidth = planes.width;
	const planeHeight = planes.height;
	const cs = stride >> 1;
	const tStride: usize = stride;
	const baseMaxQp = BASE_MAX_QP + rcAdj;
	let prevQp = sliceQp;
	let codedMbs = 0;

	let mbX = firstMb % mbWidth;
	let mbY = firstMb / mbWidth;

	for (let mb = firstMb; mb < endMb; mb++) {
		const x = mbX * 16;
		const y = mbY * 16;
		const pos = <usize>y * stride + <usize>x;
		const cpos = <usize>(mbY * 8) * cs + <usize>(mbX * 8);
		const srcKind = <i32>load<u8>(src.kind + mb);

		const covered = coverMask != 0 && load<u8>(coverMask + mb) != 0;
		const needChroma = chromaMask != 0 && load<u8>(chromaMask + mb) != 0;

		let qp = <i32>load<i8>(src.qp + mb) + rcAdj;
		const minQp = covered ? MIN_PATCH_QP : MIN_QP;
		const maxQp = covered ? MAX_PATCH_QP : baseMaxQp;
		if (qp < minQp) qp = minQp;
		else if (qp > maxQp) qp = maxQp;
		if (qp > HARD_MAX_QP) qp = HARD_MAX_QP;

		// Bit-exact fast skip: zero-MV P_SKIP whose source and output were untouched by deblocking
		// and whose prediction already yielded zero residual at `qpPrev <= qp`.
		if (lists != 0 && matched != 0 && srcKind == P_SKIP) {
			const mvAddr = src.mv + (mb << 6);
			const refByte = load<u8>(src.ref + (mb << 2));
			if (refByte == 0 && load<i32>(mvAddr) == 0) {
				const m = <i32>load<u8>(matched + mb);
				if (m != 0 && qp >= m - 1) {
					const ref = refPlanes(src.ref + (mb << 2), lists);
					copyLuma16x16(ref.y + pos, planes.y + pos, stride);
					store<u8>(out.kind + mb, P_SKIP);
					store<i8>(out.qp + mb, <i8>prevQp);
					if (++mbX == mbWidth) {
						mbX = 0;
						mbY++;
					}
					continue;
				}
			}
		}

		const tBase = target.y + pos;

		const counts = out.nonZero + mb * NZ_PER_MB;

		if (srcKind == I_PCM) {
			codedMbs++;
			store<u8>(out.kind + mb, I_PCM);
			store<u8>(out.cbp + mb, 47);
			store<i8>(out.qp + mb, <i8>prevQp);
			memory.fill(counts, 16, NZ_PER_MB);
			const pcmStart = ensureCoefRoom(out, 384);
			out.coefEnd = pcmStart + 384;
			store<i32>(out.coefStart + (mb << 2), pcmStart);
			const levels = out.coefs + (<usize>pcmStart << 1);
			let l = levels;
			for (let row = 0; row < 16; row++) {
				const tAt = tBase + <usize>row * tStride;
				const pAt = planes.y + pos + <usize>row * stride;
				for (let col = 0; col < 16; col++, l += 2) {
					const s = load<u8>(tAt + col);
					store<i16>(l, s);
					store<u8>(pAt + col, s);
				}
			}
			if (needChroma) {
				let lu = levels + 512;
				let lv = levels + 640;
				for (let row = 0; row < 8; row++) {
					const at = cpos + <usize>row * cs;
					for (let col = 0; col < 8; col++, lu += 2, lv += 2) {
						const su = load<u8>(target.u + at + col);
						const sv = load<u8>(target.v + at + col);
						store<i16>(lu, su);
						store<i16>(lv, sv);
						store<u8>(planes.u + at + col, su);
						store<u8>(planes.v + at + col, sv);
					}
				}
			} else {
				for (let i = 256; i < 384; i++) store<i16>(levels + (i << 1), 128);
			}
			if (matched != 0) store<u8>(matched + mb, 0);
		} else if (srcKind >= I_4X4) {
			const avail = intraNeighbours(out, mb, mbX);
			let intraChroma = needChroma;
			if (!intraChroma && chromaMask != 0) {
				const above = mb - mbWidth;
				intraChroma =
					((avail & AVAILABLE_LEFT) != 0 && load<u8>(chromaMask + mb - 1) != 0) ||
					((avail & AVAILABLE_TOP) != 0 && load<u8>(chromaMask + above) != 0) ||
					((avail & AVAILABLE_TOP_LEFT) != 0 && load<u8>(chromaMask + above - 1) != 0) ||
					((avail & AVAILABLE_TOP_RIGHT) != 0 && load<u8>(chromaMask + above + 1) != 0);
				if (intraChroma) store<u8>(chromaMask + mb, 1);
			}
			if (srcKind == I_16X16) {
				codedMbs++;
				store<u8>(out.kind + mb, I_16X16);
				store<i8>(out.qp + mb, <i8>qp);
				prevQp = qp;
				const mode = <i32>load<u8>(out.intra16Mode + mb);
				predictIntra16x16(planes.y + pos, stride, planes.y + pos, stride, mode, avail);
				const acSpan = <i32>load<u16>(ZERO_SAD_INTRA + (qp << 1)) >> 3;
				let acMask = intra16DcAndAcMask(tBase, tStride, planes.y + pos, stride, acSpan);
				let anyAc = 0;
				while (acMask != 0) {
					const ras = ctz<i32>(acMask);
					acMask &= acMask - 1;
					const blk = blkToRas(ras);
					const tOff = <usize>(ras >> 2) * 4 * tStride + (ras & 3) * 4;
					const pOff = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const count = codeBlock4x4Simd(
						tBase + tOff,
						tStride,
						planes.y + pos + pOff,
						stride,
						qp,
						ROUND_INTRA,
						0,
						0,
						toneLevels + (blk << 5),
						true,
						false,
						0
					);
					store<u8>(counts + blk, <u8>count);
					anyAc |= count;
				}
				const dcCount = forwardLumaDc(toneDcs, qp, ROUND_INTRA, toneLevels + COEF_LUMA_DC * 2);
				store<u8>(counts + NZ_LUMA_DC, <u8>dcCount);
				store<u8>(out.cbp + mb, anyAc != 0 ? 15 : 0);
				packLumaLevels(out, mb, true);
				addLumaResidual(out, mb, planes.y + pos, stride);
				if (intraChroma) {
					predictIntraChroma(planes.u + cpos, cs, planes.u + cpos, cs, 0, avail);
					predictIntraChroma(planes.v + cpos, cs, planes.v + cpos, cs, 0, avail);
					codeChromaMb(out, mb, qp, ROUND_INTRA, target, planes, cpos, cs);
				}
			} else {
				store<u8>(out.kind + mb, I_4X4);
				const modeBase = out.intraMode + (mb << 4);
				const zeroSad = <i32>load<u16>(ZERO_SAD_INTRA + (qp << 1));
				const fastLimit = qp >= 26 ? 2 : qp >= 20 ? 1 : 0;
				const qOff = <usize>qp << 2;
				const even = load<i32>(SCALE_EVEN + qOff);
				const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
				const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
				let cbp = 0;
				for (let blk = 0; blk < 16; blk++) {
					const ras = blkToRas(blk);
					const tOff = <usize>(ras >> 2) * 4 * tStride + (ras & 3) * 4;
					const pOff = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const at = planes.y + pos + pOff;
					const bAvail = blockNeighbours4x4(avail, ras);
					predictIntra4x4(at, stride, at, stride, <i32>load<u8>(modeBase + ras), bAvail);
					const count = codeBlock4x4Simd(
						tBase + tOff,
						tStride,
						at,
						stride,
						qp,
						ROUND_INTRA,
						zeroSad,
						fastLimit,
						tempBlock,
						false,
						true,
						0
					);
					if (count == 0) continue;
					const dst = toneLevels + (blk << 5);
					v128.store(dst, v128.load(tempBlock));
					v128.store(dst, v128.load(tempBlock, 16), 16);
					store<u8>(counts + blk, <u8>count);
					cbp |= 1 << (blk >> 2);
					const dc0 = <i32>load<i16>(dst);
					if (count == 1 && dc0 != 0) addDc4x4(dc0 * even, at, stride);
					else addResidual4x4Scaled(dst, count, 0, 0, even, s02, s13, at, stride);
				}
				store<u8>(out.cbp + mb, <u8>cbp);
				if (cbp != 0) packLumaLevels(out, mb, false);
				if (intraChroma) {
					predictIntraChroma(planes.u + cpos, cs, planes.u + cpos, cs, 0, avail);
					predictIntraChroma(planes.v + cpos, cs, planes.v + cpos, cs, 0, avail);
					const cc = codeChromaMb(out, mb, qp, ROUND_INTRA, target, planes, cpos, cs);
					if (cc != 0) cbp |= cc << 4;
				}
				if (cbp != 0) {
					codedMbs++;
					store<i8>(out.qp + mb, <i8>qp);
					prevQp = qp;
				} else {
					store<i8>(out.qp + mb, <i8>prevQp);
				}
			}
			if (matched != 0) store<u8>(matched + mb, 0);
		} else {
			// Inter macroblock.
			const srcRef0 = <i32>load<i8>(src.ref + (mb << 2));
			const mvAddr = src.mv + (mb << 6);
			const srcMv0 = load<i32>(mvAddr);
			const zeroSad = <i32>load<u16>(ZERO_SAD_INTER + (qp << 1));
			const mbLimit = !needChroma && srcKind == P_SKIP && qp >= 20 ? 3 : 0;

			let activeMask: i32;
			if (lists != 0) {
				const mvx = <i32>load<i16>(mvAddr);
				const mvy = <i32>load<i16>(mvAddr + 2);
				if (srcKind <= P_16X16 && ((mvx | mvy) & 3) == 0) {
					const sx = x + (mvx >> 2);
					const sy = y + (mvy >> 2);
					if (sx >= 0 && sy >= 0 && sx + 16 <= planeWidth && sy + 16 <= planeHeight) {
						const ref = refPlanes(src.ref + (mb << 2), lists);
						activeMask = copyAndActiveBlocksMask(
							ref.y + <usize>sy * stride + <usize>sx,
							tBase,
							tStride,
							planes.y + pos,
							stride,
							zeroSad,
							mbLimit
						);
					} else {
						predictInterLumaMacroblock(out, mb, srcKind, x, y, lists, planes);
						activeMask = activeBlocksSadMask(tBase, tStride, planes.y + pos, stride, zeroSad, mbLimit);
					}
				} else {
					predictInterLumaMacroblock(out, mb, srcKind, x, y, lists, planes);
					activeMask = activeBlocksSadMask(tBase, tStride, planes.y + pos, stride, zeroSad, mbLimit);
				}
			} else {
				activeMask = activeBlocksSadMask(tBase, tStride, planes.y + pos, stride, zeroSad, mbLimit);
			}

			let cbp = 0;
			if (activeMask != 0) {
				const qOff = <usize>qp << 2;
				const even = load<i32>(SCALE_EVEN + qOff);
				const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
				const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
				let pendingDst: usize = 0;
				let pendingAt: usize = 0;
				let pendingCount = 0;
				while (activeMask != 0) {
					const ras = ctz<i32>(activeMask);
					activeMask &= activeMask - 1;
					const blk = blkToRas(ras);
					const tOff = <usize>(ras >> 2) * 4 * tStride + (ras & 3) * 4;
					const pOff = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const at = planes.y + pos + pOff;
					const count = codeBlock4x4Simd(
						tBase + tOff,
						tStride,
						at,
						stride,
						qp,
						ROUND_INTER,
						0,
						0,
						tempBlock,
						false,
						false,
						0
					);
					if (count == 0) continue;
					const dst = toneLevels + (blk << 5);
					v128.store(dst, v128.load(tempBlock));
					v128.store(dst, v128.load(tempBlock, 16), 16);
					store<u8>(counts + blk, <u8>count);
					cbp |= 1 << (blk >> 2);
					const dc0 = <i32>load<i16>(dst);
					if (count == 1 && dc0 != 0) {
						addDc4x4(dc0 * even, at, stride);
					} else if (pendingDst == 0) {
						pendingDst = dst;
						pendingAt = at;
						pendingCount = count;
					} else {
						addResidual4x4Pair(pendingDst, dst, false, 0, 0, s02, s13, pendingAt, at, stride);
						pendingDst = 0;
					}
				}
				if (pendingDst != 0) {
					addResidual4x4Scaled(pendingDst, pendingCount, 0, 0, even, s02, s13, pendingAt, stride);
				}
			}
			store<u8>(out.cbp + mb, <u8>cbp);
			if (cbp != 0) packLumaLevels(out, mb, false);
			if (needChroma) {
				const cc = codeChromaMb(out, mb, qp, ROUND_INTER, target, planes, cpos, cs);
				if (cc != 0) cbp |= cc << 4;
			}
			if (cbp == 0) {
				store<i8>(out.qp + mb, <i8>prevQp);
				if (srcKind == P_SKIP) {
					store<u8>(out.kind + mb, P_SKIP);
				} else if (
					srcKind == P_16X16 &&
					srcRef0 == 0 &&
					srcMv0 == skipVector(out, mb, sliceFlags(mb, mbX, firstMb, mbWidth))
				) {
					store<u8>(out.kind + mb, P_SKIP);
				}
				if (matched != 0) store<u8>(matched + mb, srcKind == P_SKIP ? <u8>(qp + 1) : 0);
			} else {
				codedMbs++;
				store<u8>(out.kind + mb, srcKind == P_SKIP ? P_16X16 : srcKind);
				store<i8>(out.qp + mb, <i8>qp);
				prevQp = qp;
				if (matched != 0) store<u8>(matched + mb, 0);
			}
		}

		if (++mbX == mbWidth) {
			mbX = 0;
			mbY++;
		}
	}

	return codedMbs;
}
