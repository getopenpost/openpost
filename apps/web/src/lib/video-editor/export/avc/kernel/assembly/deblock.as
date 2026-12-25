/**
 * The deblocking filter (8.7). Whole edges are filtered 16 samples at a time: 16 luma lines, or
 * 8 lines of each chroma plane together. Vertical edges are transposed first.
 */
import {
	I_4X4,
	I_PCM,
	NZ_PER_MB,
	P_16X16,
	P_16X8,
	P_8X16,
	P_8X8,
	PRED_L0,
	PRED_L1,
	Picture,
	Planes,
	SLICE_REFS,
	Slice,
	chromaQp,
	identities,
	identitiesL1,
	parameters,
	sliceTypes,
	slices
} from './layout';

// Tables 8-16 and 8-17, checked against OpenH264. Indexes below 16 filter nothing.
const ALPHA: usize = memory.data<u8>([
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 5, 6, 7, 8, 9, 10, 12, 13, 15, 17, 20, 22,
	25, 28, 32, 36, 40, 45, 50, 56, 63, 71, 80, 90, 101, 113, 127, 144, 162, 182, 203, 226, 255, 255
]);
const BETA: usize = memory.data<u8>([
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 6, 6, 7, 7, 8, 8, 9,
	9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 18, 18
]);
/** tC0 for bS 1, 2 and 3 (52 entries each) by indexA. */
const TC0: usize = memory.data<u8>([
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
	2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 6, 6, 7, 8, 9, 10, 11, 13,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2,
	2, 2, 3, 3, 3, 4, 4, 5, 5, 6, 7, 8, 8, 10, 11, 12, 13, 15, 17,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3,
	3, 4, 4, 4, 5, 6, 6, 7, 8, 9, 10, 11, 13, 14, 16, 18, 20, 23, 25
]);

/**
 * Edge strengths of the current macroblock, one bit per 4x4 block (x + 4 * y): its left edge with
 * bS 1 and 2, its top edge with bS 1 and 2.
 */
let left1: i32 = 0;
let left2: i32 = 0;
let top1: i32 = 0;
let top2: i32 = 0;
/** Whether the left and top macroblock edges touch an intra macroblock (bS 4). */
let left4: bool = false;
let top4: bool = false;

/** Per macroblock, for the largest picture so far: blocks with coded levels, one bit per `ras`. */
let coded: usize = 0;

function codedBlocks(p: Picture, mb: i32): i32 {
	if ((load<u8>(p.cbp + mb) & 15) == 0) return 0;
	const counts = v128.load(p.nonZero + mb * NZ_PER_MB);
	const zero = i8x16.splat(0);
	if (load<u8>(p.transform8x8 + mb) == 0) {
		// From decoding order to raster order.
		const raster = i8x16.shuffle(counts, zero, 0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15);
		return i8x16.bitmask(i8x16.ne(raster, zero));
	}
	const any = i32x4.bitmask(i32x4.ne(counts, zero));
	return (
		(any & 1 ? 0x0033 : 0) | (any & 2 ? 0x00cc : 0) | (any & 4 ? 0x3300 : 0) | (any & 8 ? 0xcc00 : 0)
	);
}

// @ts-ignore: decorator
@inline
function mvClose(mvA: usize, mvB: usize): bool {
	const dx = <i32>load<i16>(mvA) - <i32>load<i16>(mvB);
	if (<u32>(dx + 3) > 6) return false;
	const dy = <i32>load<i16>(mvA, 2) - <i32>load<i16>(mvB, 2);
	return <u32>(dy + 3) <= 6;
}

/** B-slice H.264 8.7.2.1 motion difference between 4x4 block (mbA, a) and (mbB, b). */
function motionDiffersB(p: Picture, mbA: i32, a: i32, mbB: i32, b: i32): bool {
	const sliceA = <i32>load<u8>(p.slice + mbA);
	const sliceB = <i32>load<u8>(p.slice + mbB);
	const b8A = ((a >> 3) << 1) + ((a & 3) >> 1);
	const b8B = ((b >> 3) << 1) + ((b & 3) >> 1);
	const pfA = load<u8>(sliceTypes + sliceA) == 1 ? <i32>load<u8>(p.predFlag + (mbA << 2) + b8A) : PRED_L0;
	const pfB = load<u8>(sliceTypes + sliceB) == 1 ? <i32>load<u8>(p.predFlag + (mbB << 2) + b8B) : PRED_L0;
	const has0A = (pfA & PRED_L0) != 0;
	const has1A = (pfA & PRED_L1) != 0;
	const has0B = (pfB & PRED_L0) != 0;
	const has1B = (pfB & PRED_L1) != 0;
	const nA = (has0A ? 1 : 0) + (has1A ? 1 : 0);
	const nB = (has0B ? 1 : 0) + (has1B ? 1 : 0);
	if (nA != nB) return true;
	const id0A = has0A
		? <i32>load<u8>(identities + sliceA * SLICE_REFS + <i32>load<i8>(p.ref + (mbA << 2) + b8A))
		: -1;
	const id1A = has1A
		? <i32>load<u8>(identitiesL1 + sliceA * SLICE_REFS + <i32>load<i8>(p.ref1 + (mbA << 2) + b8A))
		: -1;
	const id0B = has0B
		? <i32>load<u8>(identities + sliceB * SLICE_REFS + <i32>load<i8>(p.ref + (mbB << 2) + b8B))
		: -1;
	const id1B = has1B
		? <i32>load<u8>(identitiesL1 + sliceB * SLICE_REFS + <i32>load<i8>(p.ref1 + (mbB << 2) + b8B))
		: -1;
	const mv0A = p.mv + ((mbA * 16 + a) << 2);
	const mv1A = p.mv1 + ((mbA * 16 + a) << 2);
	const mv0B = p.mv + ((mbB * 16 + b) << 2);
	const mv1B = p.mv1 + ((mbB * 16 + b) << 2);
	if (nA == 1) {
		const idA = has0A ? id0A : id1A;
		const idB = has0B ? id0B : id1B;
		if (idA != idB) return true;
		return !mvClose(has0A ? mv0A : mv1A, has0B ? mv0B : mv1B);
	}
	const directOk = id0A == id0B && id1A == id1B && mvClose(mv0A, mv0B) && mvClose(mv1A, mv1B);
	if (directOk) return false;
	const crossOk = id0A == id1B && id1A == id0B && mvClose(mv0A, mv1B) && mvClose(mv1A, mv0B);
	return !crossOk;
}

/** Fast check for whether two 16x16/P_SKIP macroblocks differ in motion or reference picture. */
// @ts-ignore: decorator
@inline
function motionDiffersWhole(p: Picture, mbA: i32, sliceA: i32, mbB: i32): bool {
	const sliceB = <i32>load<u8>(p.slice + mbB);
	if (load<u8>(sliceTypes + sliceA) == 1 || load<u8>(sliceTypes + sliceB) == 1) {
		return motionDiffersB(p, mbA, 0, mbB, 0);
	}
	const mvA = p.mv + (mbA << 6);
	const mvB = p.mv + (mbB << 6);
	const refA = <i32>load<i8>(p.ref + (mbA << 2));
	const refB = <i32>load<i8>(p.ref + (mbB << 2));
	if (load<i32>(mvA) == load<i32>(mvB) && refA == refB && sliceA == sliceB) return false;
	const idA = load<u8>(identities + sliceA * SLICE_REFS + refA);
	const idB = load<u8>(identities + sliceB * SLICE_REFS + refB);
	if (idA != idB) return true;
	const dx = <i32>load<i16>(mvA) - <i32>load<i16>(mvB);
	if (<u32>(dx + 3) > 6) return true;
	const dy = <i32>load<i16>(mvA, 2) - <i32>load<i16>(mvB, 2);
	return <u32>(dy + 3) > 6;
}

/** Whether two 4x4 blocks, given as macroblock and `ras`, are predicted from different places. */
// @ts-ignore: decorator
@inline
function motionDiffers(p: Picture, mbA: i32, a: i32, mbB: i32, b: i32): bool {
	const sliceA = <i32>load<u8>(p.slice + mbA);
	const sliceB = <i32>load<u8>(p.slice + mbB);
	if (load<u8>(sliceTypes + sliceA) == 1 || load<u8>(sliceTypes + sliceB) == 1) {
		return motionDiffersB(p, mbA, a, mbB, b);
	}
	const mvA = p.mv + ((mbA * 16 + a) << 2);
	const mvB = p.mv + ((mbB * 16 + b) << 2);
	const refA = <i32>load<i8>(p.ref + mbA * 4 + ((a >> 3) << 1) + ((a & 3) >> 1));
	const refB = <i32>load<i8>(p.ref + mbB * 4 + ((b >> 3) << 1) + ((b & 3) >> 1));
	if (load<i32>(mvA) == load<i32>(mvB) && refA == refB && sliceA == sliceB) return false;
	const idA = load<u8>(identities + sliceA * SLICE_REFS + refA);
	const idB = load<u8>(identities + sliceB * SLICE_REFS + refB);
	if (idA != idB) return true;
	const dx = <i32>load<i16>(mvA) - <i32>load<i16>(mvB);
	if (<u32>(dx + 3) > 6) return true;
	const dy = <i32>load<i16>(mvA, 2) - <i32>load<i16>(mvB, 2);
	return <u32>(dy + 3) > 6;
}

/** Same-macroblock version of `motionDiffers` (same slice, hoisted `idBase`). */
// @ts-ignore: decorator
@inline
function motionDiffersInner(p: Picture, mb: i32, idBase: usize, a: i32, b: i32): bool {
	if (load<u8>(sliceTypes + <i32>load<u8>(p.slice + mb)) == 1) {
		return motionDiffersB(p, mb, a, mb, b);
	}
	const mvBase = p.mv + (mb << 6);
	const mvA = mvBase + (a << 2);
	const mvB = mvBase + (b << 2);
	const rBase = p.ref + (mb << 2);
	const refA = <i32>load<i8>(rBase + ((a >> 3) << 1) + ((a & 3) >> 1));
	const refB = <i32>load<i8>(rBase + ((b >> 3) << 1) + ((b & 3) >> 1));
	if (load<i32>(mvA) == load<i32>(mvB) && refA == refB) return false;
	if (refA != refB && load<u8>(idBase + refA) != load<u8>(idBase + refB)) return true;
	const dx = <i32>load<i16>(mvA) - <i32>load<i16>(mvB);
	if (<u32>(dx + 3) > 6) return true;
	const dy = <i32>load<i16>(mvA, 2) - <i32>load<i16>(mvB, 2);
	return <u32>(dy + 3) > 6;
}

/** Fill the strengths of an inter macroblock. `left` and `top` are -1 for edges not filtered. */
function interStrengths(p: Picture, mb: i32, left: i32, top: i32): void {
	const kind = <i32>load<u8>(p.kind + mb);
	const own = <i32>load<u16>(coded + (mb << 1));
	let l1 = 0;
	let l2 = (own | (own << 1)) & 0xeeee;
	let t1 = 0;
	let t2 = (own | (own << 4)) & 0xfff0;
	left4 = false;
	top4 = false;
	const sliceMb = <i32>load<u8>(p.slice + mb);
	const isB = load<u8>(sliceTypes + sliceMb) == 1;
	// B_Skip and B_Direct_16x16 can differ across their four 8x8 blocks when colZeroFlag varies.
	const whole =
		(kind == P_16X16 && (!isB || (load<u8>(p.directFlag + mb) & 0x10) == 0)) ||
		(kind == 0 && !isB);
	if (left >= 0) {
		const other = <i32>load<u8>(p.kind + left);
		if (other >= I_4X4) left4 = true;
		else {
			const otherIsB = load<u8>(sliceTypes + <i32>load<u8>(p.slice + left)) == 1;
			const otherWhole =
				(other == P_16X16 && (!otherIsB || (load<u8>(p.directFlag + left) & 0x10) == 0)) ||
				(other == 0 && !otherIsB);
			l2 |= (own | (<i32>load<u16>(coded + (left << 1)) >> 3)) & 0x1111;
			if (whole && otherWhole) {
				if ((l2 & 0x1111) != 0x1111 && motionDiffersWhole(p, mb, sliceMb, left)) l1 = 0x1111;
			} else {
				for (let r = 0; r < 16; r += 4) if (motionDiffers(p, mb, r, left, r + 3)) l1 |= 1 << r;
			}
		}
	}
	if (top >= 0) {
		const other = <i32>load<u8>(p.kind + top);
		if (other >= I_4X4) top4 = true;
		else {
			const otherIsB = load<u8>(sliceTypes + <i32>load<u8>(p.slice + top)) == 1;
			const otherWhole =
				(other == P_16X16 && (!otherIsB || (load<u8>(p.directFlag + top) & 0x10) == 0)) ||
				(other == 0 && !otherIsB);
			t2 |= (own | (<i32>load<u16>(coded + (top << 1)) >> 12)) & 0x000f;
			if (whole && otherWhole) {
				if ((t2 & 0x000f) != 0x000f && motionDiffersWhole(p, mb, sliceMb, top)) t1 = 0x000f;
			} else {
				for (let c = 0; c < 4; c++) if (motionDiffers(p, mb, c, top, c + 12)) t1 |= 1 << c;
			}
		}
	}
	if (!whole) {
		const idBase = identities + sliceMb * SLICE_REFS;
		if (kind == P_16X8) {
			if (motionDiffersInner(p, mb, idBase, 8, 4)) t1 |= 0x0f00;
		} else if (kind == P_8X16) {
			if (motionDiffersInner(p, mb, idBase, 2, 1)) l1 |= 0x4444;
		} else {
			for (let r = 0; r < 16; r += 4) {
				for (let c = 1; c < 4; c++)
					if (motionDiffersInner(p, mb, idBase, r + c, r + c - 1)) l1 |= 1 << (r + c);
			}
			for (let b = 4; b < 16; b++) if (motionDiffersInner(p, mb, idBase, b, b - 4)) t1 |= 1 << b;
		}
	}
	if (load<u8>(p.transform8x8 + mb) != 0) {
		l1 &= 0x5555;
		l2 &= 0x5555;
		t1 &= 0x0f0f;
		t2 &= 0x0f0f;
	}
	left1 = l1;
	left2 = l2;
	top1 = t1;
	top2 = t2;
}

// @ts-ignore: decorator
@inline
function difference(a: v128, b: v128): v128 {
	return v128.or(i8x16.sub_sat_u(a, b), i8x16.sub_sat_u(b, a));
}

/** All ones where `|a - b| <= limitMinus1` (i.e. `< limit`). */
// @ts-ignore: decorator
@inline
function nearM1(a: v128, b: v128, limitMinus1: v128): v128 {
	return i8x16.eq(i8x16.sub_sat_u(difference(a, b), limitMinus1), i8x16.splat(0));
}

/** The eight lines of samples across an edge, p3 to q3. */
let p3: v128 = i8x16.splat(0);
let p2: v128 = i8x16.splat(0);
let p1: v128 = i8x16.splat(0);
let p0: v128 = i8x16.splat(0);
let q0: v128 = i8x16.splat(0);
let q1: v128 = i8x16.splat(0);
let q2: v128 = i8x16.splat(0);
let q3: v128 = i8x16.splat(0);

/** p0 and q0 moved by the clipped delta, for bS below 4. `tc` is 0 where nothing is filtered. */
// @ts-ignore: decorator
@inline
function moveMiddle(P1: v128, P0: v128, Q0: v128, Q1: v128, tc: v128): void {
	const four = i16x8.splat(4);
	const low = i16x8.shr_s(
		i16x8.add(
			i16x8.add(
				i16x8.shl(i16x8.sub(i16x8.extend_low_i8x16_u(Q0), i16x8.extend_low_i8x16_u(P0)), 2),
				i16x8.sub(i16x8.extend_low_i8x16_u(P1), i16x8.extend_low_i8x16_u(Q1))
			),
			four
		),
		3
	);
	const high = i16x8.shr_s(
		i16x8.add(
			i16x8.add(
				i16x8.shl(i16x8.sub(i16x8.extend_high_i8x16_u(Q0), i16x8.extend_high_i8x16_u(P0)), 2),
				i16x8.sub(i16x8.extend_high_i8x16_u(P1), i16x8.extend_high_i8x16_u(Q1))
			),
			four
		),
		3
	);
	const zero = i8x16.splat(0);
	const delta = i8x16.narrow_i16x8_s(low, high);
	const u = i8x16.min_s(i8x16.max_s(delta, zero), tc);
	const d = i8x16.min_s(i8x16.max_s(i8x16.sub_sat_s(zero, delta), zero), tc);
	p0 = i8x16.sub_sat_u(i8x16.add_sat_u(P0, u), d);
	q0 = i8x16.add_sat_u(i8x16.sub_sat_u(Q0, u), d);
}

/** (outer + avg(p0, q0)) >> 1 limited to `near` +- tc0, where `mask` is set. */
// @ts-ignore: decorator
@inline
function moveOuter(outer: v128, middle: v128, own: v128, tc0: v128, mask: v128): v128 {
	const rounded = i8x16.avgr_u(outer, middle);
	const target = i8x16.sub(rounded, v128.and(v128.xor(outer, middle), i8x16.splat(1)));
	const limited = i8x16.min_u(
		i8x16.max_u(target, i8x16.sub_sat_u(own, tc0)),
		i8x16.add_sat_u(own, tc0)
	);
	return v128.bitselect(limited, own, mask);
}

/** bS 1 to 3 on p2 to q2. `segments` is all ones where the edge is filtered. */
// @ts-ignore: decorator
@inline
function filterLuma(alpha: i32, beta: i32, tc0: v128, segments: v128): bool {
	const P2 = p2;
	const P1 = p1;
	const P0 = p0;
	const Q0 = q0;
	const Q1 = q1;
	const Q2 = q2;
	const alphaM1 = i8x16.splat(<i8>(alpha - 1));
	const betaM1 = i8x16.splat(<i8>(beta - 1));
	const mask = v128.and(
		v128.and(nearM1(P0, Q0, alphaM1), nearM1(P1, P0, betaM1)),
		v128.and(nearM1(Q1, Q0, betaM1), segments)
	);
	if (!v128.any_true(mask)) return false;
	const smoothP = v128.and(nearM1(P2, P0, betaM1), mask);
	const smoothQ = v128.and(nearM1(Q2, Q0, betaM1), mask);
	const middle = i8x16.avgr_u(P0, Q0);
	p1 = moveOuter(P2, middle, P1, tc0, smoothP);
	q1 = moveOuter(Q2, middle, Q1, tc0, smoothQ);
	const tc = i8x16.sub(i8x16.sub(v128.and(tc0, mask), smoothP), smoothQ);
	moveMiddle(P1, P0, Q0, Q1, tc);
	return true;
}

// @ts-ignore: decorator
@inline
function strongHalf(
	a3: v128,
	a2: v128,
	a1: v128,
	a0: v128,
	b0: v128,
	b1: v128,
	part: i32
): v128 {
	const two = i16x8.splat(2);
	const sum = i16x8.add(i16x8.add(a1, a0), b0);
	if (part == 0) {
		return i16x8.shr_u(
			i16x8.add(i16x8.add(i16x8.add(a2, b1), i16x8.add(sum, sum)), i16x8.splat(4)),
			3
		);
	}
	if (part == 1) return i16x8.shr_u(i16x8.add(i16x8.add(a2, sum), two), 2);
	const outer = i16x8.add(i16x8.shl(i16x8.add(a3, a2), 1), a2);
	return i16x8.shr_u(i16x8.add(i16x8.add(outer, sum), i16x8.splat(4)), 3);
}

// @ts-ignore: decorator
@inline
function strongSide(a3: v128, a2: v128, a1: v128, a0: v128, b0: v128, b1: v128, part: i32): v128 {
	return i8x16.narrow_i16x8_u(
		strongHalf(
			i16x8.extend_low_i8x16_u(a3),
			i16x8.extend_low_i8x16_u(a2),
			i16x8.extend_low_i8x16_u(a1),
			i16x8.extend_low_i8x16_u(a0),
			i16x8.extend_low_i8x16_u(b0),
			i16x8.extend_low_i8x16_u(b1),
			part
		),
		strongHalf(
			i16x8.extend_high_i8x16_u(a3),
			i16x8.extend_high_i8x16_u(a2),
			i16x8.extend_high_i8x16_u(a1),
			i16x8.extend_high_i8x16_u(a0),
			i16x8.extend_high_i8x16_u(b0),
			i16x8.extend_high_i8x16_u(b1),
			part
		)
	);
}

/** (2 * outer + own + other + 2) >> 2 */
// @ts-ignore: decorator
@inline
function weak(outer: v128, own: v128, other: v128): v128 {
	const down = i8x16.sub(
		i8x16.avgr_u(own, other),
		v128.and(v128.xor(own, other), i8x16.splat(1))
	);
	return i8x16.avgr_u(outer, down);
}

/** bS 4 on p3 to q3. */
function filterLumaStrong(alpha: i32, beta: i32): bool {
	const alphaM1 = i8x16.splat(<i8>(alpha - 1));
	const betaM1 = i8x16.splat(<i8>(beta - 1));
	const P3 = p3;
	const P2 = p2;
	const P1 = p1;
	const P0 = p0;
	const Q0 = q0;
	const Q1 = q1;
	const Q2 = q2;
	const Q3 = q3;
	const mask = v128.and(
		v128.and(nearM1(P0, Q0, alphaM1), nearM1(P1, P0, betaM1)),
		nearM1(Q1, Q0, betaM1)
	);
	if (!v128.any_true(mask)) return false;
	const flat = v128.and(nearM1(P0, Q0, i8x16.splat(<i8>((alpha >> 2) + 1))), mask);
	const strongP = v128.and(nearM1(P2, P0, betaM1), flat);
	const strongQ = v128.and(nearM1(Q2, Q0, betaM1), flat);
	p0 = v128.bitselect(
		strongSide(P3, P2, P1, P0, Q0, Q1, 0),
		v128.bitselect(weak(P1, P0, Q1), P0, mask),
		strongP
	);
	q0 = v128.bitselect(
		strongSide(Q3, Q2, Q1, Q0, P0, P1, 0),
		v128.bitselect(weak(Q1, Q0, P1), Q0, mask),
		strongQ
	);
	p1 = v128.bitselect(strongSide(P3, P2, P1, P0, Q0, Q1, 1), P1, strongP);
	q1 = v128.bitselect(strongSide(Q3, Q2, Q1, Q0, P0, P1, 1), Q1, strongQ);
	p2 = v128.bitselect(strongSide(P3, P2, P1, P0, Q0, Q1, 2), P2, strongP);
	q2 = v128.bitselect(strongSide(Q3, Q2, Q1, Q0, P0, P1, 2), Q2, strongQ);
	return true;
}

/** Read 16 rows of 8 samples from `at` as six (weak) or eight (strong) column vectors. */
// @ts-ignore: decorator
@inline
function loadColumns(at: usize, stride: usize, needOuter: bool): void {
	const s2 = stride << 1;
	const s4 = stride << 2;
	const s8 = stride << 3;
	const s3 = s2 + stride;
	const mid = at + s4;
	const low = at + s8;
	const end = low + s4;
	const r0 = v128.load64_lane(low, v128.load64_zero(at), 1);
	const r1 = v128.load64_lane(low + stride, v128.load64_zero(at + stride), 1);
	const r2 = v128.load64_lane(low + s2, v128.load64_zero(at + s2), 1);
	const r3 = v128.load64_lane(low + s3, v128.load64_zero(at + s3), 1);
	const r4 = v128.load64_lane(end, v128.load64_zero(mid), 1);
	const r5 = v128.load64_lane(end + stride, v128.load64_zero(mid + stride), 1);
	const r6 = v128.load64_lane(end + s2, v128.load64_zero(mid + s2), 1);
	const r7 = v128.load64_lane(end + s3, v128.load64_zero(mid + s3), 1);
	const a0 = interleaveLow8(r0, r1);
	const a1 = interleaveLow8(r2, r3);
	const a2 = interleaveLow8(r4, r5);
	const a3 = interleaveLow8(r6, r7);
	const a4 = interleaveHigh8(r0, r1);
	const a5 = interleaveHigh8(r2, r3);
	const a6 = interleaveHigh8(r4, r5);
	const a7 = interleaveHigh8(r6, r7);
	const b0 = interleaveLow16(a0, a1);
	const b1 = interleaveHigh16(a0, a1);
	const b2 = interleaveLow16(a2, a3);
	const b3 = interleaveHigh16(a2, a3);
	const b4 = interleaveLow16(a4, a5);
	const b5 = interleaveHigh16(a4, a5);
	const b6 = interleaveLow16(a6, a7);
	const b7 = interleaveHigh16(a6, a7);
	const c0 = interleaveLow32(b0, b2);
	const c1 = interleaveHigh32(b0, b2);
	const c2 = interleaveLow32(b1, b3);
	const c3 = interleaveHigh32(b1, b3);
	const c4 = interleaveLow32(b4, b6);
	const c5 = interleaveHigh32(b4, b6);
	const c6 = interleaveLow32(b5, b7);
	const c7 = interleaveHigh32(b5, b7);
	if (needOuter) p3 = i64x2.shuffle(c0, c4, 0, 2);
	p2 = i64x2.shuffle(c0, c4, 1, 3);
	p1 = i64x2.shuffle(c1, c5, 0, 2);
	p0 = i64x2.shuffle(c1, c5, 1, 3);
	q0 = i64x2.shuffle(c2, c6, 0, 2);
	q1 = i64x2.shuffle(c2, c6, 1, 3);
	q2 = i64x2.shuffle(c3, c7, 0, 2);
	if (needOuter) q3 = i64x2.shuffle(c3, c7, 1, 3);
}

// @ts-ignore: decorator
@inline
function interleaveLow8(a: v128, b: v128): v128 {
	return i8x16.shuffle(a, b, 0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23);
}
// @ts-ignore: decorator
@inline
function interleaveHigh8(a: v128, b: v128): v128 {
	return i8x16.shuffle(a, b, 8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31);
}
// @ts-ignore: decorator
@inline
function interleaveLow16(a: v128, b: v128): v128 {
	return i16x8.shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11);
}
// @ts-ignore: decorator
@inline
function interleaveHigh16(a: v128, b: v128): v128 {
	return i16x8.shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15);
}
// @ts-ignore: decorator
@inline
function interleaveLow32(a: v128, b: v128): v128 {
	return i32x4.shuffle(a, b, 0, 4, 1, 5);
}
// @ts-ignore: decorator
@inline
function interleaveHigh32(a: v128, b: v128): v128 {
	return i32x4.shuffle(a, b, 2, 6, 3, 7);
}

/** Write four columns, 16 rows each. */
// @ts-ignore: decorator
@inline
function storeColumns(at: usize, stride: usize, a: v128, b: v128, c: v128, d: v128): void {
	const ab = interleaveLow8(a, b);
	const cd = interleaveLow8(c, d);
	const abHigh = interleaveHigh8(a, b);
	const cdHigh = interleaveHigh8(c, d);
	at = storeRows(at, stride, interleaveLow16(ab, cd));
	at = storeRows(at, stride, interleaveHigh16(ab, cd));
	at = storeRows(at, stride, interleaveLow16(abHigh, cdHigh));
	storeRows(at, stride, interleaveHigh16(abHigh, cdHigh));
}

// @ts-ignore: decorator
@inline
function storeRows(at: usize, stride: usize, rows: v128): usize {
	v128.store32_lane(at, rows, 0);
	v128.store32_lane(at + stride, rows, 1);
	at += stride << 1;
	v128.store32_lane(at, rows, 2);
	v128.store32_lane(at + stride, rows, 3);
	return at + (stride << 1);
}

/** Spread one byte per 4x4 segment over the lines of an edge. */
// @ts-ignore: decorator
@inline
function lumaSegments(bytes: i32): v128 {
	return i8x16.swizzle(
		i32x4.splat(bytes),
		i8x16(0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3)
	);
}
// @ts-ignore: decorator
@inline
function chromaSegments(cb: i32, cr: i32): v128 {
	return i8x16.swizzle(
		i32x4.replace_lane(i32x4.splat(cb), 1, cr),
		i8x16(0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7)
	);
}

let alphaOffset: i32 = 0;
let betaOffset: i32 = 0;

// @ts-ignore: decorator
@inline
function clipIndex(qp: i32): i32 {
	return min(max(qp, 0), 51);
}

/** Vertical luma edge (bS 1..3). */
function lumaEdgeV(at: usize, stride: usize, one: i32, two: i32, intra: bool, qp: i32): void {
	const index = clipIndex(qp + alphaOffset);
	const alpha = <i32>load<u8>(ALPHA + index);
	const beta = <i32>load<u8>(BETA + clipIndex(qp + betaOffset));
	if (alpha == 0 || beta == 0) return;
	const tcOne = <i32>load<u8>(TC0 + index);
	const tcTwo = <i32>load<u8>(TC0 + index + (intra ? 104 : 52));
	const tc0 = lumaSegments(one * tcOne + two * tcTwo);
	const segments = lumaSegments((one | two) * 255);
	loadColumns(at - 4, stride, false);
	if (filterLuma(alpha, beta, tc0, segments)) storeColumns(at - 2, stride, p1, p0, q0, q1);
}

/** Horizontal luma edge (bS 1..3). Loads p2/q2 only if at least one sample passes the p1..q1 gate. */
function lumaEdgeH(at: usize, stride: usize, one: i32, two: i32, intra: bool, qp: i32): void {
	const index = clipIndex(qp + alphaOffset);
	const alpha = <i32>load<u8>(ALPHA + index);
	const beta = <i32>load<u8>(BETA + clipIndex(qp + betaOffset));
	if (alpha == 0 || beta == 0) return;
	const P0 = v128.load(at - stride);
	const Q0 = v128.load(at);
	const segments = lumaSegments((one | two) * 255);
	const m0 = v128.and(nearM1(P0, Q0, i8x16.splat(<i8>(alpha - 1))), segments);
	if (!v128.any_true(m0)) return;
	const s2 = stride << 1;
	const P1 = v128.load(at - s2);
	const Q1 = v128.load(at + stride);
	const betaM1 = i8x16.splat(<i8>(beta - 1));
	const mask = v128.and(v128.and(m0, nearM1(P1, P0, betaM1)), nearM1(Q1, Q0, betaM1));
	if (!v128.any_true(mask)) return;
	const P2 = v128.load(at - s2 - stride);
	const Q2 = v128.load(at + s2);
	const tcOne = <i32>load<u8>(TC0 + index);
	const tcTwo = <i32>load<u8>(TC0 + index + (intra ? 104 : 52));
	const tc0 = lumaSegments(one * tcOne + two * tcTwo);
	const smoothP = v128.and(nearM1(P2, P0, betaM1), mask);
	const smoothQ = v128.and(nearM1(Q2, Q0, betaM1), mask);
	const middle = i8x16.avgr_u(P0, Q0);
	const outP1 = moveOuter(P2, middle, P1, tc0, smoothP);
	const outQ1 = moveOuter(Q2, middle, Q1, tc0, smoothQ);
	const tc = i8x16.sub(i8x16.sub(v128.and(tc0, mask), smoothP), smoothQ);
	moveMiddle(P1, P0, Q0, Q1, tc);
	v128.store(at - s2, outP1);
	v128.store(at - stride, p0);
	v128.store(at, q0);
	v128.store(at + stride, outQ1);
}

function lumaEdgeStrongV(at: usize, stride: usize, qp: i32): void {
	const alpha = <i32>load<u8>(ALPHA + clipIndex(qp + alphaOffset));
	const beta = <i32>load<u8>(BETA + clipIndex(qp + betaOffset));
	if (alpha == 0 || beta == 0) return;
	loadColumns(at - 4, stride, true);
	if (!filterLumaStrong(alpha, beta)) return;
	storeColumns(at - 4, stride, p3, p2, p1, p0);
	storeColumns(at, stride, q0, q1, q2, q3);
}

function lumaEdgeStrongH(at: usize, stride: usize, qp: i32): void {
	const alpha = <i32>load<u8>(ALPHA + clipIndex(qp + alphaOffset));
	const beta = <i32>load<u8>(BETA + clipIndex(qp + betaOffset));
	if (alpha == 0 || beta == 0) return;
	const s2 = stride << 1;
	p3 = v128.load(at - s2 - s2);
	p2 = v128.load(at - s2 - stride);
	p1 = v128.load(at - s2);
	p0 = v128.load(at - stride);
	q0 = v128.load(at);
	q1 = v128.load(at + stride);
	q2 = v128.load(at + s2);
	q3 = v128.load(at + s2 + stride);
	if (!filterLumaStrong(alpha, beta)) return;
	v128.store(at - s2 - stride, p2);
	v128.store(at - s2, p1);
	v128.store(at - stride, p0);
	v128.store(at, q0);
	v128.store(at + stride, q1);
	v128.store(at + s2, q2);
}

// @ts-ignore: decorator
@inline
function pair(low: usize, high: usize): v128 {
	return v128.load64_lane(high, v128.load64_zero(low), 1);
}
// @ts-ignore: decorator
@inline
function storePair(low: usize, high: usize, value: v128): void {
	v128.store64_lane(low, value, 0);
	v128.store64_lane(high, value, 1);
}
/** Four rows of four samples. */
// @ts-ignore: decorator
@inline
function loadRows4(at: usize, stride: usize): v128 {
	const s2 = stride << 1;
	let rows = v128.load32_zero(at);
	rows = v128.load32_lane(at + stride, rows, 1);
	rows = v128.load32_lane(at + s2, rows, 2);
	return v128.load32_lane(at + s2 + stride, rows, 3);
}

/** Shared chroma filter core once P1, P0, Q0, Q1 are loaded. Returns true when samples change. */
// @ts-ignore: decorator
@inline
function filterChromaCore(
	P1: v128,
	P0: v128,
	Q0: v128,
	Q1: v128,
	one: i32,
	two: i32,
	intra: bool,
	strong: bool,
	qpU: i32,
	qpV: i32
): bool {
	if (!v128.any_true(v128.or(v128.xor(P0, Q0), v128.or(v128.xor(P1, P0), v128.xor(Q1, Q0))))) {
		return false;
	}
	const indexU = clipIndex(qpU + alphaOffset);
	const alphaU = <i32>load<u8>(ALPHA + indexU);
	const betaU = <i32>load<u8>(BETA + clipIndex(qpU + betaOffset));
	let alphaM1: v128;
	let betaM1: v128;
	let lines: v128;
	let indexV = indexU;
	if (qpU == qpV) {
		if (alphaU == 0 || betaU == 0) return false;
		const seg = (one | two) * 255;
		lines = chromaSegments(seg, seg);
		alphaM1 = i8x16.splat(<i8>(alphaU - 1));
		betaM1 = i8x16.splat(<i8>(betaU - 1));
	} else {
		indexV = clipIndex(qpV + alphaOffset);
		const alphaV = <i32>load<u8>(ALPHA + indexV);
		const betaV = <i32>load<u8>(BETA + clipIndex(qpV + betaOffset));
		const onU = alphaU != 0 && betaU != 0;
		const onV = alphaV != 0 && betaV != 0;
		if (!onU && !onV) return false;
		const seg = (one | two) * 255;
		lines = chromaSegments(onU ? seg : 0, onV ? seg : 0);
		alphaM1 = i64x2.replace_lane(
			i8x16.splat(<i8>(max(alphaU, 1) - 1)),
			1,
			<i64>(max(alphaV, 1) - 1) * 0x0101010101010101
		);
		betaM1 = i64x2.replace_lane(
			i8x16.splat(<i8>(max(betaU, 1) - 1)),
			1,
			<i64>(max(betaV, 1) - 1) * 0x0101010101010101
		);
	}
	const mask = v128.and(
		v128.and(nearM1(P0, Q0, alphaM1), nearM1(P1, P0, betaM1)),
		v128.and(nearM1(Q1, Q0, betaM1), lines)
	);
	if (!v128.any_true(mask)) return false;
	if (strong) {
		p0 = v128.bitselect(weak(P1, P0, Q1), P0, mask);
		q0 = v128.bitselect(weak(Q1, Q0, P1), Q0, mask);
	} else {
		const next: usize = intra ? 104 : 52;
		const tcU = one * (load<u8>(TC0 + indexU) + 1) + two * (load<u8>(TC0 + indexU + next) + 1);
		const tcV =
			indexU == indexV
				? tcU
				: one * (load<u8>(TC0 + indexV) + 1) + two * (load<u8>(TC0 + indexV + next) + 1);
		moveMiddle(P1, P0, Q0, Q1, v128.and(chromaSegments(tcU, tcV), mask));
	}
	return true;
}

/** Vertical chroma edge for both Cb and Cr. */
function chromaEdgeV(
	u: usize,
	v: usize,
	stride: usize,
	one: i32,
	two: i32,
	intra: bool,
	strong: bool,
	qpU: i32,
	qpV: i32
): void {
	const s4 = stride << 2;
	const a = loadRows4(u - 2, stride);
	const b = loadRows4(u - 2 + s4, stride);
	const c = loadRows4(v - 2, stride);
	const d = loadRows4(v - 2 + s4, stride);
	// Early exit before transposing when every row has p1 == p0 == q0 == q1 across both planes.
	const uA = i8x16.shuffle(a, a, 1, 1, 1, 1, 5, 5, 5, 5, 9, 9, 9, 9, 13, 13, 13, 13);
	const uB = i8x16.shuffle(b, b, 1, 1, 1, 1, 5, 5, 5, 5, 9, 9, 9, 9, 13, 13, 13, 13);
	const uC = i8x16.shuffle(c, c, 1, 1, 1, 1, 5, 5, 5, 5, 9, 9, 9, 9, 13, 13, 13, 13);
	const uD = i8x16.shuffle(d, d, 1, 1, 1, 1, 5, 5, 5, 5, 9, 9, 9, 9, 13, 13, 13, 13);
	if (
		!v128.any_true(
			v128.or(
				v128.or(v128.xor(a, uA), v128.xor(b, uB)),
				v128.or(v128.xor(c, uC), v128.xor(d, uD))
			)
		)
	) {
		return;
	}
	const group = i8x16(0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15);
	const a1 = i8x16.swizzle(a, group);
	const b1 = i8x16.swizzle(b, group);
	const c1 = i8x16.swizzle(c, group);
	const d1 = i8x16.swizzle(d, group);
	const ab = interleaveLow32(a1, b1);
	const abHigh = interleaveHigh32(a1, b1);
	const cd = interleaveLow32(c1, d1);
	const cdHigh = interleaveHigh32(c1, d1);
	const P1 = i64x2.shuffle(ab, cd, 0, 2);
	const P0 = i64x2.shuffle(ab, cd, 1, 3);
	const Q0 = i64x2.shuffle(abHigh, cdHigh, 0, 2);
	const Q1 = i64x2.shuffle(abHigh, cdHigh, 1, 3);
	if (!filterChromaCore(P1, P0, Q0, Q1, one, two, intra, strong, qpU, qpV)) return;
	storeRows2(u - 1, stride, interleaveLow8(p0, q0));
	storeRows2(v - 1, stride, interleaveHigh8(p0, q0));
}

/** Horizontal chroma edge for both Cb and Cr. */
function chromaEdgeH(
	u: usize,
	v: usize,
	stride: usize,
	one: i32,
	two: i32,
	intra: bool,
	strong: bool,
	qpU: i32,
	qpV: i32
): void {
	const s2 = stride << 1;
	const P1 = pair(u - s2, v - s2);
	const P0 = pair(u - stride, v - stride);
	const Q0 = pair(u, v);
	const Q1 = pair(u + stride, v + stride);
	if (!filterChromaCore(P1, P0, Q0, Q1, one, two, intra, strong, qpU, qpV)) return;
	storePair(u - stride, v - stride, p0);
	storePair(u, v, q0);
}

/** Eight rows of two samples. */
// @ts-ignore: decorator
@inline
function storeRows2(at: usize, stride: usize, rows: v128): void {
	const s2 = stride << 1;
	const mid = at + (stride << 2);
	v128.store16_lane(at, rows, 0);
	v128.store16_lane(at + stride, rows, 1);
	v128.store16_lane(at + s2, rows, 2);
	v128.store16_lane(at + s2 + stride, rows, 3);
	v128.store16_lane(mid, rows, 4);
	v128.store16_lane(mid + stride, rows, 5);
	v128.store16_lane(mid + s2, rows, 6);
	v128.store16_lane(mid + s2 + stride, rows, 7);
}

/** Bits 0, 4, 8, 12 to the lowest bit of each byte. */
// @ts-ignore: decorator
@inline
function columnBytes(mask: i32): i32 {
	return (mask & 1) | ((mask & 0x10) << 4) | ((mask & 0x100) << 8) | ((mask & 0x1000) << 12);
}
/** Bits 0 to 3 to the lowest bit of each byte. */
// @ts-ignore: decorator
@inline
function rowBytes(mask: i32): i32 {
	return (mask & 1) | ((mask & 2) << 7) | ((mask & 4) << 14) | ((mask & 8) << 21);
}

const ALL = 0x01010101;
const cbQp: usize = memory.data(52);
const crQp: usize = memory.data(52);

// @ts-ignore: decorator
@inline
function sampleQp(p: Picture, mb: i32): i32 {
	return load<u8>(p.kind + mb) == I_PCM ? 0 : <i32>load<i8>(p.qp + mb);
}

function filterMacroblock(
	p: Picture,
	planes: Planes,
	mb: i32,
	mbX: i32,
	mbY: i32,
	left: i32,
	top: i32
): void {
	const kind = <i32>load<u8>(p.kind + mb);
	const intra = kind >= I_4X4;
	if (!intra) {
		// Fast exit for uniform P_SKIP / P_16X16 runs with zero coded blocks and matching motion.
		if (
			kind <= P_16X16 &&
			load<u16>(coded + (mb << 1)) == 0 &&
			load<u8>(sliceTypes + <i32>load<u8>(p.slice + mb)) != 1
		) {
			const sliceMb = <i32>load<u8>(p.slice + mb);
			const mv0 = load<i32>(p.mv + (mb << 6));
			const ref0 = <i32>load<i8>(p.ref + (mb << 2));
			let skip = true;
			if (left >= 0) {
				if (
					<i32>load<u8>(p.kind + left) > P_16X16 ||
					load<u16>(coded + (left << 1)) != 0 ||
					load<i32>(p.mv + (left << 6)) != mv0 ||
					<i32>load<i8>(p.ref + (left << 2)) != ref0 ||
					<i32>load<u8>(p.slice + left) != sliceMb
				) {
					skip = false;
				}
			}
			if (skip && top >= 0) {
				if (
					<i32>load<u8>(p.kind + top) > P_16X16 ||
					load<u16>(coded + (top << 1)) != 0 ||
					load<i32>(p.mv + (top << 6)) != mv0 ||
					<i32>load<i8>(p.ref + (top << 2)) != ref0 ||
					<i32>load<u8>(p.slice + top) != sliceMb
				) {
					skip = false;
				}
			}
			if (skip) return;
		}
		interStrengths(p, mb, left, top);
		if ((left1 | left2 | top1 | top2) == 0 && !left4 && !top4) return;
	}
	const stride = <usize>planes.width;
	const half = stride >> 1;
	const y = planes.y + ((mbY * 16) * planes.width + mbX * 16);
	const chroma = (mbY * 8) * <i32>half + mbX * 8;
	const u = planes.u + chroma;
	const v = planes.v + chroma;
	const qp = sampleQp(p, mb);
	const cb = <i32>load<u8>(cbQp + qp);
	const cr = <i32>load<u8>(crQp + qp);

	// Vertical edges (left boundary, then internal columns 4, 8, 12).
	if (left >= 0) {
		const strong = intra || left4;
		const m1 = strong ? 0 : columnBytes(left1);
		const m2 = strong ? ALL : columnBytes(left2);
		if ((m1 | m2) != 0) {
			const other = sampleQp(p, left);
			const q = (qp + other + 1) >> 1;
			const qb = (cb + <i32>load<u8>(cbQp + other) + 1) >> 1;
			const qr = (cr + <i32>load<u8>(crQp + other) + 1) >> 1;
			if (strong) lumaEdgeStrongV(y, stride, q);
			else lumaEdgeV(y, stride, m1 & ~m2, m2, false, q);
			chromaEdgeV(u, v, half, m1 & ~m2, m2, false, strong, qb, qr);
		}
	}
	if (intra) {
		const step = load<u8>(p.transform8x8 + mb) != 0 ? 2 : 1;
		for (let e = step; e < 4; e += step) lumaEdgeV(y + <usize>(4 * e), stride, 0, ALL, true, qp);
		chromaEdgeV(u + 4, v + 4, half, 0, ALL, true, false, cb, cr);
	} else if (((left1 | left2) & 0xeeee) != 0) {
		for (let e = 1; e < 4; e++) {
			const m1 = columnBytes(left1 >> e);
			const m2 = columnBytes(left2 >> e);
			if ((m1 | m2) == 0) continue;
			const single = m1 & ~m2;
			lumaEdgeV(y + <usize>(4 * e), stride, single, m2, false, qp);
			if (e == 2) chromaEdgeV(u + 4, v + 4, half, single, m2, false, false, cb, cr);
		}
	}

	// Horizontal edges (top boundary, then internal rows 4, 8, 12).
	if (top >= 0) {
		const strong = intra || top4;
		const m1 = strong ? 0 : rowBytes(top1);
		const m2 = strong ? ALL : rowBytes(top2);
		if ((m1 | m2) != 0) {
			const other = sampleQp(p, top);
			const q = (qp + other + 1) >> 1;
			const qb = (cb + <i32>load<u8>(cbQp + other) + 1) >> 1;
			const qr = (cr + <i32>load<u8>(crQp + other) + 1) >> 1;
			if (strong) lumaEdgeStrongH(y, stride, q);
			else lumaEdgeH(y, stride, m1 & ~m2, m2, false, q);
			chromaEdgeH(u, v, half, m1 & ~m2, m2, false, strong, qb, qr);
		}
	}
	if (intra) {
		const step = load<u8>(p.transform8x8 + mb) != 0 ? 2 : 1;
		for (let e = step; e < 4; e += step)
			lumaEdgeH(y + <usize>(4 * e) * stride, stride, 0, ALL, true, qp);
		chromaEdgeH(u + 4 * half, v + 4 * half, half, 0, ALL, true, false, cb, cr);
	} else if (((top1 | top2) & 0xfff0) != 0) {
		for (let e = 1; e < 4; e++) {
			const m1 = rowBytes(top1 >> (e * 4));
			const m2 = rowBytes(top2 >> (e * 4));
			if ((m1 | m2) == 0) continue;
			const single = m1 & ~m2;
			lumaEdgeH(y + <usize>(4 * e) * stride, stride, single, m2, false, qp);
			if (e == 2) chromaEdgeH(u + 4 * half, v + 4 * half, half, single, m2, false, false, cb, cr);
		}
	}
}

/** The left or top neighbour of a macroblock when their shared edge is filtered, else -1. */
// @ts-ignore: decorator
@inline
function filteredNeighbour(p: Picture, s: Slice, mb: i32, neighbour: i32, exists: bool): i32 {
	if (!exists) return -1;
	if (s.disableDeblocking == 2 && load<u8>(p.slice + neighbour) != load<u8>(p.slice + mb)) return -1;
	return neighbour;
}

// @ts-ignore: decorator
@inline
function sliceOf(p: Picture, mb: i32): Slice {
	return changetype<Slice>(slices + ((<usize>load<u8>(p.slice + mb)) << 4));
}

let lastCbOffset: i32 = 999;
let lastCrOffset: i32 = 999;

function fillChromaQps(): void {
	const off0 = parameters.chromaQpOffset;
	const off1 = parameters.secondChromaQpOffset;
	if (off0 == lastCbOffset && off1 == lastCrOffset) return;
	lastCbOffset = off0;
	lastCrOffset = off1;
	for (let qp = 0; qp < 52; qp++) {
		store<u8>(cbQp + qp, chromaQp(qp, off0));
		store<u8>(crQp + qp, chromaQp(qp, off1));
	}
}

/**
 * Filter macroblocks x0..x1, y0..y1 in place; `only` has one byte per macroblock or is 0. `scratch`
 * has two bytes per macroblock of the picture.
 */
export function deblock(
	p: Picture,
	planes: Planes,
	scratch: usize,
	x0: i32,
	y0: i32,
	x1: i32,
	y1: i32,
	only: usize
): void {
	if (x0 >= x1 || y0 >= y1) return;
	coded = scratch;
	fillChromaQps();
	const width = p.mbWidth;
	if (only == 0) {
		for (let mbY = max(0, y0 - 1); mbY < y1; mbY++) {
			for (let mb = mbY * width + max(0, x0 - 1); mb < mbY * width + x1; mb++)
				store<u16>(coded + (mb << 1), codedBlocks(p, mb));
		}
	} else {
		const startX = max(0, x0 - 1);
		const startY = max(0, y0 - 1);
		const zero = i8x16.splat(0);
		for (let mbY = startY; mbY < y1; mbY++) {
			const row = mbY * width;
			const hasOwn = mbY >= y0;
			const hasBelow = mbY + 1 < y1;
			let mbX = startX;
			while (mbX < x1) {
				const mb = row + mbX;
				if (mbX + 16 < x1) {
					let any = hasOwn ? v128.load(only + mb) : zero;
					if (hasOwn) any = v128.or(any, v128.load(only + mb + 1));
					if (hasBelow) any = v128.or(any, v128.load(only + mb + width));
					if (!v128.any_true(any)) {
						mbX += 16;
						continue;
					}
					let bits = i8x16.bitmask(i8x16.ne(any, zero));
					while (bits != 0) {
						const k = ctz<i32>(bits);
						bits &= bits - 1;
						store<u16>(coded + ((mb + k) << 1), codedBlocks(p, mb + k));
					}
					mbX += 16;
					continue;
				}
				const need =
					(hasOwn && load<u8>(only + mb) != 0) ||
					(hasOwn && mbX + 1 < x1 && load<u8>(only + mb + 1) != 0) ||
					(hasBelow && load<u8>(only + mb + width) != 0);
				if (need) store<u16>(coded + (mb << 1), codedBlocks(p, mb));
				mbX++;
			}
		}
	}
	for (let mbY = y0; mbY < y1; mbY++) {
		const row = mbY * width;
		let mbX = x0;
		while (mbX < x1) {
			const mb = row + mbX;
			if (only != 0) {
				if (mbX + 16 <= x1 && !v128.any_true(v128.load(only + mb))) {
					mbX += 16;
					continue;
				}
				if (load<u8>(only + mb) == 0) {
					mbX++;
					continue;
				}
			}
			const s = sliceOf(p, mb);
			if (s.disableDeblocking != 1) {
				alphaOffset = s.alphaOffset;
				betaOffset = s.betaOffset;
				filterMacroblock(
					p,
					planes,
					mb,
					mbX,
					mbY,
					filteredNeighbour(p, s, mb, mb - 1, mbX > 0),
					filteredNeighbour(p, s, mb, mb - width, mbY > 0)
				);
			}
			mbX++;
		}
	}
}

function edgeFilters(s: Slice, qpA: i32, qpB: i32): bool {
	const luma = (qpA + qpB + 1) >> 1;
	const cb = (<i32>load<u8>(cbQp + qpA) + <i32>load<u8>(cbQp + qpB) + 1) >> 1;
	const cr = (<i32>load<u8>(crQp + qpA) + <i32>load<u8>(crQp + qpB) + 1) >> 1;
	const qp = max(luma, max(cb, cr));
	return qp + s.alphaOffset > 15 && qp + s.betaOffset > 15;
}

/**
 * See `deblockingDependencies` in deblock.ts. `blocks` starts as 0xffff for the macroblocks needed,
 * one bit per 4x4 block: those whose samples matter at the current point of the backwards walk. It
 * ends non-zero for the macroblocks to reconstruct and filter.
 */
export function dependencies(p: Picture, scratch: usize, blocks: usize): void {
	coded = scratch;
	fillChromaQps();
	const count = p.mbCount;
	const width = p.mbWidth;
	for (let mb = 0; mb < count; mb++) store<u16>(coded + (mb << 1), codedBlocks(p, mb));
	let column = width - 1;
	for (let mb = count - 1; mb >= 0; mb--) {
		const mbX = column;
		column = column == 0 ? width - 1 : column - 1;
		const s = sliceOf(p, mb);
		let own = <i32>load<u16>(blocks + (mb << 1));
		const left = filteredNeighbour(p, s, mb, mb - 1, mbX > 0);
		const top = filteredNeighbour(p, s, mb, mb - width, mb >= width);
		let leftBlocks = left < 0 ? 0 : <i32>load<u16>(blocks + (left << 1));
		let topBlocks = top < 0 ? 0 : <i32>load<u16>(blocks + (top << 1));
		if ((own | leftBlocks | topBlocks) == 0 || s.disableDeblocking == 1) continue;
		let vertical: i32;
		let horizontal: i32;
		if (<i32>load<u8>(p.kind + mb) >= I_4X4) {
			const large = load<u8>(p.transform8x8 + mb) != 0;
			vertical = large ? 0x5555 : 0xffff;
			horizontal = large ? 0x0f0f : 0xffff;
		} else {
			interStrengths(p, mb, left, top);
			vertical = left1 | left2 | (left4 ? 0x1111 : 0);
			horizontal = top1 | top2 | (top4 ? 0x000f : 0);
		}
		const qp = sampleQp(p, mb);
		if (!edgeFilters(s, qp, qp)) {
			vertical &= 0x1111;
			horizontal &= 0x000f;
		}
		if (left < 0 || !edgeFilters(s, qp, sampleQp(p, left))) vertical &= 0xeeee;
		if (top < 0 || !edgeFilters(s, qp, sampleQp(p, top))) horizontal &= 0xfff0;
		for (let e = 3; e > 0; e--) {
			const hit = ((own >> (4 * e)) | (own >> (4 * e - 4))) & (horizontal >> (4 * e)) & 15;
			own |= (hit << (4 * e)) | (hit << (4 * e - 4));
		}
		if (top >= 0) {
			const hit = (own | (topBlocks >> 12)) & horizontal & 15;
			own |= hit;
			store<u16>(blocks + (top << 1), topBlocks | (hit << 12));
		}
		for (let e = 3; e > 0; e--) {
			const hit = ((own >> e) | (own >> (e - 1))) & (vertical >> e) & 0x1111;
			own |= (hit << e) | (hit << (e - 1));
		}
		if (left >= 0) {
			const hit = (own | (leftBlocks >> 3)) & vertical & 0x1111;
			own |= hit;
			store<u16>(blocks + (left << 1), leftBlocks | (hit << 3));
		}
		store<u16>(blocks + (mb << 1), own);
	}
}

/**
 * Deblock only the luma plane of the whole picture in place (exact H.264 8.7 luma).
 * When `clearMask != 0`, clears `clearMask[mb]` (and left/top neighbours across filtered edges)
 * for every macroblock whose samples may be modified by deblocking.
 */
export function deblockLuma(p: Picture, planes: Planes, scratch: usize, clearMask: usize): void {
	coded = scratch;
	const width = p.mbWidth;
	const height = p.mbHeight;
	const count = p.mbCount;
	for (let mb = 0; mb < count; mb++) store<u16>(coded + (mb << 1), codedBlocks(p, mb));

	const stride = <usize>planes.width;
	for (let mbY = 0; mbY < height; mbY++) {
		const row = mbY * width;
		for (let mbX = 0; mbX < width; mbX++) {
			const mb = row + mbX;
			const s = sliceOf(p, mb);
			if (s.disableDeblocking == 1) continue;
			alphaOffset = s.alphaOffset;
			betaOffset = s.betaOffset;
			const left = filteredNeighbour(p, s, mb, mb - 1, mbX > 0);
			const top = filteredNeighbour(p, s, mb, mb - width, mbY > 0);
			const kind = <i32>load<u8>(p.kind + mb);
			const intra = kind >= I_4X4;
			if (!intra) {
				if (
					kind <= P_16X16 &&
					load<u16>(coded + (mb << 1)) == 0 &&
					load<u8>(sliceTypes + <i32>load<u8>(p.slice + mb)) != 1
				) {
					const sliceMb = <i32>load<u8>(p.slice + mb);
					const mv0 = load<i32>(p.mv + (mb << 6));
					const ref0 = <i32>load<i8>(p.ref + (mb << 2));
					let skip = true;
					if (left >= 0) {
						if (
							<i32>load<u8>(p.kind + left) > P_16X16 ||
							load<u16>(coded + (left << 1)) != 0 ||
							load<i32>(p.mv + (left << 6)) != mv0 ||
							<i32>load<i8>(p.ref + (left << 2)) != ref0 ||
							<i32>load<u8>(p.slice + left) != sliceMb
						) {
							skip = false;
						}
					}
					if (skip && top >= 0) {
						if (
							<i32>load<u8>(p.kind + top) > P_16X16 ||
							load<u16>(coded + (top << 1)) != 0 ||
							load<i32>(p.mv + (top << 6)) != mv0 ||
							<i32>load<i8>(p.ref + (top << 2)) != ref0 ||
							<i32>load<u8>(p.slice + top) != sliceMb
						) {
							skip = false;
						}
					}
					if (skip) continue;
				}
				interStrengths(p, mb, left, top);
				if ((left1 | left2 | top1 | top2) == 0 && !left4 && !top4) continue;
			}
			const y = planes.y + <usize>((mbY * 16) * planes.width + mbX * 16);
			const qp = sampleQp(p, mb);

			if (left >= 0) {
				const strong = intra || left4;
				const m1 = strong ? 0 : columnBytes(left1);
				const m2 = strong ? ALL : columnBytes(left2);
				if ((m1 | m2) != 0) {
					const q = (qp + sampleQp(p, left) + 1) >> 1;
					if (strong) lumaEdgeStrongV(y, stride, q);
					else lumaEdgeV(y, stride, m1 & ~m2, m2, false, q);
					if (clearMask != 0) {
						store<u8>(clearMask + mb, 0);
						store<u8>(clearMask + left, 0);
					}
				}
			}
			if (intra) {
				const step = load<u8>(p.transform8x8 + mb) != 0 ? 2 : 1;
				for (let e = step; e < 4; e += step) lumaEdgeV(y + <usize>(4 * e), stride, 0, ALL, true, qp);
				if (clearMask != 0) store<u8>(clearMask + mb, 0);
			} else if (((left1 | left2) & 0xeeee) != 0) {
				for (let e = 1; e < 4; e++) {
					const m1 = columnBytes(left1 >> e);
					const m2 = columnBytes(left2 >> e);
					if ((m1 | m2) == 0) continue;
					lumaEdgeV(y + <usize>(4 * e), stride, m1 & ~m2, m2, false, qp);
				}
				if (clearMask != 0) store<u8>(clearMask + mb, 0);
			}

			if (top >= 0) {
				const strong = intra || top4;
				const m1 = strong ? 0 : rowBytes(top1);
				const m2 = strong ? ALL : rowBytes(top2);
				if ((m1 | m2) != 0) {
					const q = (qp + sampleQp(p, top) + 1) >> 1;
					if (strong) lumaEdgeStrongH(y, stride, q);
					else lumaEdgeH(y, stride, m1 & ~m2, m2, false, q);
					if (clearMask != 0) {
						store<u8>(clearMask + mb, 0);
						store<u8>(clearMask + top, 0);
					}
				}
			}
			if (intra) {
				const step = load<u8>(p.transform8x8 + mb) != 0 ? 2 : 1;
				for (let e = step; e < 4; e += step)
					lumaEdgeH(y + <usize>(4 * e) * stride, stride, 0, ALL, true, qp);
				if (clearMask != 0) store<u8>(clearMask + mb, 0);
			} else if (((top1 | top2) & 0xfff0) != 0) {
				for (let e = 1; e < 4; e++) {
					const m1 = rowBytes(top1 >> (e * 4));
					const m2 = rowBytes(top2 >> (e * 4));
					if ((m1 | m2) == 0) continue;
					lumaEdgeH(y + <usize>(4 * e) * stride, stride, m1 & ~m2, m2, false, qp);
				}
				if (clearMask != 0) store<u8>(clearMask + mb, 0);
			}
		}
	}
}
