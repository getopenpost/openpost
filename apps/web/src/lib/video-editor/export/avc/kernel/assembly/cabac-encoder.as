/**
 * CABAC arithmetic encoding (9.3.4), one slice at a time.
 *
 * Callers only queue bins with their contexts, which is cheap and independent work. `drainQueue`
 * codes many of them in one small loop that keeps the engine in registers and does not branch on
 * the bins.
 *
 * `low` is codILow followed by `pending` bits (0..31 between bins) that do not fill four bytes yet,
 * and has one more bit on top for a carry, which is added to the bytes before when it is known.
 */
import { setNeighbourBlocks, BELOW_BIT, RIGHT_BIT, leftBlocks, topBlocks } from './cabac-decoder';
import {
	CAT_CHROMA_DC,
	CAT_LUMA_8X8,
	CONTEXT_COUNT,
	CTX_CODED_BLOCK,
	CTX_LAST,
	CTX_LEVEL,
	CTX_MB_SKIP,
	CTX_SIGNIFICANT,
	CTX_TERMINATE,
	ENCODE_TABLE,
	STATE_NONE,
	STATE_TERMINATE,
	initContexts
} from './cabac-tables';

/** The context of entries that hold only bypass bins. */
const CTX_NONE = CONTEXT_COUNT;
const contexts: usize = memory.data(CONTEXT_COUNT + 4, 64);

/**
 * One regular bin each: its context in bits 0..8 and value in bit 9. Up to one bypass bin may
 * follow it, or up to eight with CTX_NONE: their count is in bits 10..13, their values from 14.
 */
const queue: usize = memory.data(1 << 16, 64);
const BIN = 1 << 9;
const BYPASS_COUNT = 10;
const BYPASS_BINS = 14;
/** Drain at this many bytes. One macroblock queues at most 384 levels of 20 bins and a few more. */
const DRAIN_AT = 2048 * 4;

let low: i64 = 0;
let range: i32 = 0;
let pending: i32 = 0;
/** Next free entry of `queue`. */
let queued: usize = 0;
let target: usize = 0;
let targetEnd: usize = 0;
/** Byte address of the next packed block in `Picture.coefs` while encoding a macroblock. */
let coefCursor: usize = 0;

// @ts-ignore: decorator
@inline
export function setCoefCursor(at: usize): void {
	coefCursor = at;
}

/** Entries of the significance maps per category and position: those of a zero level. */
const ZERO_ENTRIES: usize = memory.data(6 * 64 * 4, 64);
/** Two entries each: a level and that it is not the last one. */
const LEVEL_ENTRIES: usize = memory.data(6 * 64 * 8, 64);

/** Call once, after `buildCabacTables`. */
export function buildEntries(): void {
	for (let i = 0; i < 6 * 64; i++) {
		const significant = <i32>load<u16>(CTX_SIGNIFICANT + (i << 1));
		store<i32>(ZERO_ENTRIES + (i << 2), significant);
		store<i32>(LEVEL_ENTRIES + (i << 3), significant | BIN);
		store<i32>(LEVEL_ENTRIES + (i << 3), load<u16>(CTX_LAST + (i << 1)), 4);
	}
}

/** Write to `output` up to `end`. `cabacInitIdc` is -1 for I slices. */
export function startEncoder(output: usize, end: usize, cabacInitIdc: i32, sliceQp: i32): void {
	initContexts(contexts, cabacInitIdc, sliceQp);
	target = output;
	targetEnd = end;
	startEngine(0, 510, 0);
}

function startEngine(l: i32, r: i32, p: i32): void {
	store<u8>(contexts + CTX_TERMINATE, STATE_TERMINATE);
	store<u8>(contexts + CTX_NONE, STATE_NONE);
	low = l;
	range = r;
	pending = p;
	queued = queue;
}

/**
 * Continue where a decoder stood: `source` holds the slice's CABAC bytes from `start`, of which
 * the decoder has read up to bit `position`. The encoder's low is the bits read so far minus the
 * decoder's offset.
 */
export function resumeEncoder(
	output: usize,
	end: usize,
	source: usize,
	start: i32,
	position: i32,
	r: i32,
	offset: i32,
	states: usize
): void {
	const rest = (position - 9) & 7;
	const from = position - 9 - rest;
	const bytes = (from >> 3) - start;
	memory.copy(output, source + start, bytes);
	target = output + bytes;
	targetEnd = end;
	const next = <i32>bswap<u32>(load<u32>(source + (from >> 3)));
	let l = (next >>> (23 - rest)) - offset;
	if (l < 0) {
		l += 1 << (9 + rest);
		let at = target - 1;
		while (load<u8>(at) == 0) store<u8>(at--, 0xff);
		store<u8>(at, load<u8>(at) - 1);
	}
	memory.copy(contexts, states, CONTEXT_COUNT);
	startEngine(l, r, rest);
}

/** Make room for one more macroblock. False when the output is too small. */
// @ts-ignore: decorator
@inline
export function reserveMacroblock(): bool {
	return queued < queue + DRAIN_AT ? true : drainQueue();
}

function addCarry(end: usize): void {
	let at = end - 1;
	while (load<u8>(at) == 0xff) store<u8>(at--, 0);
	store<u8>(at, load<u8>(at) + 1);
}

/** Run the arithmetic coder over the queued bins. */
function drainQueue(): bool {
	const end = queued;
	let out = target;
	// An entry codes at most 15 bits.
	if (out + ((end - queue) >> 1) + 16 > targetEnd) return false;
	let l = low;
	let r = range;
	let p = pending;
	for (let at = queue; at < end; at += 4) {
		const entry = load<i32>(at);
		const context = contexts + (entry & 0x1ff);
		const state = <i32>load<u8>(context);
		const lps = (state ^ (entry >> 9)) & 1;
		const t = load<i32>(ENCODE_TABLE + (((state << 2) + (r >> 6) + (lps << 10)) << 2));
		store<u8>(context, t);
		const add = t >> 8;
		// MPS: range += add (which is negative). LPS: low += range - add, range = add.
		l += <i64>((r - add) & -lps);
		r = (r & (lps - 1)) + add;
		const shift = clz(r) - 23;
		r <<= shift;
		const step = shift + ((entry >> BYPASS_COUNT) & 15);
		l = (l << <i64>step) + <i64>(r * (entry >> BYPASS_BINS));
		p += step;
		if (p >= 32) {
			p -= 32;
			const four = l >> <i64>(p + 9);
			l &= (<i64>1 << <i64>(p + 9)) - 1;
			if (four >> 32 != 0) addCarry(out);
			store<u32>(out, bswap<u32>(<u32>four));
			out += 4;
		}
	}
	low = l;
	range = r;
	pending = p;
	target = out;
	queued = queue;
	return true;
}

/** Encode packed u16 replay entries [fromIdx, toIdx) directly into the arithmetic coder. */
export function replaySpan(
	entries: usize,
	fromIdx: i32,
	toIdx: i32,
	pcmSamples: usize
): bool {
	if (queued != queue && !drainQueue()) return false;
	let out = target;
	if (out + (toIdx - fromIdx) + 16 > targetEnd) return false;
	let l = low;
	let r = range;
	let p = pending;
	let at = entries + (<usize>fromIdx << 1);
	const end = entries + (<usize>toIdx << 1);
	for (; at < end; at += 2) {
		const e = <i32>load<u16>(at);
		if (e < 0x8000) {
			const context = contexts + (e & 0x1ff);
			const state = <i32>load<u8>(context);
			const lps = (state ^ (e >> 9)) & 1;
			const t = load<i32>(ENCODE_TABLE + (((state << 2) + (r >> 6) + (lps << 10)) << 2));
			store<u8>(context, <u8>t);
			const add = t >> 8;
			l += <i64>((r - add) & -lps);
			r = (r & (lps - 1)) + add;
			const shift = clz(r) - 23;
			r <<= shift;
			const step = shift + ((e >> 10) & 1);
			l = (l << <i64>step) + <i64>(r & -((e >> 11) & 1));
			p += step;
		} else if (e == 0x8000) {
			low = l;
			range = r;
			pending = p;
			target = out;
			if (!encodePcm(pcmSamples)) return false;
			out = target;
			if (out + <i32>((end - at) >> 1) + 16 > targetEnd) return false;
			l = low;
			r = range;
			p = pending;
			continue;
		} else {
			const cnt = (e >> 8) & 7;
			l = (l << <i64>cnt) + <i64>(r * (e & 0xff));
			p += cnt;
		}
		if (p >= 32) {
			p -= 32;
			const four = l >> <i64>(p + 9);
			l &= (<i64>1 << <i64>(p + 9)) - 1;
			if (four >> 32 != 0) addCarry(out);
			store<u32>(out, bswap<u32>(<u32>four));
			out += 4;
		}
	}
	low = l;
	range = r;
	pending = p;
	target = out;
	return true;
}

/**
 * Encode `count` consecutive P_SKIP macroblocks whose skip context is `CTX_MB_SKIP` and which are
 * not the last macroblock of the slice. Bit-exact with `encodeBin(CTX_MB_SKIP, 1)` plus
 * `encodeTerminate(0)` repeated `count` times.
 */
export function encodeSkipRun(count: i32): bool {
	if (count <= 0) return true;
	if (queued != queue && !drainQueue()) return false;
	let out = target;
	if (out + count + 32 > targetEnd) return false;
	let l = low;
	let r = range;
	let p = pending;
	let state = <i32>load<u8>(contexts + CTX_MB_SKIP);
	let remaining = count;

	while (remaining > 0 && state != 125) {
		remaining--;
		const lps = (state ^ 1) & 1;
		const t = load<i32>(ENCODE_TABLE + (((state << 2) + (r >> 6) + (lps << 10)) << 2));
		state = t & 0xff;
		const add = t >> 8;
		l += <i64>((r - add) & -lps);
		r = (r & (lps - 1)) + add;
		const shift = clz(r) - 23;
		r <<= shift;
		l <<= <i64>shift;
		p += shift;
		r -= 2;
		if (r < 256) {
			r <<= 1;
			l <<= 1;
			p++;
		}
		if (p >= 32) {
			p -= 32;
			const four = l >> <i64>(p + 9);
			l &= (<i64>1 << <i64>(p + 9)) - 1;
			if (four >> 32 != 0) addCarry(out);
			store<u32>(out, bswap<u32>(<u32>four));
			out += 4;
		}
	}

	while (remaining > 0) {
		remaining--;
		r -= (r >> 6) + 2;
		if (r < 256) {
			r <<= 1;
			l <<= 1;
			p++;
		}
		r -= 2;
		if (r < 256) {
			r <<= 1;
			l <<= 1;
			p++;
		}
		if (p >= 32) {
			p -= 32;
			const four = l >> <i64>(p + 9);
			l &= (<i64>1 << <i64>(p + 9)) - 1;
			if (four >> 32 != 0) addCarry(out);
			store<u32>(out, bswap<u32>(<u32>four));
			out += 4;
		}
	}

	store<u8>(contexts + CTX_MB_SKIP, <u8>state);
	low = l;
	range = r;
	pending = p;
	target = out;
	return true;
}

// @ts-ignore: decorator
@inline
export function encodeBin(context: i32, bin: i32): void {
	const at = queued;
	store<i32>(at, context | (bin << 9));
	queued = at + 4;
}

/** end_of_slice_flag and the I_PCM bin. After a 1 call `flushEncoder` or `encodePcm`. */
// @ts-ignore: decorator
@inline
export function encodeTerminate(bin: i32): void {
	encodeBin(CTX_TERMINATE, bin);
}

/**
 * Write the remaining bits, the last of which is a 1, and zeros up to a whole byte. Returns the end
 * of the output, or 0 when it is too small.
 */
export function flushEncoder(): usize {
	if (!drainQueue()) return 0;
	const bits = pending + 2;
	const bytes = (bits + 7) >> 3;
	const rest = ((low >> 7) | 1) << <i64>(bytes * 8 - bits);
	let out = target;
	if (rest >> <i64>(bytes * 8) != 0) addCarry(out);
	for (let i = bytes - 1; i >= 0; i--) store<u8>(out++, <u8>(rest >> <i64>(i * 8)));
	target = out;
	return out;
}

/** The samples of an I_PCM macroblock, after its terminating bin. Restarts the engine. */
export function encodePcm(samples: usize): bool {
	const out = flushEncoder();
	if (out == 0 || out + 384 > targetEnd) return false;
	for (let i = 0; i < 384; i++) store<u8>(out + i, load<u8>(samples + (i << 1)));
	target = out + 384;
	startEngine(0, 510, 0);
	return true;
}

/** Queue the Exp-Golomb suffix (order `k`) of a level or mvd and its sign. */
function queueEscape(at: usize, value: i32, k: i32, sign: i32): usize {
	const shifted = value + (1 << k);
	const width = 31 - clz(shifted);
	const ones = width - k;
	// `ones` ones and a zero, the `width` bits below the leading one, the sign.
	const suffix = shifted - (1 << width);
	const code = (((((1 << ones) - 1) << (width + 1)) | suffix) << 1) | sign;
	let left = ones + width + 2;
	while (left > 0) {
		const count = min(left, 8);
		left -= count;
		const bins = (code >>> left) & ((1 << count) - 1);
		store<i32>(at, CTX_NONE | (count << BYPASS_COUNT) | (bins << BYPASS_BINS));
		at += 4;
	}
	return at;
}

/** One mvd component. `sum` is the neighbours' absolute mvd sum. */
export function encodeMvd(base: i32, sum: i32, mvd: i32): void {
	const first = base + (sum < 3 ? 0 : sum > 32 ? 2 : 1);
	let at = queued;
	if (mvd == 0) {
		store<i32>(at, first);
		queued = at + 4;
		return;
	}
	const sign = mvd >>> 31;
	const size = abs(mvd);
	store<i32>(at, first | BIN);
	at += 4;
	let context = base + 3;
	const prefix = min(size, 9);
	for (let i = 1; i < prefix; i++) {
		store<i32>(at, context | BIN);
		at += 4;
		if (i < 4) context++;
	}
	if (size < 9) {
		store<i32>(at, context | (1 << BYPASS_COUNT) | (sign << BYPASS_BINS));
		at += 4;
	} else at = queueEscape(at, size - 9, 3, sign);
	queued = at;
}

/** Bits of the levels among eight that are not zero. */
// @ts-ignore: decorator
@inline
function nonZero16(at: usize): i32 {
	const zero = i64x2.splat(0);
	const packed = i8x16.narrow_i16x8_s(v128.load(at), v128.load(at, 16));
	return i8x16.bitmask(i8x16.eq(packed, zero)) ^ 0xffff;
}

/**
 * The reverse of `decodeBlocks`, reading packed coded blocks from `coefCursor`. Returns -1 when
 * `counts` does not match the levels of a block.
 */
export function encodeBlocks(cat: i32, blocks: i32, count: i32, counts: usize): i32 {
	let at = queued;
	let cursor = coefCursor;
	let left = leftBlocks;
	let top = topBlocks;
	const blockBytes: usize = (count == 4 ? 4 : count == 64 ? 64 : 16) << 1;
	const acByteOff: usize = count == 15 ? 2 : 0;
	const zeros = ZERO_ENTRIES + (cat << 8);
	const others = LEVEL_ENTRIES + (cat << 9);
	const flagContext = CTX_CODED_BLOCK + cat * 4;
	const levelContext = load<i32>(CTX_LEVEL + (cat << 2));
	const maxLarge = cat == CAT_CHROMA_DC ? 3 : 4;
	const valid: i64 = count == 64 ? -1 : (<i64>1 << <i64>count) - 1;
	let coded = 0;
	for (; blocks != 0; blocks &= blocks - 1) {
		const blk = ctz(blocks);
		const expected = <i32>load<u8>(counts + blk);
		if (cat != CAT_LUMA_8X8) {
			const context = flagContext + ((left >> blk) & 1) + (((top >> blk) & 1) << 1);
			store<i32>(at, context | (expected != 0 ? BIN : 0));
			at += 4;
			if (expected == 0) continue;
			left |= load<i32>(RIGHT_BIT + (blk << 2));
			top |= load<i32>(BELOW_BIT + (blk << 2));
		}
		coded |= 1 << blk;

		const levels = cursor + acByteOff;
		cursor += blockBytes;
		let map = <i64>nonZero16(levels);
		if (cat == CAT_LUMA_8X8) {
			map |= <i64>nonZero16(levels + 32) << 16;
			map |= <i64>nonZero16(levels + 64) << 32;
			map |= <i64>nonZero16(levels + 96) << 48;
		}
		map &= valid;
		if (<i32>popcnt(map) != expected || expected == 0) return -1;

		let from = 0;
		for (let rest = map; rest != 0; ) {
			const i = <i32>ctz(rest);
			rest &= rest - 1;
			// Runs are short, so the first store mostly suffices and the branch is predictable.
			v128.store(at, v128.load(zeros + (from << 2)));
			for (let k = from + 4; k < i; k += 4) {
				v128.store(at + ((k - from) << 2), v128.load(zeros + (k << 2)));
			}
			at += (i - from) << 2;
			from = i + 1;
			// The final position is only reached when it holds the last level, which is not signalled.
			if (from == count) break;
			store<i64>(at, load<i64>(others + (i << 3)) | (rest == 0 ? <i64>BIN << 32 : 0));
			at += 8;
		}

		let ones = 1;
		let large = 0;
		while (map != 0) {
			const i = 63 - <i32>clz(map);
			map ^= <i64>1 << <i64>i;
			const level = <i32>load<i16>(levels + (i << 1));
			const sign = level >>> 31;
			const size = abs(level);
			// `size` bins: ones and a final zero, without a branch on the common sizes. The first has a
			// context of its own.
			const first = levelContext + (large > 0 ? 0 : ones);
			const more = levelContext + 5 + min(large, maxLarge);
			const isOne = size == 1 ? 1 : 0;
			const four = i32x4.splat(more | BIN);
			store<i32>(at, first | BIN);
			v128.store(at, four, 4);
			ones = min(ones + isOne, 4);
			large += 1 - isOne;
			if (size > 5) {
				v128.store(at, four, 20);
				v128.store(at, four, 36);
				v128.store(at, four, 52);
				if (size >= 15) {
					at = queueEscape(at + 14 * 4, size - 15, 0, sign);
					continue;
				}
			}
			const end = at + (size << 2);
			store<i32>(end - 4, (isOne ? first : more) | (1 << BYPASS_COUNT) | (sign << BYPASS_BINS));
			at = end;
		}
	}
	queued = at;
	coefCursor = cursor;
	setNeighbourBlocks(left, top);
	return coded;
}
