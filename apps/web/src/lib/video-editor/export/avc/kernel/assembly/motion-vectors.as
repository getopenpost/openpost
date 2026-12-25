/**
 * Motion vector prediction of P macroblocks (8.4.1.1 and 8.4.1.3). Vectors are packed in one integer,
 * y in the upper and x in the lower 16 bits, which is also how they lie in memory.
 */
import { PRED_BI, PRED_L0, PRED_L1, Picture } from './layout';

/** Bits of the neighbour flags: which neighbouring macroblocks are in the same slice. */
export const LEFT = 1;
export const TOP = 2;
export const TOP_RIGHT = 4;
export const TOP_LEFT = 8;

/** Decoding order of each 4x4 block, by raster index. */
const ORDER: usize = memory.data<u8>([0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15]);

/** Neighbour flags of a macroblock at `column` inside a slice that starts at `first`. */
// @ts-ignore: decorator
@inline
export function sliceFlags(mb: i32, column: i32, first: i32, mbWidth: i32): i32 {
	const above = mb - mbWidth;
	return (
		(column > 0 && mb > first ? LEFT : 0) |
		(above >= first ? TOP : 0) |
		(column < mbWidth - 1 && above + 1 >= first ? TOP_RIGHT : 0) |
		(column > 0 && above - 1 >= first ? TOP_LEFT : 0)
	);
}

// @ts-ignore: decorator
@inline
function median(a: i32, b: i32, c: i32): i32 {
	return max(min(a, b), min(max(a, b), c));
}

// @ts-ignore: decorator
@inline
function refAt(at: usize): i32 {
	return load<i8>(at);
}

/**
 * Median prediction (8.4.1.3) for list `list` (0 = L0, 1 = L1), partition starting at `ras`,
 * `size` 4x4 blocks wide. `direction` is LEFT, TOP or TOP_RIGHT for 16x8/8x16 rules, or 0.
 */
export function predictVectorList(
	p: Picture,
	mb: i32,
	flags: i32,
	ras: i32,
	size: i32,
	reference: i32,
	direction: i32,
	list: i32
): i32 {
	const width = p.mbWidth;
	const x = ras & 3;
	const y = ras >> 2;
	const mvArr = list == 0 ? p.mv : p.mv1;
	const refArr = list == 0 ? p.ref : p.ref1;
	const own = mvArr + ((mb * 16 + ras) << 2);
	const above = own - (width << 6) + 48;
	const refs = refArr + (mb << 2);
	const refsAbove = refs - (width << 2) + 2;
	const row = y & 2;

	// Each neighbour's vector (0 when missing) and reference (-1 when intra/unused, -2 when missing).
	let a = 0;
	let refA = -2;
	if (x > 0) {
		a = load<i32>(own - 4);
		refA = refAt(refs + row + ((x - 1) >> 1));
	} else if (flags & LEFT) {
		a = load<i32>(own - 52);
		refA = refAt(refs - 3 + row);
	}
	let b = 0;
	let refB = -2;
	if (y > 0) {
		b = load<i32>(own - 16);
		refB = refAt(refs + ((y - 1) & 2) + (x >> 1));
	} else if (flags & TOP) {
		b = load<i32>(above);
		refB = refAt(refsAbove + (x >> 1));
	}
	let c = 0;
	let refC = -2;
	const right = x + size;
	if (y > 0) {
		if (right < 4 && load<u8>(ORDER + ras - 4 + size) < load<u8>(ORDER + ras)) {
			c = load<i32>(own - 16 + (size << 2));
			refC = refAt(refs + ((y - 1) & 2) + (right >> 1));
		}
	} else if (right < 4) {
		if (flags & TOP) {
			c = load<i32>(above + (size << 2));
			refC = refAt(refsAbove + (right >> 1));
		}
	} else if (flags & TOP_RIGHT) {
		c = load<i32>(mvArr + (((mb - width + 1) * 16 + 12) << 2));
		refC = refAt(refsAbove + 4);
	}
	if (refC == -2) {
		// The top left neighbour stands in for a missing top right one.
		if (y > 0) {
			if (x > 0) {
				c = load<i32>(own - 20);
				refC = refAt(refs + ((y - 1) & 2) + ((x - 1) >> 1));
			} else if (flags & LEFT) {
				c = load<i32>(own - 68);
				refC = refAt(refs - 3 + ((y - 1) & 2));
			}
		} else if (x > 0) {
			if (flags & TOP) {
				c = load<i32>(above - 4);
				refC = refAt(refsAbove + ((x - 1) >> 1));
			}
		} else if (flags & TOP_LEFT) {
			c = load<i32>(mvArr + (((mb - width) * 16 - 1) << 2));
			refC = refAt(refsAbove - 3);
		}
	}

	if (direction != 0) {
		const chosenRef = direction == LEFT ? refA : direction == TOP ? refB : refC;
		if (chosenRef == reference) return direction == LEFT ? a : direction == TOP ? b : c;
	}
	if (refB == -2 && refC == -2 && refA != -2) return a;
	const same = (refA == reference ? 1 : 0) | (refB == reference ? 2 : 0) | (refC == reference ? 4 : 0);
	if (same == 1) return a;
	if (same == 2) return b;
	if (same == 4) return c;
	return (median(a >> 16, b >> 16, c >> 16) << 16) | (median(<i16>a, <i16>b, <i16>c) & 0xffff);
}

/** L0 median prediction wrapper for P slices. */
// @ts-ignore: decorator
@inline
export function predictVector(
	p: Picture,
	mb: i32,
	flags: i32,
	ras: i32,
	size: i32,
	reference: i32,
	direction: i32
): i32 {
	return predictVectorList(p, mb, flags, ras, size, reference, direction, 0);
}

/** Fast median prediction for 16x16 partitions (ras == 0, size == 4, direction == 0) in `list`. */
// @ts-ignore: decorator
@inline
export function predictVector16x16List(
	p: Picture,
	mb: i32,
	flags: i32,
	reference: i32,
	list: i32
): i32 {
	const width = p.mbWidth;
	const own = (list == 0 ? p.mv : p.mv1) + (mb << 6);
	const refs = (list == 0 ? p.ref : p.ref1) + (mb << 2);
	const refsAbove = refs - (width << 2) + 2;

	let a = 0;
	let refA = -2;
	if (flags & LEFT) {
		a = load<i32>(own - 52);
		refA = refAt(refs - 3);
	}
	let b = 0;
	let refB = -2;
	if (flags & TOP) {
		b = load<i32>(own - (width << 6) + 48);
		refB = refAt(refsAbove);
	}
	let c = 0;
	let refC = -2;
	if (flags & TOP_RIGHT) {
		c = load<i32>(own - ((width - 1) << 6) + 48);
		refC = refAt(refsAbove + 4);
	} else if (flags & TOP_LEFT) {
		c = load<i32>(own - (width << 6) - 4);
		refC = refAt(refsAbove - 3);
	}

	if (refB == -2 && refC == -2 && refA != -2) return a;
	const same = (refA == reference ? 1 : 0) | (refB == reference ? 2 : 0) | (refC == reference ? 4 : 0);
	if (same == 1) return a;
	if (same == 2) return b;
	if (same == 4) return c;
	return (median(a >> 16, b >> 16, c >> 16) << 16) | (median(<i16>a, <i16>b, <i16>c) & 0xffff);
}

/** L0 16x16 median prediction wrapper. */
// @ts-ignore: decorator
@inline
export function predictVector16x16(p: Picture, mb: i32, flags: i32, reference: i32): i32 {
	return predictVector16x16List(p, mb, flags, reference, 0);
}

// @ts-ignore: decorator
@inline
function minPositive(a: i32, b: i32, c: i32): i32 {
	let m = a >= 0 ? a : 127;
	if (b >= 0 && b < m) m = b;
	if (c >= 0 && c < m) m = c;
	return m == 127 ? -1 : m;
}

// @ts-ignore: decorator
@inline
function store8x8Vector(mvBase: usize, b8: i32, vec: i32): void {
	const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
	const at = mvBase + (ras << 2);
	store<i32>(at, vec);
	store<i32>(at, vec, 4);
	store<i32>(at, vec, 16);
	store<i32>(at, vec, 20);
}

/**
 * Spatial direct mode motion derivation (8.4.1.2.2 with `direct_8x8_inference_flag = 1`).
 * Populates `ref`, `ref1`, `mv`, `mv1`, and `predFlag` for every 8x8 block in `b8Mask` (0x0f for
 * `B_Skip`/`B_Direct_16x16`, or `1 << b8` for `B_Direct_8x8`).
 */
export function spatialDirect(
	p: Picture,
	mb: i32,
	flags: i32,
	colZeroPtr: usize,
	b8Mask: i32
): void {
	const width = p.mbWidth;
	const r0 = p.ref + (mb << 2);
	const r1 = p.ref1 + (mb << 2);
	const r0Above = r0 - (width << 2) + 2;
	const r1Above = r1 - (width << 2) + 2;

	const a0 = flags & LEFT ? refAt(r0 - 3) : -1;
	const b0 = flags & TOP ? refAt(r0Above) : -1;
	const c0 = flags & TOP_RIGHT ? refAt(r0Above + 4) : flags & TOP_LEFT ? refAt(r0Above - 3) : -1;

	const a1 = flags & LEFT ? refAt(r1 - 3) : -1;
	const b1 = flags & TOP ? refAt(r1Above) : -1;
	const c1 = flags & TOP_RIGHT ? refAt(r1Above + 4) : flags & TOP_LEFT ? refAt(r1Above - 3) : -1;

	let refL0 = minPositive(a0, b0, c0);
	let refL1 = minPositive(a1, b1, c1);
	let mvL0 = 0;
	let mvL1 = 0;
	let pf = 0;
	let checkColZero = false;

	if (refL0 < 0 && refL1 < 0) {
		// directZeroPredictionFlag = 1
		refL0 = 0;
		refL1 = 0;
		pf = PRED_BI;
	} else {
		if (refL0 >= 0) {
			pf |= PRED_L0;
			mvL0 = predictVector16x16List(p, mb, flags, refL0, 0);
		}
		if (refL1 >= 0) {
			pf |= PRED_L1;
			mvL1 = predictVector16x16List(p, mb, flags, refL1, 1);
		}
		checkColZero = colZeroPtr != 0 && (refL0 == 0 || refL1 == 0);
	}

	const czMask = checkColZero ? <i32>load<u8>(colZeroPtr + mb) : 0;
	const pfBase = p.predFlag + (mb << 2);
	const mv0Base = p.mv + (mb << 6);
	const mv1Base = p.mv1 + (mb << 6);
	for (let b8 = 0; b8 < 4; b8++) {
		if ((b8Mask & (1 << b8)) == 0) continue;
		const cz = ((czMask >> b8) & 1) != 0;
		const v0 = cz && refL0 == 0 ? 0 : mvL0;
		const v1 = cz && refL1 == 0 ? 0 : mvL1;
		store<i8>(r0 + b8, refL0);
		store<i8>(r1 + b8, refL1);
		store<u8>(pfBase + b8, pf);
		store8x8Vector(mv0Base, b8, v0);
		store8x8Vector(mv1Base, b8, v1);
	}
}

/** The vector a P_SKIP macroblock has at this place (8.4.1.1). */
export function skipVector(p: Picture, mb: i32, flags: i32): i32 {
	if ((flags & (LEFT | TOP)) != (LEFT | TOP)) return 0;
	const above = mb - p.mbWidth;
	if (load<i32>(p.mv + ((mb * 16 - 13) << 2)) == 0 && refAt(p.ref + mb * 4 - 3) == 0) return 0;
	if (load<i32>(p.mv + ((above * 16 + 12) << 2)) == 0 && refAt(p.ref + above * 4 + 2) == 0) return 0;
	return predictVector16x16(p, mb, flags, 0);
}
