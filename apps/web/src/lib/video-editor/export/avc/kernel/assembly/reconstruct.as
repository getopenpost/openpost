/** Prediction plus residual, before the deblocking filter. */
import { blendPlane, predictInter, predictInter16x16 } from './inter';
import {
	AVAILABLE_LEFT,
	AVAILABLE_TOP,
	AVAILABLE_TOP_LEFT,
	AVAILABLE_TOP_RIGHT,
	predictIntra16x16,
	predictIntra4x4,
	predictIntra8x8,
	predictIntraChroma
} from './intra';
import {
	I_16X16,
	I_4X4,
	I_8X8,
	I_PCM,
	NZ_CB,
	NZ_CB_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_16X8,
	P_8X16,
	P_8X8,
	PRED_BI,
	PRED_L0,
	PRED_L1,
	Picture,
	Planes,
	SLICE_REFS,
	SUB_4X4,
	SUB_4X8,
	SUB_8X4,
	bipredWeights,
	blkToRas,
	chromaQp,
	parameters,
	references,
	referencesL1,
	sliceTypes
} from './layout';
import {
	SCALE_C02,
	SCALE_C13,
	SCALE_EVEN,
	addDc4x4,
	addDcChroma8x8,
	addDcRow16,
	addResidual4x4Pair,
	addResidual4x4Scaled,
	addResidual8x8,
	inverseChromaDc,
	inverseLumaDc
} from './transform';

// @ts-ignore: decorator
@inline
function hasLumaNonZero(p: Picture, mb: i32): bool {
	const counts = p.nonZero + mb * NZ_PER_MB;
	return (
		v128.any_true(v128.load(counts)) ||
		(load<u8>(p.kind + mb) == I_16X16 && load<u8>(counts + NZ_LUMA_DC) != 0)
	);
}

// @ts-ignore: decorator
@inline
function hasChromaNonZero(p: Picture, mb: i32, plane: i32): bool {
	const counts = p.nonZero + mb * NZ_PER_MB;
	return (
		load<u8>(counts + NZ_CB_DC + plane) != 0 ||
		load<u32>(counts + NZ_CB + plane * 4) != 0
	);
}

// @ts-ignore: decorator
@inline
function hasAnyChromaNonZero(p: Picture, mb: i32): bool {
	const counts = p.nonZero + mb * NZ_PER_MB;
	return load<u16>(counts + NZ_CB_DC) != 0 || load<u64>(counts + NZ_CB) != 0;
}

// @ts-ignore: decorator
@inline
function usable(p: Picture, mb: i32, neighbour: i32): bool {
	return (
		load<u8>(p.slice + neighbour) == load<u8>(p.slice + mb) &&
		(parameters.constrainedIntraPred == 0 || <i32>load<u8>(p.kind + neighbour) >= I_4X4)
	);
}

export function intraNeighboursAt(p: Picture, mb: i32, x: i32): i32 {
	const width = p.mbWidth;
	let bits = 0;
	if (x > 0 && usable(p, mb, mb - 1)) bits |= AVAILABLE_LEFT;
	if (mb < width) return bits;
	if (usable(p, mb, mb - width)) bits |= AVAILABLE_TOP;
	if (x > 0 && usable(p, mb, mb - width - 1)) bits |= AVAILABLE_TOP_LEFT;
	if (x + 1 < width && usable(p, mb, mb - width + 1)) bits |= AVAILABLE_TOP_RIGHT;
	return bits;
}

export function intraNeighbours(p: Picture, mb: i32): i32 {
	return intraNeighboursAt(p, mb, mb % p.mbWidth);
}

/**
 * For each 4x4 block (one bit per `ras`): the block above and to the right is decoded earlier, inside
 * this macroblock. Of the 8x8 blocks only the third has such a neighbour.
 */
export const EARLIER_TOP_RIGHT = 0x5750;

/** AVAILABLE_* bits of a block at (x, y) in units of its size, `last` being the last column. */
// @ts-ignore: decorator
@inline
export function blockNeighbours(outer: i32, x: i32, y: i32, last: i32, innerTopRight: bool): i32 {
	const left = x > 0 || (outer & AVAILABLE_LEFT) != 0;
	const top = y > 0 || (outer & AVAILABLE_TOP) != 0;
	const topLeft =
		x > 0 ? top : y > 0 ? (outer & AVAILABLE_LEFT) != 0 : (outer & AVAILABLE_TOP_LEFT) != 0;
	const topRight =
		y > 0 ? innerTopRight : x < last ? top : (outer & AVAILABLE_TOP_RIGHT) != 0;
	return (
		(left ? AVAILABLE_LEFT : 0) |
		(top ? AVAILABLE_TOP : 0) |
		(topRight ? AVAILABLE_TOP_RIGHT : 0) |
		(topLeft ? AVAILABLE_TOP_LEFT : 0)
	);
}

// @ts-ignore: decorator
@inline
function reference(at: usize, lists: usize): Planes {
	return changetype<Planes>(load<usize>(lists + (<usize>load<u8>(at) << 2)));
}
// @ts-ignore: decorator
@inline
function vector(at: usize): i32 {
	return load<i16>(at);
}

/** One-macroblock scratch Planes for L1 biprediction blending. */
const bipredBuf: usize = memory.data(256 + 64 + 64, 16);
const bipredPlanes: Planes = changetype<Planes>(memory.data(20, 16));
let bipredReady: bool = false;

// @ts-ignore: decorator
@inline
function getBipredTmp(): Planes {
	if (!bipredReady) {
		bipredPlanes.width = 16;
		bipredPlanes.height = 16;
		bipredPlanes.y = bipredBuf;
		bipredPlanes.u = bipredBuf + 256;
		bipredPlanes.v = bipredBuf + 320;
		bipredReady = true;
	}
	return bipredPlanes;
}

function predictBlockB(
	slice: i32,
	pf: i32,
	ref0: i32,
	ref1: i32,
	mv0x: i32,
	mv0y: i32,
	mv1x: i32,
	mv1y: i32,
	lists0: usize,
	lists1: usize,
	x: i32,
	y: i32,
	w: i32,
	h: i32,
	out: Planes,
	outX: i32,
	outY: i32
): void {
	if (pf == PRED_L0) {
		const from0 = changetype<Planes>(load<usize>(lists0 + (<usize>ref0 << 2)));
		if (w == 16 && h == 16) predictInter16x16(from0, x, y, mv0x, mv0y, out, outX, outY);
		else predictInter(from0, x, y, w, h, mv0x, mv0y, out, outX, outY);
		return;
	}
	if (pf == PRED_L1) {
		const from1 = changetype<Planes>(load<usize>(lists1 + (<usize>ref1 << 2)));
		if (w == 16 && h == 16) predictInter16x16(from1, x, y, mv1x, mv1y, out, outX, outY);
		else predictInter(from1, x, y, w, h, mv1x, mv1y, out, outX, outY);
		return;
	}
	const from0 = changetype<Planes>(load<usize>(lists0 + (<usize>ref0 << 2)));
	const from1 = changetype<Planes>(load<usize>(lists1 + (<usize>ref1 << 2)));
	const tmp = getBipredTmp();
	if (w == 16 && h == 16) {
		predictInter16x16(from0, x, y, mv0x, mv0y, out, outX, outY);
		predictInter16x16(from1, x, y, mv1x, mv1y, tmp, 0, 0);
	} else {
		predictInter(from0, x, y, w, h, mv0x, mv0y, out, outX, outY);
		predictInter(from1, x, y, w, h, mv1x, mv1y, tmp, 0, 0);
	}
	const w0 =
		ref0 < 16 && ref1 < 16
			? <i32>load<i16>(bipredWeights + (((slice * 16 + ref0) * 16 + ref1) << 1))
			: 32;
	const outStride = <usize>out.width;
	const outCs = outStride >> 1;
	blendPlane(out.y + <usize>outY * outStride + <usize>outX, outStride, tmp.y, 16, w, h, w0);
	const cOff = <usize>(outY >> 1) * outCs + <usize>(outX >> 1);
	blendPlane(out.u + cOff, outCs, tmp.u, 8, w >> 1, h >> 1, w0);
	blendPlane(out.v + cOff, outCs, tmp.v, 8, w >> 1, h >> 1, w0);
}

function predictInterMacroblockAt(
	p: Picture,
	mb: i32,
	x: i32,
	y: i32,
	lists: usize,
	out: Planes,
	outX: i32,
	outY: i32
): void {
	const slice = <i32>load<u8>(p.slice + mb);
	const kind = <i32>load<u8>(p.kind + mb);
	const v = p.mv + (mb << 6);
	const r = p.ref + (mb << 2);
	if (load<u8>(sliceTypes + slice) == 1) {
		const lists1 = referencesL1 + ((slice * SLICE_REFS) << 2);
		const v1 = p.mv1 + (mb << 6);
		const r1 = p.ref1 + (mb << 2);
		const pfBase = p.predFlag + (mb << 2);
		if (kind == P_16X16) {
			predictBlockB(
				slice,
				load<u8>(pfBase),
				load<i8>(r),
				load<i8>(r1),
				vector(v),
				vector(v + 2),
				vector(v1),
				vector(v1 + 2),
				lists,
				lists1,
				x,
				y,
				16,
				16,
				out,
				outX,
				outY
			);
		} else if (kind == P_16X8) {
			predictBlockB(
				slice,
				load<u8>(pfBase),
				load<i8>(r),
				load<i8>(r1),
				vector(v),
				vector(v + 2),
				vector(v1),
				vector(v1 + 2),
				lists,
				lists1,
				x,
				y,
				16,
				8,
				out,
				outX,
				outY
			);
			predictBlockB(
				slice,
				load<u8>(pfBase + 2),
				load<i8>(r + 2),
				load<i8>(r1 + 2),
				vector(v + 32),
				vector(v + 34),
				vector(v1 + 32),
				vector(v1 + 34),
				lists,
				lists1,
				x,
				y + 8,
				16,
				8,
				out,
				outX,
				outY + 8
			);
		} else if (kind == P_8X16) {
			predictBlockB(
				slice,
				load<u8>(pfBase),
				load<i8>(r),
				load<i8>(r1),
				vector(v),
				vector(v + 2),
				vector(v1),
				vector(v1 + 2),
				lists,
				lists1,
				x,
				y,
				8,
				16,
				out,
				outX,
				outY
			);
			predictBlockB(
				slice,
				load<u8>(pfBase + 1),
				load<i8>(r + 1),
				load<i8>(r1 + 1),
				vector(v + 8),
				vector(v + 10),
				vector(v1 + 8),
				vector(v1 + 10),
				lists,
				lists1,
				x + 8,
				y,
				8,
				16,
				out,
				outX + 8,
				outY
			);
		} else {
			// B_Skip, B_Direct_16x16, or B_8x8
			const isSub = kind == P_8X8;
			for (let b8 = 0; b8 < 4; b8++) {
				const pf = <i32>load<u8>(pfBase + b8);
				const ref0 = <i32>load<i8>(r + b8);
				const ref1 = <i32>load<i8>(r1 + b8);
				const sub = isSub ? <i32>load<u8>(p.sub + (mb << 2) + b8) : 0;
				const w = sub == SUB_4X8 || sub == SUB_4X4 ? 4 : 8;
				const h = sub == SUB_8X4 || sub == SUB_4X4 ? 4 : 8;
				const bx = (b8 & 1) * 8;
				const by = (b8 >> 1) * 8;
				for (let py = by; py < by + 8; py += h) {
					for (let px = bx; px < bx + 8; px += w) {
						const off = (py + (px >> 2)) << 2;
						predictBlockB(
							slice,
							pf,
							ref0,
							ref1,
							vector(v + off),
							vector(v + off + 2),
							vector(v1 + off),
							vector(v1 + off + 2),
							lists,
							lists1,
							x + px,
							y + py,
							w,
							h,
							out,
							outX + px,
							outY + py
						);
					}
				}
			}
		}
		return;
	}
	if (kind <= P_16X16) {
		predictInter16x16(reference(r, lists), x, y, vector(v), vector(v + 2), out, outX, outY);
	} else if (kind == P_16X8) {
		predictInter(reference(r, lists), x, y, 16, 8, vector(v), vector(v + 2), out, outX, outY);
		predictInter(
			reference(r + 2, lists),
			x,
			y + 8,
			16,
			8,
			vector(v + 32),
			vector(v + 34),
			out,
			outX,
			outY + 8
		);
	} else if (kind == P_8X16) {
		predictInter(reference(r, lists), x, y, 8, 16, vector(v), vector(v + 2), out, outX, outY);
		predictInter(
			reference(r + 1, lists),
			x + 8,
			y,
			8,
			16,
			vector(v + 8),
			vector(v + 10),
			out,
			outX + 8,
			outY
		);
	} else {
		for (let b8 = 0; b8 < 4; b8++) {
			const sub = <i32>load<u8>(p.sub + (mb << 2) + b8);
			const from = reference(r + b8, lists);
			const w = sub == SUB_4X8 || sub == SUB_4X4 ? 4 : 8;
			const h = sub == SUB_8X4 || sub == SUB_4X4 ? 4 : 8;
			const bx = (b8 & 1) * 8;
			const by = (b8 >> 1) * 8;
			for (let py = by; py < by + 8; py += h) {
				for (let px = bx; px < bx + 8; px += w) {
					const at = v + ((py + (px >> 2)) << 2);
					predictInter(
						from,
						x + px,
						y + py,
						w,
						h,
						vector(at),
						vector(at + 2),
						out,
						outX + px,
						outY + py
					);
				}
			}
		}
	}
}

/** Motion compensate a P macroblock to luma position (outX, outY) of `out`. */
export function predictInterMacroblock(
	p: Picture,
	mb: i32,
	lists: usize,
	out: Planes,
	outX: i32,
	outY: i32
): void {
	predictInterMacroblockAt(p, mb, (mb % p.mbWidth) * 16, (mb / p.mbWidth) * 16, lists, out, outX, outY);
}

const dcs: usize = memory.data(64, 16);
const dcsV: usize = memory.data(16, 16);

/** Keeps the compiler from dropping reads whose only purpose is to fill the cache. */
let touched: i32 = 0;

/** Prefetch the start of `mb`'s packed transform levels so residual adds avoid cold cache stalls. */
export function fetchLevels(p: Picture, mb: i32): void {
	const start = load<i32>(p.coefStart + (mb << 2));
	if (start < 0) return;
	touched = load<i32>(p.coefs + (<usize>start << 1));
}

/** Byte offset from a macroblock's packed `coefStart` to its chroma DC/AC blocks. */
// @ts-ignore: decorator
@inline
function chromaStartOffset(p: Picture, mb: i32, counts: usize): usize {
	const lumaMask = i8x16.bitmask(i8x16.ne(v128.load(counts), i8x16.splat(0)));
	if (load<u8>(p.transform8x8 + mb) != 0) {
		return <usize>popcnt<i32>(lumaMask & 0x1111) << 7;
	}
	const lumaBlocks = popcnt<i32>(lumaMask) + (load<u8>(counts + NZ_LUMA_DC) != 0 ? 1 : 0);
	return <usize>lumaBlocks << 5;
}

// @ts-ignore: decorator
@inline
function blockAt(ras: i32, stride: usize): usize {
	return <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
}

/** Add the luma residual of any macroblock whose prediction does not depend on it. */
export function addLumaResidual(p: Picture, mb: i32, at: usize, stride: usize): void {
	const start = load<i32>(p.coefStart + (mb << 2));
	if (start < 0) {
		if (hasLumaNonZero(p, mb)) unreachable();
		return;
	}
	let ptr = p.coefs + (<usize>start << 1);
	const counts = p.nonZero + mb * NZ_PER_MB;
	const qp = <i32>load<i8>(p.qp + mb);
	const cbp = <i32>load<u8>(p.cbp + mb) & 15;
	if (load<u8>(p.kind + mb) == I_16X16) {
		const hasDc = load<u8>(counts + NZ_LUMA_DC) != 0;
		if (hasDc) {
			inverseLumaDc(ptr, qp, dcs);
			ptr += 32;
		} else if (cbp == 0) return;
		if (cbp == 0) {
			const s4 = stride << 2;
			addDcRow16(dcs, at, stride);
			addDcRow16(dcs + 16, at + s4, stride);
			addDcRow16(dcs + 32, at + (s4 << 1), stride);
			addDcRow16(dcs + 48, at + (s4 << 1) + s4, stride);
			return;
		}
		const nzMask = i8x16.bitmask(i8x16.ne(v128.load(counts), i8x16.splat(0)));
		if (nzMask == 0) {
			if (hasDc) {
				const s4 = stride << 2;
				addDcRow16(dcs, at, stride);
				addDcRow16(dcs + 16, at + s4, stride);
				addDcRow16(dcs + 32, at + (s4 << 1), stride);
				addDcRow16(dcs + 48, at + (s4 << 1) + s4, stride);
			}
			return;
		}
		const qOff = <usize>qp << 2;
		const even = load<i32>(SCALE_EVEN + qOff);
		const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
		const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
		let acBits = nzMask;
		let pendingBlk = -1;
		let pendingPtr: usize = 0;
		let pendingDc = 0;
		while (acBits != 0) {
			const blk = ctz<i32>(acBits);
			acBits &= acBits - 1;
			const lev = ptr;
			ptr += 32;
			const ras = blkToRas(blk);
			const dc = hasDc ? load<i32>(dcs + (ras << 2)) : 0;
			if (pendingBlk < 0) {
				pendingBlk = blk;
				pendingPtr = lev;
				pendingDc = dc;
			} else {
				addResidual4x4Pair(
					pendingPtr,
					lev,
					true,
					pendingDc,
					dc,
					s02,
					s13,
					at + blockAt(blkToRas(pendingBlk), stride),
					at + blockAt(ras, stride),
					stride
				);
				pendingBlk = -1;
			}
		}
		if (pendingBlk >= 0) {
			addResidual4x4Scaled(
				pendingPtr,
				<i32>load<u8>(counts + pendingBlk),
				1,
				pendingDc,
				even,
				s02,
				s13,
				at + blockAt(blkToRas(pendingBlk), stride),
				stride
			);
		}
		if (hasDc) {
			let dcBits = ~nzMask & 0xffff;
			while (dcBits != 0) {
				const blk = ctz<i32>(dcBits);
				dcBits &= dcBits - 1;
				const ras = blkToRas(blk);
				const dc = load<i32>(dcs + (ras << 2));
				if (dc != 0) addDc4x4(dc, at + blockAt(ras, stride), stride);
			}
		}
		return;
	}
	if (cbp == 0) return;
	if (load<u8>(p.transform8x8 + mb) != 0) {
		for (let b8 = 0; b8 < 4; b8++) {
			if ((cbp & (1 << b8)) == 0) continue;
			const count = <i32>load<u8>(counts + b8 * 4);
			if (count != 0) {
				addResidual8x8(
					ptr,
					count,
					qp,
					at + blockAt((b8 >> 1) * 8 + (b8 & 1) * 2, stride),
					stride
				);
				ptr += 128;
			}
		}
		return;
	}
	let nzMask = i8x16.bitmask(i8x16.ne(v128.load(counts), i8x16.splat(0)));
	if (nzMask == 0) return;
	const qOff = <usize>qp << 2;
	const even = load<i32>(SCALE_EVEN + qOff);
	const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
	const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
	let pendingBlk = -1;
	let pendingPtr: usize = 0;
	while (nzMask != 0) {
		const blk = ctz<i32>(nzMask);
		nzMask &= nzMask - 1;
		const lev = ptr;
		ptr += 32;
		if ((cbp & (1 << (blk >> 2))) == 0) continue;
		const count = <i32>load<u8>(counts + blk);
		const dc0 = <i32>load<i16>(lev);
		if (count == 1 && dc0 != 0) {
			addDc4x4(dc0 * even, at + blockAt(blkToRas(blk), stride), stride);
			continue;
		}
		if (pendingBlk < 0) {
			pendingBlk = blk;
			pendingPtr = lev;
		} else {
			addResidual4x4Pair(
				pendingPtr,
				lev,
				false,
				0,
				0,
				s02,
				s13,
				at + blockAt(blkToRas(pendingBlk), stride),
				at + blockAt(blkToRas(blk), stride),
				stride
			);
			pendingBlk = -1;
		}
	}
	if (pendingBlk >= 0) {
		addResidual4x4Scaled(
			pendingPtr,
			<i32>load<u8>(counts + pendingBlk),
			0,
			0,
			even,
			s02,
			s13,
			at + blockAt(blkToRas(pendingBlk), stride),
			stride
		);
	}
}

/** Add the residual of one chroma plane, 0 for Cb and 1 for Cr. */
export function addChromaResidual(p: Picture, mb: i32, plane: i32, at: usize, stride: usize): void {
	const start = load<i32>(p.coefStart + (mb << 2));
	const chroma = <i32>load<u8>(p.cbp + mb) >> 4;
	if (chroma == 0) return;
	if (start < 0) {
		if (hasChromaNonZero(p, mb, plane)) unreachable();
		return;
	}
	const counts = p.nonZero + mb * NZ_PER_MB;
	let ptr = p.coefs + (<usize>start << 1) + chromaStartOffset(p, mb, counts);
	const qp = chromaQp(
		load<i8>(p.qp + mb),
		plane == 0 ? parameters.chromaQpOffset : parameters.secondChromaQpOffset
	);
	const hasDcU = load<u8>(counts + NZ_CB_DC) != 0;
	const hasDcV = load<u8>(counts + NZ_CB_DC + 1) != 0;
	const hasDc = plane == 0 ? hasDcU : hasDcV;
	if (hasDc) inverseChromaDc(ptr + (plane == 1 && hasDcU ? 8 : 0), qp, dcs);
	if (chroma == 1) {
		if (hasDc) addDcChroma8x8(dcs, at, stride);
		return;
	}
	const nzBase = counts + NZ_CB + plane * 4;
	const nz4 = i8x16.bitmask(i8x16.ne(v128.load32_zero(nzBase), i8x16.splat(0))) & 15;
	if (nz4 == 0) {
		if (hasDc) addDcChroma8x8(dcs, at, stride);
		return;
	}
	ptr += <usize>((hasDcU ? 1 : 0) + (hasDcV ? 1 : 0)) << 3;
	if (plane == 1) {
		const nzU = i8x16.bitmask(i8x16.ne(v128.load32_zero(counts + NZ_CB), i8x16.splat(0))) & 15;
		ptr += <usize>popcnt<i32>(nzU) << 5;
	}
	const qOff = <usize>qp << 2;
	const even = load<i32>(SCALE_EVEN + qOff);
	const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
	const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
	let bits = nz4;
	let pendingB = -1;
	let pendingPtr: usize = 0;
	let pendingDc = 0;
	let pendingTo: usize = 0;
	while (bits != 0) {
		const b = ctz<i32>(bits);
		bits &= bits - 1;
		const lev = ptr;
		ptr += 32;
		const to = at + <usize>(b >> 1) * 4 * stride + (b & 1) * 4;
		const dc = hasDc ? load<i32>(dcs + (b << 2)) : 0;
		if (pendingB < 0) {
			pendingB = b;
			pendingPtr = lev;
			pendingDc = dc;
			pendingTo = to;
		} else {
			addResidual4x4Pair(
				pendingPtr,
				lev,
				true,
				pendingDc,
				dc,
				s02,
				s13,
				pendingTo,
				to,
				stride
			);
			pendingB = -1;
		}
	}
	if (pendingB >= 0) {
		addResidual4x4Scaled(
			pendingPtr,
			<i32>load<u8>(nzBase + pendingB),
			1,
			pendingDc,
			even,
			s02,
			s13,
			pendingTo,
			stride
		);
	}
	if (hasDc) {
		let dcBits = ~nz4 & 15;
		while (dcBits != 0) {
			const b = ctz<i32>(dcBits);
			dcBits &= dcBits - 1;
			const dc = load<i32>(dcs + (b << 2));
			if (dc != 0) addDc4x4(dc, at + <usize>(b >> 1) * 4 * stride + (b & 1) * 4, stride);
		}
	}
}

/**
 * Add both Cb and Cr residuals in one call. When both planes share the same chroma QP (nearly all
 * streams), pairs AC 4x4 blocks across Cb and Cr into a single `addResidual4x4Pair` call.
 */
function addChromaResidualBoth(
	p: Picture,
	mb: i32,
	uAt: usize,
	vAt: usize,
	stride: usize
): void {
	const start = load<i32>(p.coefStart + (mb << 2));
	const chroma = <i32>load<u8>(p.cbp + mb) >> 4;
	if (chroma == 0) return;
	if (start < 0) {
		if (hasAnyChromaNonZero(p, mb)) unreachable();
		return;
	}
	const off0 = parameters.chromaQpOffset;
	const off1 = parameters.secondChromaQpOffset;
	if (off0 != off1) {
		addChromaResidual(p, mb, 0, uAt, stride);
		addChromaResidual(p, mb, 1, vAt, stride);
		return;
	}
	const counts = p.nonZero + mb * NZ_PER_MB;
	let ptr = p.coefs + (<usize>start << 1) + chromaStartOffset(p, mb, counts);
	const qp = chromaQp(load<i8>(p.qp + mb), off0);
	const hasDcU = load<u8>(counts + NZ_CB_DC) != 0;
	const hasDcV = load<u8>(counts + NZ_CB_DC + 1) != 0;
	if (hasDcU) {
		inverseChromaDc(ptr, qp, dcs);
		ptr += 8;
	}
	if (hasDcV) {
		inverseChromaDc(ptr, qp, dcsV);
		ptr += 8;
	}
	if (chroma == 1) {
		if (hasDcU) addDcChroma8x8(dcs, uAt, stride);
		if (hasDcV) addDcChroma8x8(dcsV, vAt, stride);
		return;
	}
	const nz8 = i8x16.bitmask(i8x16.ne(v128.load64_zero(counts + NZ_CB), i8x16.splat(0))) & 0xff;
	if (nz8 == 0) {
		if (hasDcU) addDcChroma8x8(dcs, uAt, stride);
		if (hasDcV) addDcChroma8x8(dcsV, vAt, stride);
		return;
	}
	const qOff = <usize>qp << 2;
	const even = load<i32>(SCALE_EVEN + qOff);
	const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
	const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
	let bits = nz8;
	let pendingIdx = -1;
	let pendingPtr: usize = 0;
	let pendingDc = 0;
	let pendingTo: usize = 0;
	while (bits != 0) {
		const idx = ctz<i32>(bits);
		bits &= bits - 1;
		const lev = ptr;
		ptr += 32;
		const b = idx & 3;
		const isV = idx >= 4;
		const to = (isV ? vAt : uAt) + <usize>(b >> 1) * 4 * stride + (b & 1) * 4;
		const dc = isV
			? hasDcV
				? load<i32>(dcsV + (b << 2))
				: 0
			: hasDcU
				? load<i32>(dcs + (b << 2))
				: 0;
		if (pendingIdx < 0) {
			pendingIdx = idx;
			pendingPtr = lev;
			pendingDc = dc;
			pendingTo = to;
		} else {
			addResidual4x4Pair(
				pendingPtr,
				lev,
				true,
				pendingDc,
				dc,
				s02,
				s13,
				pendingTo,
				to,
				stride
			);
			pendingIdx = -1;
		}
	}
	if (pendingIdx >= 0) {
		addResidual4x4Scaled(
			pendingPtr,
			<i32>load<u8>(counts + NZ_CB + pendingIdx),
			1,
			pendingDc,
			even,
			s02,
			s13,
			pendingTo,
			stride
		);
	}
	if (hasDcU) {
		const nzU = nz8 & 15;
		if (nzU == 0) addDcChroma8x8(dcs, uAt, stride);
		else {
			let dcBits = ~nzU & 15;
			while (dcBits != 0) {
				const b = ctz<i32>(dcBits);
				dcBits &= dcBits - 1;
				const dc = load<i32>(dcs + (b << 2));
				if (dc != 0) addDc4x4(dc, uAt + <usize>(b >> 1) * 4 * stride + (b & 1) * 4, stride);
			}
		}
	}
	if (hasDcV) {
		const nzV = nz8 >> 4;
		if (nzV == 0) addDcChroma8x8(dcsV, vAt, stride);
		else {
			let dcBits = ~nzV & 15;
			while (dcBits != 0) {
				const b = ctz<i32>(dcBits);
				dcBits &= dcBits - 1;
				const dc = load<i32>(dcsV + (b << 2));
				if (dc != 0) addDc4x4(dc, vAt + <usize>(b >> 1) * 4 * stride + (b & 1) * 4, stride);
			}
		}
	}
}

/** Intra4x4 and Intra8x8: each block predicts from the reconstructed one before it. */
export function reconstructIntraBlocks(p: Picture, mb: i32, neighbours: i32, at: usize, stride: usize): void {
	const start = load<i32>(p.coefStart + (mb << 2));
	if (start < 0 && hasLumaNonZero(p, mb)) unreachable();
	let ptr = start >= 0 ? p.coefs + (<usize>start << 1) : 0;
	const modes = p.intraMode + (mb << 4);
	const counts = p.nonZero + mb * NZ_PER_MB;
	const qp = <i32>load<i8>(p.qp + mb);
	const cbp = start < 0 ? 0 : <i32>load<u8>(p.cbp + mb);
	if (load<u8>(p.kind + mb) == I_8X8) {
		for (let b8 = 0; b8 < 4; b8++) {
			const x = b8 & 1;
			const y = b8 >> 1;
			const to = at + blockAt(y * 8 + x * 2, stride);
			const avail = blockNeighbours(neighbours, x, y, 1, x == 0);
			predictIntra8x8(to, stride, to, stride, load<u8>(modes + y * 8 + x * 2), avail);
			if ((cbp & (1 << b8)) != 0) {
				const count = <i32>load<u8>(counts + b8 * 4);
				if (count != 0) {
					addResidual8x8(ptr, count, qp, to, stride);
					ptr += 128;
				}
			}
		}
		return;
	}
	const qOff = <usize>qp << 2;
	const even = load<i32>(SCALE_EVEN + qOff);
	const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
	const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
	for (let blk = 0; blk < 16; blk++) {
		const ras = blkToRas(blk);
		const to = at + blockAt(ras, stride);
		const avail = blockNeighbours(neighbours, ras & 3, ras >> 2, 3, ((EARLIER_TOP_RIGHT >> ras) & 1) != 0);
		predictIntra4x4(to, stride, to, stride, load<u8>(modes + ras), avail);
		const count = (cbp & (1 << (blk >> 2))) == 0 ? 0 : <i32>load<u8>(counts + blk);
		if (count != 0) {
			addResidual4x4Scaled(ptr, count, 0, 0, even, s02, s13, to, stride);
			ptr += 32;
		}
	}
}

function copyPcm(levels: usize, at: usize, stride: usize, size: i32): void {
	for (let y = 0; y < size; y++, at += stride) {
		for (let x = 0; x < size; x++, levels += 2) store<u8>(at + x, load<i16>(levels));
	}
}

/** Add the residual of an inter macroblock to its prediction, which is already in place. */
export function addResidual(p: Picture, mb: i32, out: Planes, mbX: i32, mbY: i32): void {
	const cbp = <i32>load<u8>(p.cbp + mb);
	const stride = out.width;
	if ((cbp & 15) != 0) addLumaResidual(p, mb, out.y + (mbY * 16 * stride + mbX * 16), stride);
	if (cbp > 15) {
		const cs = stride >> 1;
		const chroma = mbY * 8 * cs + mbX * 8;
		addChromaResidualBoth(p, mb, out.u + chroma, out.v + chroma, cs);
	}
}

function reconstructMacroblockAt(
	p: Picture,
	mb: i32,
	mbX: i32,
	mbY: i32,
	lists: usize,
	out: Planes
): void {
	const kind = <i32>load<u8>(p.kind + mb);
	if (kind < I_4X4) {
		const x = mbX * 16;
		const y = mbY * 16;
		if (kind <= P_16X16 && load<u8>(sliceTypes + <i32>load<u8>(p.slice + mb)) != 1) {
			const v = p.mv + (mb << 6);
			predictInter16x16(
				reference(p.ref + (mb << 2), lists),
				x,
				y,
				vector(v),
				vector(v + 2),
				out,
				x,
				y
			);
		} else {
			predictInterMacroblockAt(p, mb, x, y, lists, out, x, y);
		}
		if (load<u8>(p.cbp + mb) != 0) addResidual(p, mb, out, mbX, mbY);
		return;
	}
	const stride = out.width;
	const cs = stride >> 1;
	const luma = out.y + (mbY * 16 * stride + mbX * 16);
	const chroma = mbY * 8 * cs + mbX * 8;
	const u = out.u + chroma;
	const v = out.v + chroma;
	if (kind == I_PCM) {
		const start = load<i32>(p.coefStart + (mb << 2));
		if (start < 0) unreachable();
		const levels = p.coefs + (<usize>start << 1);
		copyPcm(levels, luma, stride, 16);
		copyPcm(levels + 512, u, cs, 8);
		copyPcm(levels + 640, v, cs, 8);
		return;
	}
	const neighbours = intraNeighboursAt(p, mb, mbX);
	if (kind == I_16X16) {
		predictIntra16x16(luma, stride, luma, stride, load<u8>(p.intra16Mode + mb), neighbours);
		addLumaResidual(p, mb, luma, stride);
	} else reconstructIntraBlocks(p, mb, neighbours, luma, stride);
	const mode = load<u8>(p.intraChromaMode + mb);
	predictIntraChroma(u, cs, u, cs, mode, neighbours);
	predictIntraChroma(v, cs, v, cs, mode, neighbours);
	if (load<u8>(p.cbp + mb) > 15) {
		addChromaResidualBoth(p, mb, u, v, cs);
	}
}

/** Write one macroblock's samples before deblocking. `lists` is its slice's reference list. */
export function reconstructMacroblock(p: Picture, mb: i32, lists: usize, out: Planes): void {
	reconstructMacroblockAt(p, mb, mb % p.mbWidth, mb / p.mbWidth, lists, out);
}

/** A P macroblock predicted from the same place in the reference. */
// @ts-ignore: decorator
@inline
function isStill(p: Picture, mb: i32): bool {
	return (
		load<u8>(sliceTypes + <i32>load<u8>(p.slice + mb)) != 1 &&
		<i32>load<u8>(p.kind + mb) <= P_16X16 &&
		load<i32>(p.mv + (mb << 6)) == 0
	);
}

// @ts-ignore: decorator
@inline
function stillRef(p: Picture, mb: i32): usize {
	const lists = references + <usize>load<u8>(p.slice + mb) * (SLICE_REFS * 4);
	return load<usize>(lists + (<usize>load<u8>(p.ref + (mb << 2)) << 2));
}

/** Bulk-copy a horizontal run of `runLen` still macroblocks (luma + chroma) from `from` to `out`. */
function copyStillRun(from: Planes, out: Planes, mbX: i32, mbY: i32, runLen: i32): void {
	const stride = <usize>out.width;
	const cs = stride >> 1;
	const lumaBytes = <usize>(runLen << 4);
	const chromaBytes = <usize>(runLen << 3);
	let yOff = <usize>(mbY * 16) * stride + <usize>(mbX << 4);
	for (let row = 0; row < 16; row++, yOff += stride) {
		memory.copy(out.y + yOff, from.y + yOff, lumaBytes);
	}
	let cOff = <usize>(mbY * 8) * cs + <usize>(mbX << 3);
	for (let row = 0; row < 8; row++, cOff += cs) {
		memory.copy(out.u + cOff, from.u + cOff, chromaBytes);
		memory.copy(out.v + cOff, from.v + cOff, chromaBytes);
	}
}

/**
 * Write a picture's samples before deblocking, with the lists in `references`. `only` has one byte
 * per macroblock or is 0; the macroblocks it leaves out keep whatever was there.
 */
export function reconstructSamples(p: Picture, out: Planes, only: usize): void {
	const count = p.mbCount;
	const width = p.mbWidth;
	const height = p.mbHeight;
	const base = load<usize>(references);
	let copied = false;
	if (only == 0 && base != 0) {
		// Copying the whole reference at once is cheaper than a sixth of it in macroblocks.
		let still = 0;
		for (let mb = 0; mb < count; mb++) if (isStill(p, mb)) still++;
		if (still * 6 > count) {
			const from = changetype<Planes>(base);
			const samples = out.width * out.height;
			memory.copy(out.y, from.y, samples);
			memory.copy(out.u, from.u, samples >> 2);
			memory.copy(out.v, from.v, samples >> 2);
			copied = true;
		}
	}
	for (let mbY = 0; mbY < height; mbY++) {
		const rowStart = mbY * width;
		let mbX = 0;
		while (mbX < width) {
			const mb = rowStart + mbX;
			if (only != 0) {
				if (mbX + 16 <= width && !v128.any_true(v128.load(only + mb))) {
					mbX += 16;
					continue;
				}
				if (load<u8>(only + mb) == 0) {
					mbX++;
					continue;
				}
				if (mbX + 2 < width && load<u8>(only + mb + 2) != 0 && load<i32>(p.coefStart + ((mb + 2) << 2)) >= 0) {
					fetchLevels(p, mb + 2);
				}
			} else if (mb + 2 < count && load<i32>(p.coefStart + ((mb + 2) << 2)) >= 0) {
				fetchLevels(p, mb + 2);
			}
			if (isStill(p, mb)) {
				const refAddr = stillRef(p, mb);
				if (copied && refAddr == base) {
					if (load<u8>(p.cbp + mb) != 0) addResidual(p, mb, out, mbX, mbY);
					mbX++;
					continue;
				}
				// Merge consecutive zero-vector macroblocks on the same row into one bulk copy.
				let run = 1;
				while (mbX + run < width) {
					const next = mb + run;
					if (only != 0 && load<u8>(only + next) == 0) break;
					if (!isStill(p, next) || stillRef(p, next) != refAddr) break;
					run++;
				}
				copyStillRun(changetype<Planes>(refAddr), out, mbX, mbY, run);
				for (let k = 0; k < run; k++) {
					if (load<u8>(p.cbp + mb + k) != 0) addResidual(p, mb + k, out, mbX + k, mbY);
				}
				mbX += run;
				continue;
			}
			const lists = references + <usize>load<u8>(p.slice + mb) * (SLICE_REFS * 4);
			reconstructMacroblockAt(p, mb, mbX, mbY, lists, out);
			mbX++;
		}
	}
}
