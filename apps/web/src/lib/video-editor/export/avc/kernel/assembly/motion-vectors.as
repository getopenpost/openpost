/**
 * Motion vector prediction of P macroblocks (8.4.1.1 and 8.4.1.3). Vectors are packed in one integer,
 * y in the upper and x in the lower 16 bits, which is also how they lie in memory.
 */
import { Picture } from './layout';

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
 * Median prediction (8.4.1.3) for the partition whose first 4x4 block is `ras` and which is `size`
 * blocks wide. `direction` is LEFT, TOP or TOP_RIGHT to take that neighbour's vector when it has
 * the same reference (the 16x8 and 8x16 rules), or 0.
 */
export function predictVector(
	p: Picture,
	mb: i32,
	flags: i32,
	ras: i32,
	size: i32,
	reference: i32,
	direction: i32
): i32 {
	const width = p.mbWidth;
	const x = ras & 3;
	const y = ras >> 2;
	const own = p.mv + ((mb * 16 + ras) << 2);
	const above = own - (width << 6) + 48;
	const refs = p.ref + (mb << 2);
	const refsAbove = refs - (width << 2) + 2;
	const row = y & 2;

	// Each neighbour's vector (0 when missing) and reference (-1 when intra, -2 when missing).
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
		c = load<i32>(p.mv + (((mb - width + 1) * 16 + 12) << 2));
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
			c = load<i32>(p.mv + (((mb - width) * 16 - 1) << 2));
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

/** Fast median prediction for 16x16 partitions (ras == 0, size == 4, direction == 0). */
// @ts-ignore: decorator
@inline
export function predictVector16x16(p: Picture, mb: i32, flags: i32, reference: i32): i32 {
	const width = p.mbWidth;
	const own = p.mv + (mb << 6);
	const refs = p.ref + (mb << 2);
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

/** The vector a P_SKIP macroblock has at this place (8.4.1.1). */
export function skipVector(p: Picture, mb: i32, flags: i32): i32 {
	if ((flags & (LEFT | TOP)) != (LEFT | TOP)) return 0;
	const above = mb - p.mbWidth;
	if (load<i32>(p.mv + ((mb * 16 - 13) << 2)) == 0 && refAt(p.ref + mb * 4 - 3) == 0) return 0;
	if (load<i32>(p.mv + ((above * 16 + 12) << 2)) == 0 && refAt(p.ref + above * 4 + 2) == 0) return 0;
	return predictVector16x16(p, mb, flags, 0);
}
