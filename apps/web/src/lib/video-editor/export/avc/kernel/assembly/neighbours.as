/** What the parser and the writer both derive from the macroblocks next to the current one. */
import {
	CTX_CBP_CHROMA,
	CTX_CBP_LUMA,
	CTX_INTRA_CHROMA,
	CTX_MB_SKIP,
	CTX_MB_SKIP_B,
	CTX_MB_TYPE_B,
	CTX_REF_IDX,
	CTX_TRANSFORM_8X8
} from './cabac-tables';
import { I_4X4, I_8X8, I_PCM, NZ_PER_MB, P_SKIP, Picture, parameters } from './layout';
import { LEFT, TOP } from './motion-vectors';

/** All coded_block_flags of a macroblock, one bit per `nonZero` entry. */
export const ALL_CODED = (1 << NZ_PER_MB) - 1;

/** Compact row cache: left macroblock and top row for coded flags plus L0 and L1 mvds (24 bytes/col). */
let topCoded: usize = 0;
let topMvd: usize = 0;
let topMvd1: usize = 0;
let leftCoded: i32 = 0;
/** Right edge of left macroblock: four u16s (ras 3, 7, 11, 15), x | y << 8. */
let leftMvd: u64 = 0;
let leftMvd1: u64 = 0;
/** Current macroblock's 4x4 absolute mvds, only used for sub-16x16 partitions. */
export const curMvd: usize = memory.data(32, 16);
export const curMvd1: usize = memory.data(32, 16);

/** `scratch` has at least `mbWidth * 24` bytes. */
export function startNeighbours(p: Picture, scratch: usize): void {
	const width = p.mbWidth;
	topCoded = scratch;
	topMvd = scratch + (((width << 2) + 7) & ~7);
	topMvd1 = topMvd + (width << 3);
	memory.fill(topCoded, 0, width << 2);
	memory.fill(topMvd, 0, width << 4);
	leftCoded = 0;
	leftMvd = 0;
	leftMvd1 = 0;
}

// @ts-ignore: decorator
@inline
export function getLeftCoded(): i32 {
	return leftCoded;
}

// @ts-ignore: decorator
@inline
export function getLeftMvd(): u64 {
	return leftMvd;
}

// @ts-ignore: decorator
@inline
export function getLeftMvd1(): u64 {
	return leftMvd1;
}

// @ts-ignore: decorator
@inline
export function setLeftState(coded: i32, mvd: u64, mvd1: u64 = 0): void {
	leftCoded = coded;
	leftMvd = mvd;
	leftMvd1 = mvd1;
}

// @ts-ignore: decorator
@inline
export function setCodedFlags(col: i32, coded: i32): void {
	leftCoded = coded;
	store<i32>(topCoded + (col << 2), coded);
}

// @ts-ignore: decorator
@inline
export function clearMvd(col: i32): void {
	leftMvd = 0;
	store<u64>(topMvd + (col << 3), 0);
}

// @ts-ignore: decorator
@inline
export function clearMvd1(col: i32): void {
	leftMvd1 = 0;
	store<u64>(topMvd1 + (col << 3), 0);
}

// @ts-ignore: decorator
@inline
export function clearMvdBoth(col: i32): void {
	leftMvd = 0;
	leftMvd1 = 0;
	store<u64>(topMvd + (col << 3), 0);
	store<u64>(topMvd1 + (col << 3), 0);
}

// @ts-ignore: decorator
@inline
export function setMvd16x16(col: i32, stored: i32): void {
	const s4 = (<u64>stored) * 0x0001000100010001;
	leftMvd = s4;
	store<u64>(topMvd + (col << 3), s4);
}

// @ts-ignore: decorator
@inline
export function setMvd16x16List(col: i32, stored: i32, list: i32): void {
	const s4 = (<u64>stored) * 0x0001000100010001;
	if (list == 0) {
		leftMvd = s4;
		store<u64>(topMvd + (col << 3), s4);
	} else {
		leftMvd1 = s4;
		store<u64>(topMvd1 + (col << 3), s4);
	}
}

// @ts-ignore: decorator
@inline
export function commitSubMvd(col: i32): void {
	leftMvd =
		<u64>load<u16>(curMvd + 6) |
		(<u64>load<u16>(curMvd + 14) << 16) |
		(<u64>load<u16>(curMvd + 22) << 32) |
		(<u64>load<u16>(curMvd + 30) << 48);
	store<u64>(topMvd + (col << 3), load<u64>(curMvd + 24));
}

// @ts-ignore: decorator
@inline
export function commitSubMvd1(col: i32): void {
	leftMvd1 =
		<u64>load<u16>(curMvd1 + 6) |
		(<u64>load<u16>(curMvd1 + 14) << 16) |
		(<u64>load<u16>(curMvd1 + 22) << 32) |
		(<u64>load<u16>(curMvd1 + 30) << 48);
	store<u64>(topMvd1 + (col << 3), load<u64>(curMvd1 + 24));
}

/** The left macroblock's flags, moved to the positions of the blocks that touch it. */
// @ts-ignore: decorator
@inline
export function leftFlags(flags: i32, missing: i32): i32 {
	const coded = flags & LEFT ? leftCoded : missing;
	return ((coded >> 5) & 0x505) | ((coded >> 1) & 0x550000) | (coded & 0x7000000);
}
// @ts-ignore: decorator
@inline
export function topFlags(col: i32, flags: i32, missing: i32): i32 {
	const coded = flags & TOP ? load<i32>(topCoded + (col << 2)) : missing;
	return ((coded >> 10) & 0x33) | ((coded >> 2) & 0x330000) | (coded & 0x7000000);
}

/** Sums of the neighbours' absolute mvds for a 16x16 partition (ras == 0), x | y << 16. */
// @ts-ignore: decorator
@inline
export function mvdSums16x16List(col: i32, flags: i32, list: i32): i32 {
	const lm = list == 0 ? leftMvd : leftMvd1;
	const tm = list == 0 ? topMvd : topMvd1;
	const a: u32 = flags & LEFT ? <u32>(lm & 0xffff) : 0;
	const b: u32 = flags & TOP ? <u32>load<u16>(tm + (col << 3)) : 0;
	return <i32>(((a & 0xff) + (b & 0xff)) | (((a >> 8) + (b >> 8)) << 16));
}

// @ts-ignore: decorator
@inline
export function mvdSums16x16(col: i32, flags: i32): i32 {
	return mvdSums16x16List(col, flags, 0);
}

/** Sums of the neighbours' absolute mvds, x | y << 16. */
// @ts-ignore: decorator
@inline
export function mvdSumsList(col: i32, flags: i32, ras: i32, list: i32): i32 {
	const cm = list == 0 ? curMvd : curMvd1;
	const lm = list == 0 ? leftMvd : leftMvd1;
	const tm = list == 0 ? topMvd : topMvd1;
	let a: u32 = 0;
	if (ras & 3) a = load<u16>(cm + ((ras - 1) << 1));
	else if (flags & LEFT) a = <u32>((lm >>> ((ras >> 2) << 4)) & 0xffff);
	let b: u32 = 0;
	if (ras > 3) b = load<u16>(cm + ((ras - 4) << 1));
	else if (flags & TOP) b = load<u16>(tm + (col << 3) + (ras << 1));
	return <i32>(((a & 0xff) + (b & 0xff)) | (((a >> 8) + (b >> 8)) << 16));
}

// @ts-ignore: decorator
@inline
export function mvdSums(col: i32, flags: i32, ras: i32): i32 {
	return mvdSumsList(col, flags, ras, 0);
}

/** The 4x4 blocks that a luma cbp value covers. */
// @ts-ignore: decorator
@inline
export function cbpBlocks(cbp: i32): i32 {
	return ((cbp & 1) | ((cbp & 2) << 3) | ((cbp & 4) << 6) | ((cbp & 8) << 9)) * 15;
}

export function skipContext(p: Picture, mb: i32, flags: i32): i32 {
	const kind = p.kind + mb;
	return (
		CTX_MB_SKIP +
		(flags & LEFT && load<u8>(kind - 1) != P_SKIP ? 1 : 0) +
		(flags & TOP && load<u8>(kind - p.mbWidth) != P_SKIP ? 1 : 0)
	);
}

export function skipContextB(p: Picture, mb: i32, flags: i32): i32 {
	const kind = p.kind + mb;
	return (
		CTX_MB_SKIP_B +
		(flags & LEFT && load<u8>(kind - 1) != P_SKIP ? 1 : 0) +
		(flags & TOP && load<u8>(kind - p.mbWidth) != P_SKIP ? 1 : 0)
	);
}

/** Context of bin 0 of B-slice `mb_type` (9.3.3.1.1.3): 0 when neighbour is B_Skip or B_Direct_16x16. */
export function mbTypeBContext0(p: Picture, mb: i32, flags: i32): i32 {
	const direct = p.directFlag + mb;
	return (
		CTX_MB_TYPE_B +
		(flags & LEFT && (load<u8>(direct - 1) & 0x10) == 0 ? 1 : 0) +
		(flags & TOP && (load<u8>(direct - p.mbWidth) & 0x10) == 0 ? 1 : 0)
	);
}

function notNxN(kind: i32): i32 {
	return kind != I_4X4 && kind != I_8X8 ? 1 : 0;
}
/** Context increment of mb_type in an I slice. */
export function intraTypeIncrement(p: Picture, mb: i32, flags: i32): i32 {
	const kind = p.kind + mb;
	return (
		(flags & LEFT ? notNxN(load<u8>(kind - 1)) : 0) +
		(flags & TOP ? notNxN(load<u8>(kind - p.mbWidth)) : 0)
	);
}

function hasChromaMode(p: Picture, mb: i32): i32 {
	const kind = <i32>load<u8>(p.kind + mb);
	return load<u8>(p.intraChromaMode + mb) != 0 && kind >= I_4X4 && kind != I_PCM ? 1 : 0;
}
export function chromaModeContext(p: Picture, mb: i32, flags: i32): i32 {
	return (
		CTX_INTRA_CHROMA +
		(flags & LEFT ? hasChromaMode(p, mb - 1) : 0) +
		(flags & TOP ? hasChromaMode(p, mb - p.mbWidth) : 0)
	);
}

export function transformContext(p: Picture, mb: i32, flags: i32): i32 {
	const at = p.transform8x8 + mb;
	return (
		CTX_TRANSFORM_8X8 +
		(flags & LEFT ? <i32>load<u8>(at - 1) : 0) +
		(flags & TOP ? <i32>load<u8>(at - p.mbWidth) : 0)
	);
}

/** Context of cbp bit `b8`, given the lower ones in `cbp`. A missing neighbour counts as coded. */
// @ts-ignore: decorator
@inline
export function cbpLumaContext(b8: i32, cbp: i32, left: i32, top: i32): i32 {
	if (b8 == 0) return CTX_CBP_LUMA + 3 - ((left >> 1) & 1) - ((top >> 1) & 2);
	if (b8 == 1) return CTX_CBP_LUMA + 3 - (cbp & 1) - ((top >> 2) & 2);
	if (b8 == 2) return CTX_CBP_LUMA + 3 - ((left >> 3) & 1) - ((cbp << 1) & 2);
	return CTX_CBP_LUMA + 3 - ((cbp >> 2) & 1) - (cbp & 2);
}
// @ts-ignore: decorator
@inline
export function leftCbp(p: Picture, mb: i32, flags: i32): i32 {
	return flags & LEFT ? <i32>load<u8>(p.cbp + mb - 1) : 15;
}
// @ts-ignore: decorator
@inline
export function topCbp(p: Picture, mb: i32, flags: i32): i32 {
	return flags & TOP ? <i32>load<u8>(p.cbp + mb - p.mbWidth) : 15;
}
// @ts-ignore: decorator
@inline
export function cbpChromaContext(left: i32, top: i32): i32 {
	return CTX_CBP_CHROMA + (left > 15 ? 1 : 0) + (top > 15 ? 2 : 0);
}
// @ts-ignore: decorator
@inline
export function cbpChromaAcContext(left: i32, top: i32): i32 {
	return CTX_CBP_CHROMA + 4 + (left >> 5) + ((top >> 4) & 2);
}

export function referenceContextList(p: Picture, mb: i32, flags: i32, b8: i32, list: i32): i32 {
	const refArr = list == 0 ? p.ref : p.ref1;
	const at = refArr + (mb << 2) + b8;
	let context = CTX_REF_IDX;
	if (b8 & 1) {
		if (load<i8>(at - 1) > 0 && (load<u8>(p.directFlag + mb) & (1 << (b8 - 1))) == 0) context++;
	} else if (
		flags & LEFT &&
		load<i8>(at - 3) > 0 &&
		(load<u8>(p.directFlag + mb - 1) & (1 << (b8 + 1))) == 0
	) {
		context++;
	}
	if (b8 & 2) {
		if (load<i8>(at - 2) > 0 && (load<u8>(p.directFlag + mb) & (1 << (b8 - 2))) == 0) context += 2;
	} else if (
		flags & TOP &&
		load<i8>(at - (p.mbWidth << 2) + 2) > 0 &&
		(load<u8>(p.directFlag + mb - p.mbWidth) & (1 << (b8 + 2))) == 0
	) {
		context += 2;
	}
	return context;
}

export function referenceContext(p: Picture, mb: i32, flags: i32, b8: i32): i32 {
	return referenceContextList(p, mb, flags, b8, 0);
}

/** The most probable Intra4x4 or Intra8x8 mode of the block at `ras` (8.3.1.1 and 8.3.2.1). */
export function predictIntraMode(p: Picture, mb: i32, flags: i32, ras: i32): i32 {
	const modes = p.intraMode + (mb << 4) + ras;
	const kind = p.kind + mb;
	let left = 2;
	if (ras & 3) left = load<u8>(modes - 1);
	else {
		if (!(flags & LEFT)) return 2;
		const other = <i32>load<u8>(kind - 1);
		if (other == I_4X4 || other == I_8X8) left = load<u8>(modes - 13);
		else if (other < I_4X4 && parameters.constrainedIntraPred) return 2;
	}
	let top = 2;
	if (ras > 3) top = load<u8>(modes - 4);
	else {
		if (!(flags & TOP)) return 2;
		const other = <i32>load<u8>(kind - p.mbWidth);
		if (other == I_4X4 || other == I_8X8) top = load<u8>(modes - (p.mbWidth << 4) + 12);
		else if (other < I_4X4 && parameters.constrainedIntraPred) return 2;
	}
	return min(left, top);
}
