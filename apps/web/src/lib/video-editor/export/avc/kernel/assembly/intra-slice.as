/**
 * WebAssembly SIMD kernel for fresh full-color IDR encoding used by smart-head cuts.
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
	NZ_LUMA_DC,
	NZ_PER_MB,
	Picture,
	Planes,
	blkToRas
} from './layout';
import { addLumaResidual } from './reconstruct';
import {
	ROUND_INTRA,
	ZERO_SAD_INTRA,
	blockNeighbours4x4,
	codeBlock4x4Simd,
	codeChromaMb,
	forwardLumaDc,
	intra16DcAndAcMask,
	intraNeighbours,
	packLumaLevels,
	tempBlock,
	toneDcs,
	toneLevels
} from './tone';
import { SCALE_C02, SCALE_C13, SCALE_EVEN, addDc4x4, addResidual4x4Scaled } from './transform';

const MIN_QP = 16;
const MAX_INTRA_QP = 24;

/** Scratch buffers for fast mode selection in `encodeIntraSlice`. */
const candLuma16: usize = memory.data(256, 16);
const candLuma4: usize = memory.data(16, 16);
const candChromaU: usize = memory.data(64, 16);
const candChromaV: usize = memory.data(64, 16);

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

/** Encode a fresh full-color Intra slice (Y + Cb + Cr) into `out` / `planes` from `target`. */
export function encodeIntraSlice(
	out: Picture,
	target: Planes,
	planes: Planes,
	firstMb: i32,
	endMb: i32,
	sliceQp: i32
): i32 {
	const mbWidth = out.mbWidth;
	const stride = <usize>planes.width;
	const cs = stride >> 1;
	let qp = sliceQp;
	if (qp < MIN_QP) qp = MIN_QP;
	else if (qp > MAX_INTRA_QP) qp = MAX_INTRA_QP;
	let prevQp = sliceQp;
	let codedMbs = 0;
	let mbX = firstMb % mbWidth;
	let mbY = firstMb / mbWidth;

	const zeroSad = <i32>load<u16>(ZERO_SAD_INTRA + (qp << 1));
	const acSpan = zeroSad >> 3;
	const fastLimit = qp >= 26 ? 2 : qp >= 20 ? 1 : 0;
	const qOff = <usize>qp << 2;
	const even = load<i32>(SCALE_EVEN + qOff);
	const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
	const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));

	for (let mb = firstMb; mb < endMb; mb++) {
		const pos = <usize>(mbY * 16) * stride + <usize>(mbX * 16);
		const cpos = <usize>(mbY * 8) * cs + <usize>(mbX * 8);
		const tBase = target.y + pos;
		const pBase = planes.y + pos;
		const counts = out.nonZero + mb * NZ_PER_MB;
		const avail = intraNeighbours(out, mb, mbX);
		const picked = selectIntra16Mode(tBase, pBase, stride, avail);
		const i16Mode = picked >>> 24;
		const sad = picked & 0xffffff;

		if (sad <= 2400) {
			codedMbs++;
			store<u8>(out.kind + mb, I_16X16);
			store<u8>(out.intra16Mode + mb, <u8>i16Mode);
			store<i8>(out.qp + mb, <i8>qp);
			prevQp = qp;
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
			let cbp = 0;
			for (let blk = 0; blk < 16; blk++) {
				const ras = blkToRas(blk);
				const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
				const at = pBase + off;
				const bAvail = blockNeighbours4x4(avail, ras);
				const mode = selectIntra4Mode(tBase + off, at, stride, bAvail);
				store<u8>(modeBase + ras, <u8>mode);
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

		if (++mbX == mbWidth) {
			mbX = 0;
			mbY++;
		}
	}

	return codedMbs;
}
