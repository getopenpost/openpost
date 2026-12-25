/**
 * WebAssembly SIMD kernels for full-color H.264 transcoding and fresh IDR encoding:
 * - `applyColorLut`: 65x65x65 power-of-2 trilinear limited-range BT.709 YCbCr LUT.
 * - `measureAffineMismatch`: counts IDR samples deviating from a diagonal affine model (clipping check).
 * - `encodeColorSlice`: full-color (Y + Cb + Cr) residual coding reusing source syntax or
 *   selecting fast Intra modes when `forceIntra` is true (IDR / smart-head encoding).
 */

import {
	AVAILABLE_LEFT,
	AVAILABLE_TOP,
	predictIntra16x16,
	predictIntra4x4,
	predictIntraChroma
} from './intra';
import {
	COEF_LUMA_DC,
	I_16X16,
	I_4X4,
	I_PCM,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_SKIP,
	Picture,
	Planes,
	blkToRas
} from './layout';
import { skipVector, sliceFlags } from './motion-vectors';
import { addLumaResidual } from './reconstruct';
import {
	ROUND_INTER,
	ROUND_INTRA,
	ZERO_SAD_INTER,
	ZERO_SAD_INTRA,
	activeBlocksSadMask,
	blockNeighbours4x4,
	codeBlock4x4Simd,
	codeChromaMb,
	ensureCoefRoom,
	forwardLumaDc,
	intra16DcAndAcMask,
	intraNeighbours,
	packLumaLevels,
	tempBlock,
	toneDcs,
	toneLevels
} from './tone';
import {
	SCALE_C02,
	SCALE_C13,
	SCALE_EVEN,
	addDc4x4,
	addResidual4x4Pair,
	addResidual4x4Scaled
} from './transform';

const LUT_S = 65;
const LUT_S2 = LUT_S * LUT_S; // 4225

const MIN_QP = 16;
const BASE_MAX_QP = 26;
const MAX_PATCH_QP = 22;
const MAX_INTRA_QP = 24;
const HARD_MAX_QP = 34;

/** Scratch buffers for fast mode selection in `encodeColorSlice`. */
const candLuma16: usize = memory.data(256, 16);
const candLuma4: usize = memory.data(16, 16);
const candChromaU: usize = memory.data(64, 16);
const candChromaV: usize = memory.data(64, 16);

// @ts-ignore: decorator
@inline
function interpY(
	lutY: usize,
	y: i32,
	base00: i32,
	base01: i32,
	base10: i32,
	base11: i32,
	w00: i32,
	w01: i32,
	w10: i32,
	w11: i32
): u8 {
	const iy = y >> 2;
	const fy = y & 3;
	const off0 = iy * LUT_S2;
	const off1 = off0 + LUT_S2;
	const v0 =
		<i32>load<u8>(lutY + <usize>(off0 + base00)) * w00 +
		<i32>load<u8>(lutY + <usize>(off0 + base01)) * w01 +
		<i32>load<u8>(lutY + <usize>(off0 + base10)) * w10 +
		<i32>load<u8>(lutY + <usize>(off0 + base11)) * w11;
	const v1 =
		<i32>load<u8>(lutY + <usize>(off1 + base00)) * w00 +
		<i32>load<u8>(lutY + <usize>(off1 + base01)) * w01 +
		<i32>load<u8>(lutY + <usize>(off1 + base10)) * w10 +
		<i32>load<u8>(lutY + <usize>(off1 + base11)) * w11;
	return <u8>((v0 * (4 - fy) + v1 * fy + 32) >> 6);
}

/**
 * Apply a 65x65x65 limited-range BT.709 YCbCr LUT (`lutY`: 65^3 bytes, `lutUV`: 65^3 * 2 bytes)
 * to 4:2:0 planes `src` -> `dst`.
 */
export function applyColorLut(src: Planes, dst: Planes, lutY: usize, lutUV: usize): void {
	const width = src.width;
	const height = src.height;
	const cw = width >> 1;
	const ch = height >> 1;
	const srcY = src.y;
	const srcU = src.u;
	const srcV = src.v;
	const dstY = dst.y;
	const dstU = dst.u;
	const dstV = dst.v;

	for (let cy = 0; cy < ch; cy++) {
		const cRow = <usize>(cy * cw);
		let sY0 = srcY + <usize>((cy << 1) * width);
		let sY1 = sY0 + <usize>width;
		let dY0 = dstY + <usize>((cy << 1) * width);
		let dY1 = dY0 + <usize>width;

		for (let cx = 0; cx < cw; cx++, sY0 += 2, sY1 += 2, dY0 += 2, dY1 += 2) {
			const cIdx = cRow + <usize>cx;
			const u = <i32>load<u8>(srcU + cIdx);
			const v = <i32>load<u8>(srcV + cIdx);
			const iu = u >> 2;
			const fu = u & 3;
			const iv = v >> 2;
			const fv = v & 3;
			const nu = 4 - fu;
			const nv = 4 - fv;
			const w00 = nu * nv;
			const w01 = nu * fv;
			const w10 = fu * nv;
			const w11 = fu * fv;
			const base00 = iu * LUT_S + iv;
			const base01 = base00 + 1;
			const base10 = base00 + LUT_S;
			const base11 = base10 + 1;

			const y00 = <i32>load<u8>(sY0);
			const y01 = <i32>load<u8>(sY0, 1);
			const y10 = <i32>load<u8>(sY1);
			const y11 = <i32>load<u8>(sY1, 1);

			store<u8>(dY0, interpY(lutY, y00, base00, base01, base10, base11, w00, w01, w10, w11));
			store<u8>(dY0, interpY(lutY, y01, base00, base01, base10, base11, w00, w01, w10, w11), 1);
			store<u8>(dY1, interpY(lutY, y10, base00, base01, base10, base11, w00, w01, w10, w11));
			store<u8>(dY1, interpY(lutY, y11, base00, base01, base10, base11, w00, w01, w10, w11), 1);

			const ym = (y00 + y01 + y10 + y11 + 2) >> 2;
			const iy = ym >> 2;
			const fy = ym & 3;
			const ny = 4 - fy;
			const off0 = iy * LUT_S2;
			const off1 = off0 + LUT_S2;

			const a00 = lutUV + (<usize>(off0 + base00) << 1);
			const a01 = lutUV + (<usize>(off0 + base01) << 1);
			const a10 = lutUV + (<usize>(off0 + base10) << 1);
			const a11 = lutUV + (<usize>(off0 + base11) << 1);
			const b00 = lutUV + (<usize>(off1 + base00) << 1);
			const b01 = lutUV + (<usize>(off1 + base01) << 1);
			const b10 = lutUV + (<usize>(off1 + base10) << 1);
			const b11 = lutUV + (<usize>(off1 + base11) << 1);

			const u0 =
				<i32>load<u8>(a00) * w00 +
				<i32>load<u8>(a01) * w01 +
				<i32>load<u8>(a10) * w10 +
				<i32>load<u8>(a11) * w11;
			const u1 =
				<i32>load<u8>(b00) * w00 +
				<i32>load<u8>(b01) * w01 +
				<i32>load<u8>(b10) * w10 +
				<i32>load<u8>(b11) * w11;
			store<u8>(dstU + cIdx, <u8>((u0 * ny + u1 * fy + 32) >> 6));

			const v0 =
				<i32>load<u8>(a00, 1) * w00 +
				<i32>load<u8>(a01, 1) * w01 +
				<i32>load<u8>(a10, 1) * w10 +
				<i32>load<u8>(a11, 1) * w11;
			const v1 =
				<i32>load<u8>(b00, 1) * w00 +
				<i32>load<u8>(b01, 1) * w01 +
				<i32>load<u8>(b10, 1) * w10 +
				<i32>load<u8>(b11, 1) * w11;
			store<u8>(dstV + cIdx, <u8>((v0 * ny + v1 * fy + 32) >> 6));
		}
	}
}

/**
 * Count pixels where `target` deviates from diagonal affine `a * (src - 128) + b` (Q8 fixed-point)
 * by more than `threshold`. Detects per-GOP clipping or gamut clamping on the IDR picture.
 */
export function measureAffineMismatch(
	src: Planes,
	target: Planes,
	aY: i32,
	bY: i32,
	aU: i32,
	bU: i32,
	aV: i32,
	bV: i32,
	threshold: i32
): i32 {
	const lumaCount = src.width * src.height;
	const chromaCount = lumaCount >> 2;
	const sY = src.y;
	const tY = target.y;
	let bad = 0;
	for (let i = 0; i < lumaCount; i++) {
		const s = <i32>load<u8>(sY + <usize>i) - 128;
		let pred = (aY * s + bY + 128) >> 8;
		if (pred < 16) pred = 16;
		else if (pred > 235) pred = 235;
		const diff = <i32>load<u8>(tY + <usize>i) - pred;
		if (diff > threshold || diff < -threshold) bad++;
	}
	const sU = src.u;
	const tU = target.u;
	const sV = src.v;
	const tV = target.v;
	for (let i = 0; i < chromaCount; i++) {
		const su = <i32>load<u8>(sU + <usize>i) - 128;
		let pu = (aU * su + bU + 128) >> 8;
		if (pu < 16) pu = 16;
		else if (pu > 240) pu = 240;
		const du = <i32>load<u8>(tU + <usize>i) - pu;

		const sv = <i32>load<u8>(sV + <usize>i) - 128;
		let pv = (aV * sv + bV + 128) >> 8;
		if (pv < 16) pv = 16;
		else if (pv > 240) pv = 240;
		const dv = <i32>load<u8>(tV + <usize>i) - pv;

		if (du > threshold || du < -threshold || dv > threshold || dv < -threshold) bad += 4;
	}
	return bad;
}

// @ts-ignore: decorator
@inline
function sad16x16(a: usize, aStride: usize, b: usize, bStride: usize): i32 {
	let sum = i32x4.splat(0);
	for (let r = 0; r < 16; r++, a += aStride, b += bStride) {
		const va = v128.load(a);
		const vb = v128.load(b);
		const diff = i8x16.sub(i8x16.max_u(va, vb), i8x16.min_u(va, vb));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(diff)));
	}
	return (
		i32x4.extract_lane(sum, 0) +
		i32x4.extract_lane(sum, 1) +
		i32x4.extract_lane(sum, 2) +
		i32x4.extract_lane(sum, 3)
	);
}

// @ts-ignore: decorator
@inline
function sad8x8(a: usize, aStride: usize, b: usize, bStride: usize): i32 {
	let sum = i32x4.splat(0);
	for (let r = 0; r < 8; r++, a += aStride, b += bStride) {
		const va = v128.load64_zero(a);
		const vb = v128.load64_zero(b);
		const diff = i8x16.sub(i8x16.max_u(va, vb), i8x16.min_u(va, vb));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(diff)));
	}
	return i32x4.extract_lane(sum, 0) + i32x4.extract_lane(sum, 1);
}

// @ts-ignore: decorator
@inline
function sad4x4(a: usize, aStride: usize, b: usize, bStride: usize): i32 {
	let total = 0;
	for (let r = 0; r < 4; r++, a += aStride, b += bStride) {
		const d0 = <i32>load<u8>(a) - <i32>load<u8>(b);
		const d1 = <i32>load<u8>(a, 1) - <i32>load<u8>(b, 1);
		const d2 = <i32>load<u8>(a, 2) - <i32>load<u8>(b, 2);
		const d3 = <i32>load<u8>(a, 3) - <i32>load<u8>(b, 3);
		total += (d0 < 0 ? -d0 : d0) + (d1 < 0 ? -d1 : d1) + (d2 < 0 ? -d2 : d2) + (d3 < 0 ? -d3 : d3);
	}
	return total;
}

/** Pick best valid Intra_Chroma mode (DC=0, H=1, V=2) and write prediction into `planes`. */
function selectChromaIntra(
	target: Planes,
	planes: Planes,
	cpos: usize,
	cs: usize,
	avail: i32
): i32 {
	const tU = target.u + cpos;
	const tV = target.v + cpos;
	const pU = planes.u + cpos;
	const pV = planes.v + cpos;
	let bestMode = 0;
	predictIntraChroma(pU, cs, pU, cs, 0, avail);
	predictIntraChroma(pV, cs, pV, cs, 0, avail);
	let bestSad = sad8x8(tU, cs, pU, cs) + sad8x8(tV, cs, pV, cs);
	if ((avail & AVAILABLE_LEFT) != 0) {
		predictIntraChroma(pU, cs, candChromaU, 8, 1, avail);
		predictIntraChroma(pV, cs, candChromaV, 8, 1, avail);
		const s = sad8x8(tU, cs, candChromaU, 8) + sad8x8(tV, cs, candChromaV, 8);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 1;
		}
	}
	if ((avail & AVAILABLE_TOP) != 0) {
		predictIntraChroma(pU, cs, candChromaU, 8, 2, avail);
		predictIntraChroma(pV, cs, candChromaV, 8, 2, avail);
		const s = sad8x8(tU, cs, candChromaU, 8) + sad8x8(tV, cs, candChromaV, 8);
		if (s < bestSad) {
			bestMode = 2;
		}
	}
	if (bestMode != 0) {
		predictIntraChroma(pU, cs, pU, cs, bestMode, avail);
		predictIntraChroma(pV, cs, pV, cs, bestMode, avail);
	}
	return bestMode;
}

/** Pick best valid Intra_16x16 mode (DC=2, V=0, H=1) and return `(mode << 24) | sad`. */
function selectIntra16Mode(tBase: usize, pBase: usize, stride: usize, avail: i32): i32 {
	let bestMode = 2;
	predictIntra16x16(pBase, stride, pBase, stride, 2, avail);
	let bestSad = sad16x16(tBase, stride, pBase, stride);
	if ((avail & AVAILABLE_TOP) != 0) {
		predictIntra16x16(pBase, stride, candLuma16, 16, 0, avail);
		const s = sad16x16(tBase, stride, candLuma16, 16);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 0;
		}
	}
	if ((avail & AVAILABLE_LEFT) != 0) {
		predictIntra16x16(pBase, stride, candLuma16, 16, 1, avail);
		const s = sad16x16(tBase, stride, candLuma16, 16);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 1;
		}
	}
	if (bestMode != 2) predictIntra16x16(pBase, stride, pBase, stride, bestMode, avail);
	return (bestMode << 24) | bestSad;
}

/** Pick best valid Intra_4x4 mode (DC=2, V=0, H=1) for one 4x4 block and write prediction to `at`. */
function selectIntra4Mode(tAt: usize, at: usize, stride: usize, bAvail: i32): i32 {
	let bestMode = 2;
	predictIntra4x4(at, stride, at, stride, 2, bAvail);
	let bestSad = sad4x4(tAt, stride, at, stride);
	if ((bAvail & AVAILABLE_TOP) != 0) {
		predictIntra4x4(at, stride, candLuma4, 4, 0, bAvail);
		const s = sad4x4(tAt, stride, candLuma4, 4);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 0;
		}
	}
	if ((bAvail & AVAILABLE_LEFT) != 0) {
		predictIntra4x4(at, stride, candLuma4, 4, 1, bAvail);
		const s = sad4x4(tAt, stride, candLuma4, 4);
		if (s < bestSad) {
			bestMode = 1;
		}
	}
	if (bestMode != 2) predictIntra4x4(at, stride, at, stride, bestMode, bAvail);
	return bestMode;
}

/** Whether 8x8 U or V residual differs from prediction by more than `limit`. */
function chromaNeedsCoding(target: Planes, planes: Planes, cpos: usize, cs: usize, limit: i32): bool {
	if (limit <= 0) return true;
	const vLim = i8x16.splat(<u8>limit);
	let tU = target.u + cpos;
	let pU = planes.u + cpos;
	let tV = target.v + cpos;
	let pV = planes.v + cpos;
	let maxD = i8x16.splat(0);
	for (let r = 0; r < 8; r++, tU += cs, pU += cs, tV += cs, pV += cs) {
		const tu = v128.load64_zero(tU);
		const pu = v128.load64_zero(pU);
		const du = i8x16.sub(i8x16.max_u(tu, pu), i8x16.min_u(tu, pu));
		const tv = v128.load64_zero(tV);
		const pv = v128.load64_zero(pV);
		const dv = i8x16.sub(i8x16.max_u(tv, pv), i8x16.min_u(tv, pv));
		maxD = i8x16.max_u(maxD, i8x16.max_u(du, dv));
	}
	return v128.any_true(i8x16.gt_u(maxD, vLim));
}

/**
 * Full-color SIMD slice encoder.
 * - When `forceIntra` is true, every macroblock is coded as Intra (reusing source intra modes when
 *   `src != 0` and `srcKind >= I_4X4`, otherwise choosing fast Intra16x16 / Intra4x4 modes).
 * - When `forceIntra` is false, inter macroblocks reuse `src`'s partitions/MVs/refs (inter
 *   predictions must already be in `planes`) and code full Y + Cb + Cr residuals.
 */
export function encodeColorSlice(
	src: usize,
	out: Picture,
	target: Planes,
	planes: Planes,
	firstMb: i32,
	endMb: i32,
	sliceQp: i32,
	rcAdj: i32,
	coverMask: usize,
	forceIntra: bool,
	qpBias: i32
): i32 {
	const mbWidth = out.mbWidth;
	const stride = <usize>planes.width;
	const cs = stride >> 1;
	const baseMaxQp = (forceIntra ? MAX_INTRA_QP : BASE_MAX_QP) + rcAdj;
	let prevQp = sliceQp;
	let codedMbs = 0;
	let mbX = firstMb % mbWidth;
	let mbY = firstMb / mbWidth;

	for (let mb = firstMb; mb < endMb; mb++) {
		const pos = <usize>(mbY * 16) * stride + <usize>(mbX * 16);
		const cpos = <usize>(mbY * 8) * cs + <usize>(mbX * 8);
		const srcPic = src != 0 ? changetype<Picture>(src) : changetype<Picture>(0);
		const srcKind = src != 0 ? <i32>load<u8>(srcPic.kind + mb) : I_16X16;
		const covered = coverMask != 0 && load<u8>(coverMask + mb) != 0;

		let qp = (src != 0 ? <i32>load<i8>(srcPic.qp + mb) : sliceQp) + rcAdj + qpBias;
		const maxQp = covered ? MAX_PATCH_QP : baseMaxQp;
		if (qp < MIN_QP) qp = MIN_QP;
		else if (qp > maxQp) qp = maxQp;
		if (qp > HARD_MAX_QP) qp = HARD_MAX_QP;

		const tBase = target.y + pos;
		const pBase = planes.y + pos;
		const counts = out.nonZero + mb * NZ_PER_MB;

		if (!forceIntra && srcKind == I_PCM) {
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
				const tAt = tBase + <usize>row * stride;
				const pAt = pBase + <usize>row * stride;
				for (let col = 0; col < 16; col++, l += 2) {
					const s = load<u8>(tAt + col);
					store<i16>(l, s);
					store<u8>(pAt + col, s);
				}
			}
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
		} else if (forceIntra || srcKind >= I_4X4) {
			const avail = intraNeighbours(out, mb, mbX);
			const reuseSourceIntra = src != 0 && srcKind >= I_4X4 && srcKind != I_PCM;
			let useI16 = reuseSourceIntra && srcKind == I_16X16;
			let i16Mode = useI16 ? <i32>load<u8>(out.intra16Mode + mb) : 2;
			let freshI4 = false;

			if (!reuseSourceIntra) {
				const picked = selectIntra16Mode(tBase, pBase, stride, avail);
				i16Mode = picked >>> 24;
				const sad = picked & 0xffffff;
				if (sad <= 1600) {
					useI16 = true;
					store<u8>(out.intra16Mode + mb, <u8>i16Mode);
				} else {
					freshI4 = true;
				}
			}

			if (useI16) {
				codedMbs++;
				store<u8>(out.kind + mb, I_16X16);
				store<i8>(out.qp + mb, <i8>qp);
				prevQp = qp;
				if (reuseSourceIntra) {
					predictIntra16x16(pBase, stride, pBase, stride, i16Mode, avail);
				}
				const acSpan = <i32>load<u16>(ZERO_SAD_INTRA + (qp << 1)) >> 3;
				let acMask = intra16DcAndAcMask(tBase, stride, pBase, stride, acSpan);
				let anyAc = 0;
				while (acMask != 0) {
					const ras = ctz<i32>(acMask);
					acMask &= acMask - 1;
					const blk = blkToRas(ras);
					const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const count = codeBlock4x4Simd(
						tBase + off,
						stride,
						pBase + off,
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
				addLumaResidual(out, mb, pBase, stride);

				const cMode = selectChromaIntra(target, planes, cpos, cs, avail);
				store<u8>(out.intraChromaMode + mb, <u8>cMode);
				codeChromaMb(out, mb, qp, ROUND_INTRA, target, planes, cpos, cs);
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
					const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const at = pBase + off;
					const bAvail = blockNeighbours4x4(avail, ras);
					if (freshI4) {
						const mode = selectIntra4Mode(tBase + off, at, stride, bAvail);
						store<u8>(modeBase + ras, <u8>mode);
					} else {
						predictIntra4x4(at, stride, at, stride, <i32>load<u8>(modeBase + ras), bAvail);
					}
					const count = codeBlock4x4Simd(
						tBase + off,
						stride,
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

				const cMode = selectChromaIntra(target, planes, cpos, cs, avail);
				store<u8>(out.intraChromaMode + mb, <u8>cMode);
				const cc = codeChromaMb(out, mb, qp, ROUND_INTRA, target, planes, cpos, cs);
				if (cc != 0) cbp |= cc << 4;
				if (cbp != 0) {
					codedMbs++;
					store<i8>(out.qp + mb, <i8>qp);
					prevQp = qp;
				} else {
					store<i8>(out.qp + mb, <i8>prevQp);
				}
			}
		} else {
			// Inter macroblock (predictions for Y, U, V are already in `planes`).
			const srcRef0 = <i32>load<i8>(srcPic.ref + (mb << 2));
			const srcMv0 = load<i32>(srcPic.mv + (mb << 6));
			const zeroSad = <i32>load<u16>(ZERO_SAD_INTER + (qp << 1));
			const mbLimit = !covered && srcKind == P_SKIP && qp >= 20 ? 2 : 0;

			let activeMask = activeBlocksSadMask(tBase, stride, pBase, stride, zeroSad, mbLimit);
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
					const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const at = pBase + off;
					const count = codeBlock4x4Simd(
						tBase + off,
						stride,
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

			const chromaLimit = covered ? 0 : qp >= 28 ? 1 : 0;
			if (chromaNeedsCoding(target, planes, cpos, cs, chromaLimit)) {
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
			} else {
				codedMbs++;
				store<u8>(out.kind + mb, srcKind == P_SKIP ? P_16X16 : srcKind);
				store<i8>(out.qp + mb, <i8>qp);
				prevQp = qp;
			}
		}

		if (++mbX == mbWidth) {
			mbX = 0;
			mbY++;
		}
	}

	return codedMbs;
}
