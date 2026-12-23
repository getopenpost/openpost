/**
 * Intra prediction (8.3). Every function reads the neighbouring samples from `src` and writes the
 * prediction to `dst`, which may be the same plane. `avail` says which neighbours may be used.
 */

export const AVAILABLE_LEFT = 1;
export const AVAILABLE_TOP = 2;
export const AVAILABLE_TOP_RIGHT = 4;
export const AVAILABLE_TOP_LEFT = 8;

const MODE_DC = 2;

/** Neighbours in one line: EDGE is the top left corner, + 1 + x the top row, - 1 - y the left column. */
const EDGE = 8;
const EDGE_ENTRIES = EDGE + 17;
const edge: usize = memory.data(32);
const raw: usize = memory.data(32);

/**
 * Directional modes as tables. Each predicted sample is (a + b + c + d + 2) >> 2 of four entries of
 * `edge`: (a, b, b, c) is the 3 tap filter, (a, a, b, b) the 2 tap one and (a, a, a, a) a copy.
 */
const DIRECTIONS_4X4: usize = memory.data(9 * 16 * 4);
const DIRECTIONS_8X8: usize = memory.data(9 * 64 * 4);

let cursor: usize = 0;
function put(a: i32, b: i32, c: i32, d: i32): void {
	store<u8>(cursor, EDGE + a);
	store<u8>(cursor, EDGE + b, 1);
	store<u8>(cursor, EDGE + c, 2);
	store<u8>(cursor, EDGE + d, 3);
	cursor += 4;
}
function three(a: i32, b: i32, c: i32): void {
	put(a, b, b, c);
}
function two(a: i32, b: i32): void {
	put(a, a, b, b);
}

function buildDirections(size: i32): void {
	const last = size - 1;
	for (let mode = 0; mode < 9; mode++) {
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				if (mode == 0) two(x + 1, x + 1);
				else if (mode == 1 || mode == MODE_DC) two(-y - 1, -y - 1);
				else if (mode == 3) {
					// Diagonal down left
					const k = x + y + 1;
					three(k, k + 1, min(k + 2, 2 * size));
				} else if (mode == 4) {
					// Diagonal down right
					three(x - y - 1, x - y, x - y + 1);
				} else if (mode == 5 || mode == 6) {
					// Vertical right, and horizontal down as its mirror image
					const s = mode == 5 ? 1 : -1;
					const u = mode == 5 ? x : y;
					const v = mode == 5 ? y : x;
					const z = 2 * u - v;
					const k = u - (v >> 1);
					if (z < 0) three(s * z, s * (z + 1), s * (z + 2));
					else if (z & 1) three(s * (k - 1), s * k, s * (k + 1));
					else two(s * k, s * (k + 1));
				} else if (mode == 7) {
					// Vertical left
					const k = x + (y >> 1) + 1;
					if (y & 1) three(k, k + 1, k + 2);
					else two(k, k + 1);
				} else {
					// Horizontal up
					const k = min(y + (x >> 1), last);
					const next = min(k + 1, last);
					if (x & 1) three(-k - 1, -next - 1, -min(k + 2, last) - 1);
					else two(-k - 1, -next - 1);
				}
			}
		}
	}
}

export function buildIntraTables(): void {
	cursor = DIRECTIONS_4X4;
	buildDirections(4);
	cursor = DIRECTIONS_8X8;
	buildDirections(8);
}

/** Load the neighbours of a size x size block into `into`, repeating the last top sample. */
function loadEdge(into: usize, src: usize, stride: usize, size: i32, avail: i32): void {
	const top = src - stride;
	if (avail & AVAILABLE_LEFT) {
		let p = src - 1;
		for (let y = 1; y <= size; y++, p += stride) store<u8>(into + EDGE - y, load<u8>(p));
	}
	if (avail & AVAILABLE_TOP) {
		memory.copy(into + EDGE + 1, top, size);
		if (avail & AVAILABLE_TOP_RIGHT) memory.copy(into + EDGE + 1 + size, top + size, size);
		else memory.fill(into + EDGE + 1 + size, load<u8>(top + size - 1), size);
	}
	if (avail & AVAILABLE_TOP_LEFT) store<u8>(into + EDGE, load<u8>(top - 1));
}

/** Average of the available sides of `edge`, 128 without any. */
function edgeDc(size: i32, avail: i32): i32 {
	let sum = 0;
	let sides = 0;
	if (avail & AVAILABLE_LEFT) {
		for (let i = 1; i <= size; i++) sum += load<u8>(edge + EDGE - i);
		sides++;
	}
	if (avail & AVAILABLE_TOP) {
		for (let i = 1; i <= size; i++) sum += load<u8>(edge + EDGE + i);
		sides++;
	}
	if (sides == 0) return 128;
	const n = size * sides;
	return (sum + (n >> 1)) / n;
}

function fillBlock(value: i32, dst: usize, stride: usize, size: i32): void {
	const bytes = i8x16.splat(<i8>value);
	for (let y = 0; y < size; y++, dst += stride) {
		if (size == 16) v128.store(dst, bytes);
		else if (size == 8) v128.store64_lane(dst, bytes, 0);
		else v128.store32_lane(dst, bytes, 0);
	}
}

/** Four predicted samples from the 16 table entries at `table`. */
// @ts-ignore: decorator
@inline
function fourSamples(table: usize, low: v128, high: v128): v128 {
	const entries = v128.load(table);
	// swizzle gives 0 outside its 16 bytes, so both halves of the edge can be looked up and joined.
	const samples = v128.or(
		i8x16.swizzle(low, entries),
		i8x16.swizzle(high, i8x16.sub(entries, i8x16.splat(16)))
	);
	const sums = i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(samples));
	return i32x4.shr_u(i32x4.add(sums, i32x4.splat(2)), 2);
}

function predictFromEdge(table: usize, mode: i32, size: i32, dst: usize, stride: usize): void {
	const low = v128.load(edge);
	const high = v128.load(edge, 16);
	let t = table + mode * size * size * 4;
	for (let y = 0; y < size; y++, dst += stride) {
		let words = fourSamples(t, low, high);
		t += 16;
		if (size == 4) {
			words = i16x8.narrow_i32x4_u(words, words);
			v128.store32_lane(dst, i8x16.narrow_i16x8_u(words, words), 0);
			continue;
		}
		words = i16x8.narrow_i32x4_u(words, fourSamples(t, low, high));
		t += 16;
		v128.store64_lane(dst, i8x16.narrow_i16x8_u(words, words), 0);
	}
}

/** Intra4x4PredMode 0..8. */
export function predictIntra4x4(
	src: usize,
	srcStride: usize,
	dst: usize,
	dstStride: usize,
	mode: i32,
	avail: i32
): void {
	if (mode == 0) {
		const v = load<u32>(src - srcStride);
		store<u32>(dst, v);
		store<u32>(dst + dstStride, v);
		dst += dstStride << 1;
		store<u32>(dst, v);
		store<u32>(dst + dstStride, v);
		return;
	}
	if (mode == 1) {
		let s = src - 1;
		store<u32>(dst, <u32>load<u8>(s) * 0x01010101);
		s += srcStride;
		dst += dstStride;
		store<u32>(dst, <u32>load<u8>(s) * 0x01010101);
		s += srcStride;
		dst += dstStride;
		store<u32>(dst, <u32>load<u8>(s) * 0x01010101);
		s += srcStride;
		dst += dstStride;
		store<u32>(dst, <u32>load<u8>(s) * 0x01010101);
		return;
	}
	if (mode == MODE_DC) {
		const left = avail & AVAILABLE_LEFT;
		const top = avail & AVAILABLE_TOP;
		let sum = 0;
		if (left) {
			const s = src - 1;
			sum +=
				<i32>load<u8>(s) +
				load<u8>(s + srcStride) +
				load<u8>(s + (srcStride << 1)) +
				load<u8>(s + (srcStride << 1) + srcStride);
		}
		if (top) {
			const t = src - srcStride;
			sum += <i32>load<u8>(t) + load<u8>(t, 1) + load<u8>(t, 2) + load<u8>(t, 3);
		}
		const dc = left && top ? (sum + 4) >> 3 : left || top ? (sum + 2) >> 2 : 128;
		const v = <u32>dc * 0x01010101;
		store<u32>(dst, v);
		store<u32>(dst + dstStride, v);
		dst += dstStride << 1;
		store<u32>(dst, v);
		store<u32>(dst + dstStride, v);
		return;
	}
	loadEdge(edge, src, srcStride, 4, avail);
	predictFromEdge(DIRECTIONS_4X4, mode, 4, dst, dstStride);
}

// @ts-ignore: decorator
@inline
function smooth(a: i32, b: i32, c: i32): i32 {
	return (a + 2 * b + c + 2) >> 2;
}
// @ts-ignore: decorator
@inline
function rawAt(i: i32): i32 {
	return load<u8>(raw + i);
}

/** Intra8x8PredMode 0..8, with the reference sample filter of 8.3.2.2.1. */
export function predictIntra8x8(src: usize, srcStride: usize, dst: usize, dstStride: usize, mode: i32, avail: i32): void {
	loadEdge(raw, src, srcStride, 8, avail);
	const left = (avail & AVAILABLE_LEFT) != 0;
	const top = (avail & AVAILABLE_TOP) != 0;
	const corner = (avail & AVAILABLE_TOP_LEFT) != 0;
	const c = rawAt(EDGE);
	if (top) {
		const t0 = rawAt(EDGE + 1);
		store<u8>(edge + EDGE + 1, smooth(corner ? c : t0, t0, rawAt(EDGE + 2)));
		for (let i = EDGE + 2; i < EDGE + 16; i++)
			store<u8>(edge + i, smooth(rawAt(i - 1), rawAt(i), rawAt(i + 1)));
		store<u8>(edge + EDGE + 16, smooth(rawAt(EDGE + 15), rawAt(EDGE + 16), rawAt(EDGE + 16)));
	}
	if (left) {
		const l0 = rawAt(EDGE - 1);
		store<u8>(edge + EDGE - 1, smooth(corner ? c : l0, l0, rawAt(EDGE - 2)));
		for (let i = EDGE - 2; i > EDGE - 8; i--)
			store<u8>(edge + i, smooth(rawAt(i + 1), rawAt(i), rawAt(i - 1)));
		store<u8>(edge + EDGE - 8, smooth(rawAt(EDGE - 7), rawAt(EDGE - 8), rawAt(EDGE - 8)));
	}
	if (corner) store<u8>(edge + EDGE, smooth(left ? rawAt(EDGE - 1) : c, c, top ? rawAt(EDGE + 1) : c));
	if (mode == MODE_DC) fillBlock(edgeDc(8, avail), dst, dstStride, 8);
	else predictFromEdge(DIRECTIONS_8X8, mode, 8, dst, dstStride);
}

/** Plane prediction of a 16x16 luma or 8x8 chroma block. */
function predictPlane(src: usize, srcStride: usize, dst: usize, dstStride: usize, size: i32): void {
	const half = size >> 1;
	const top = src - srcStride;
	const left = src - 1;
	let h = 0;
	let v = 0;
	for (let i = 1; i <= half; i++) {
		h += i * (<i32>load<u8>(top + half - 1 + i) - <i32>load<u8>(top + half - 1 - i));
		v +=
			i *
			(<i32>load<u8>(left + (half - 1 + i) * srcStride) -
				<i32>load<u8>(left + (half - 1 - i) * srcStride));
	}
	const b = size == 16 ? (5 * h + 32) >> 6 : (34 * h + 32) >> 6;
	const c = size == 16 ? (5 * v + 32) >> 6 : (34 * v + 32) >> 6;
	const a = 16 * (<i32>load<u8>(left + (size - 1) * srcStride) + <i32>load<u8>(top + size - 1));
	let start = a - (half - 1) * (b + c) + 16;
	for (let y = 0; y < size; y++, start += c, dst += dstStride) {
		let value = start;
		for (let x = 0; x < size; x++, value += b) store<u8>(dst + x, min(max(value >> 5, 0), 255));
	}
}

function predictVertical(src: usize, srcStride: usize, dst: usize, dstStride: usize, size: i32): void {
	const top = src - srcStride;
	if (size == 16) {
		const row = v128.load(top);
		for (let y = 0; y < 16; y++, dst += dstStride) v128.store(dst, row);
	} else {
		const row = load<u64>(top);
		for (let y = 0; y < 8; y++, dst += dstStride) store<u64>(dst, row);
	}
}

function predictHorizontal(src: usize, srcStride: usize, dst: usize, dstStride: usize, size: i32): void {
	let s = src - 1;
	if (size == 16) {
		for (let y = 0; y < 16; y++, s += srcStride, dst += dstStride) {
			v128.store(dst, i8x16.splat(<i8>load<u8>(s)));
		}
	} else {
		for (let y = 0; y < 8; y++, s += srcStride, dst += dstStride) {
			store<u64>(dst, <u64>load<u8>(s) * 0x0101010101010101);
		}
	}
}

/** Intra16x16PredMode: 0 vertical, 1 horizontal, 2 DC, 3 plane. */
export function predictIntra16x16(src: usize, srcStride: usize, dst: usize, dstStride: usize, mode: i32, avail: i32): void {
	if (mode == 0) predictVertical(src, srcStride, dst, dstStride, 16);
	else if (mode == 1) predictHorizontal(src, srcStride, dst, dstStride, 16);
	else if (mode == 3) predictPlane(src, srcStride, dst, dstStride, 16);
	else {
		const left = avail & AVAILABLE_LEFT;
		const top = avail & AVAILABLE_TOP;
		let sum = 0;
		if (left) {
			let s = src - 1;
			for (let y = 0; y < 16; y++, s += srcStride) sum += load<u8>(s);
		}
		if (top) {
			const p = i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(v128.load(src - srcStride)));
			const s2 = i32x4.add(p, i64x2.shuffle(p, p, 1, 0));
			sum += i32x4.extract_lane(s2, 0) + i32x4.extract_lane(s2, 1);
		}
		const value = left && top ? (sum + 16) >> 5 : left || top ? (sum + 8) >> 4 : 128;
		const bytes = i8x16.splat(<i8>value);
		for (let y = 0; y < 16; y++, dst += dstStride) v128.store(dst, bytes);
	}
}

function sumTop4(at: usize, stride: usize): i32 {
	const p = at - stride;
	return <i32>load<u8>(p) + load<u8>(p, 1) + load<u8>(p, 2) + load<u8>(p, 3);
}

function sumLeft4(at: usize, stride: usize): i32 {
	const p = at - 1;
	return (
		<i32>load<u8>(p) + load<u8>(p + stride) + load<u8>(p + 2 * stride) + load<u8>(p + 3 * stride)
	);
}

/** intra_chroma_pred_mode of one plane: 0 DC, 1 horizontal, 2 vertical, 3 plane. */
export function predictIntraChroma(src: usize, srcStride: usize, dst: usize, dstStride: usize, mode: i32, avail: i32): void {
	if (mode == 1) predictHorizontal(src, srcStride, dst, dstStride, 8);
	else if (mode == 2) predictVertical(src, srcStride, dst, dstStride, 8);
	else if (mode == 3) predictPlane(src, srcStride, dst, dstStride, 8);
	else {
		const left = (avail & AVAILABLE_LEFT) != 0;
		const top = (avail & AVAILABLE_TOP) != 0;
		const t0 = top ? sumTop4(src, srcStride) : 0;
		const t1 = top ? sumTop4(src + 4, srcStride) : 0;
		const l0 = left ? sumLeft4(src, srcStride) : 0;
		const l1 = left ? sumLeft4(src + 4 * srcStride, srcStride) : 0;
		let dc0 = 128;
		let dc1 = 128;
		let dc2 = 128;
		let dc3 = 128;
		if (left && top) {
			dc0 = (t0 + l0 + 4) >> 3;
			dc1 = (t1 + 2) >> 2;
			dc2 = (l1 + 2) >> 2;
			dc3 = (t1 + l1 + 4) >> 3;
		} else if (top) {
			dc0 = dc2 = (t0 + 2) >> 2;
			dc1 = dc3 = (t1 + 2) >> 2;
		} else if (left) {
			dc0 = dc1 = (l0 + 2) >> 2;
			dc2 = dc3 = (l1 + 2) >> 2;
		}
		const topRow = <u64>(<u32>dc0 * 0x01010101) | ((<u64>(<u32>dc1 * 0x01010101)) << 32);
		const botRow = <u64>(<u32>dc2 * 0x01010101) | ((<u64>(<u32>dc3 * 0x01010101)) << 32);
		store<u64>(dst, topRow);
		store<u64>(dst + dstStride, topRow);
		dst += dstStride << 1;
		store<u64>(dst, topRow);
		store<u64>(dst + dstStride, topRow);
		dst += dstStride << 1;
		store<u64>(dst, botRow);
		store<u64>(dst + dstStride, botRow);
		dst += dstStride << 1;
		store<u64>(dst, botRow);
		store<u64>(dst + dstStride, botRow);
	}
}
