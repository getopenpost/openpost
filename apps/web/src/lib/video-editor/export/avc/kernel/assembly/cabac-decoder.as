/**
 * CABAC arithmetic decoding (9.3.1.2 and 9.3.3.2), one slice at a time.
 *
 * The engine keeps codIRange left-aligned in `range23` (u32 bits 31..23) and codIOffset in `val`
 * (u64 bits 63..55) followed by buffered bits and a trailing sentinel 1 bit in bits 54..0. When
 * the low 32 bits of `val` reach zero, four bytes are refilled at once. All hot arithmetic is
 * branchless.
 *
 * When a `Replay` log is attached, decoded bins from `replay.from` onwards are packed into u16
 * entries so unchanged macroblocks after a splice change can be re-encoded without deriving syntax.
 */
import {
	CAT_CHROMA_DC,
	CATEGORY_OFFSETS,
	CONTEXT_COUNT,
	CTX_CODED_BLOCK,
	CTX_LAST,
	CTX_LEVEL,
	CTX_SIGNIFICANT,
	CTX_TERMINATE,
	DECODE_TABLE,
	initContexts
} from './cabac-tables';
import { Picture, Replay } from './layout';

/** Doubles coefs or replay entries on the TypeScript side. */
@external('env', 'growCoefs')
declare function growCoefs(): void;

export const INVALID_ESCAPE = 1;
export const INVALID_QP_DELTA = 2;
export const INVALID_REFERENCE = 3;
export const SHORT_PCM = 4;
export const SHORT_SLICE = 5;
export const TOO_MANY_MACROBLOCKS = 6;

/** One of the codes above once the slice turned out to be invalid. Decoding goes on harmlessly. */
export let failure: i32 = 0;
export function fail(code: i32): void {
	if (failure == 0) failure = code;
}

let val: u64 = 0;
let range23: u32 = 0;
/** Next byte to read. */
let position: usize = 0;
let input: usize = 0;
let inputEnd: usize = 0;

const contexts: usize = memory.data(CONTEXT_COUNT, 64);

/** Replay log state for the slice being parsed. */
let replayObj: usize = 0;
let replayEntries: usize = 0;
let replayCount: i32 = 0;
let replayCap: i32 = 0;
export let logActive: bool = false;
let lastSign: i32 = 0;

export function growHost(): void {
	growCoefs();
}

export function startReplay(replay: usize): void {
	replayObj = replay;
	logActive = false;
	if (replay == 0) return;
	const r = changetype<Replay>(replay);
	replayEntries = r.entries;
	replayCount = r.count;
	replayCap = r.capacity;
}

export function finishReplay(): void {
	logActive = false;
	if (replayObj != 0) changetype<Replay>(replayObj).count = replayCount;
}

// @ts-ignore: decorator
@inline
export function setLogActive(active: bool): void {
	logActive = active;
}

// @ts-ignore: decorator
@inline
export function replayCountNow(): i32 {
	return replayCount;
}

export function ensureReplay(need: i32): void {
	if (replayCount + need <= replayCap) return;
	const r = changetype<Replay>(replayObj);
	r.count = replayCount;
	r.wantGrow = need;
	growCoefs();
	r.wantGrow = 0;
	replayEntries = r.entries;
	replayCap = r.capacity;
}

// @ts-ignore: decorator
@inline
function replayPush(entry: u32): void {
	const c = replayCount;
	store<u16>(replayEntries + (<usize>c << 1), <u16>entry);
	replayCount = c + 1;
}

export function replayLogPcm(): void {
	if (logActive) replayPush(0x8000);
}

/** `cabacInitIdc` is -1 for I slices. `byte` is the first byte after the alignment bits. */
export function startDecoder(rbsp: usize, length: i32, byte: i32, cabacInitIdc: i32, sliceQp: i32): void {
	failure = 0;
	input = rbsp;
	inputEnd = rbsp + length;
	initContexts(contexts, cabacInitIdc, sliceQp);
	startEngine(rbsp + byte);
}

function startEngine(at: usize): void {
	val =
		(<u64>load<u8>(at) << 56) |
		(<u64>load<u8>(at, 1) << 48) |
		(<u64>load<u8>(at, 2) << 40) |
		(<u64>load<u8>(at, 3) << 32) |
		(<u64>load<u8>(at, 4) << 24) |
		(<u64>load<u8>(at, 5) << 16) |
		0x8000;
	range23 = 510 << 23;
	position = at + 6;
}

/** Bits of the RBSP the arithmetic decoder has read, as the standard counts them. */
// @ts-ignore: decorator
@inline
export function decoderBitPosition(): i32 {
	return <i32>(position - input) * 8 - (54 - <i32>ctz<u64>(val));
}
// @ts-ignore: decorator
@inline
export function decoderRange(): i32 {
	return <i32>(range23 >>> 23);
}
/** codIOffset, 9 bits. */
// @ts-ignore: decorator
@inline
export function decoderOffset(): i32 {
	return <i32>(val >>> 55);
}
export function copyDecoderContexts(target: usize): void {
	memory.copy(target, contexts, CONTEXT_COUNT);
}

/** Call once per macroblock: whether no more bits were consumed than the slice has. */
// @ts-ignore: decorator
@inline
export function decoderInside(): bool {
	return decoderBitPosition() <= <i32>(inputEnd - input) * 8;
}

// @ts-ignore: decorator
@inline
export function decodeBin(context: i32): i32 {
	const ctx = contexts + context;
	const state = <u32>load<u8>(ctx);
	let r23 = range23;
	let v = val;
	const t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
	const lps23 = t & 0x7f800000;
	const rmps23 = r23 - lps23;
	const sc = <u64>rmps23 << 32;
	const isLps = v >= sc;
	v = select<u64>(v - sc, v, isLps);
	r23 = select<u32>(lps23, rmps23, isLps);
	store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
	const sh = clz<u32>(r23);
	r23 <<= sh;
	v <<= <u64>sh;
	if (<u32>v == 0) {
		const at = position;
		const rsh = ctz<u64>(v) - 32;
		v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
		position = at + 4;
	}
	range23 = r23;
	val = v;
	const bin = (state ^ <u32>isLps) & 1;
	if (logActive) replayPush(<u32>context | (bin << 9));
	return <i32>bin;
}

/** end_of_slice_flag and the I_PCM bin. After a 1 the engine is finished. */
// @ts-ignore: decorator
@inline
export function decodeTerminate(): i32 {
	let r23 = range23 - (2 << 23);
	let v = val;
	if (v >= <u64>r23 << 32) {
		range23 = r23;
		if (logActive) replayPush(<u32>CTX_TERMINATE | (1 << 9));
		return 1;
	}
	const sh = clz<u32>(r23);
	r23 <<= sh;
	v <<= <u64>sh;
	if (<u32>v == 0) {
		const at = position;
		const rsh = ctz<u64>(v) - 32;
		v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
		position = at + 4;
	}
	range23 = r23;
	val = v;
	if (logActive) replayPush(<u32>CTX_TERMINATE);
	return 0;
}

/** The samples of an I_PCM macroblock, after its terminating bin. Restarts the engine. */
export function decodePcm(levels: usize): void {
	const at = input + ((decoderBitPosition() + 7) >> 3);
	if (at + 384 > inputEnd) {
		fail(SHORT_PCM);
		return;
	}
	for (let i = 0; i < 384; i++) store<i16>(levels + (i << 1), load<u8>(at + i));
	startEngine(at + 384);
}

/** Advance past an I_PCM macroblock without storing its samples. */
export function skipPcm(): void {
	const at = input + ((decoderBitPosition() + 7) >> 3);
	if (at + 384 > inputEnd) {
		fail(SHORT_PCM);
		return;
	}
	startEngine(at + 384);
}

/** Suffix of UEGk binarization: Exp-Golomb of order k in bypass bins (not logged). */
function decodeExpGolomb(k: i32): i32 {
	const hr = <u64>range23 << 31;
	let v = val;
	let at = position;
	let result = 0;
	for (;;) {
		const b = v >= hr;
		v = select<u64>(v - hr, v, b) << 1;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		if (!b) break;
		result += 1 << k;
		if (++k > 24) {
			val = v;
			position = at;
			fail(INVALID_ESCAPE);
			return 0;
		}
	}
	while (k-- > 0) {
		const b = v >= hr;
		v = select<u64>(v - hr, v, b) << 1;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		result += <i32>b << k;
	}
	val = v;
	position = at;
	return result;
}

/** Exp-Golomb of order k plus trailing sign bypass bin, logged as packed bypass groups. */
function decodeExpGolombLogSign(k: i32): i32 {
	ensureReplay(16);
	const hr = <u64>range23 << 31;
	let v = val;
	let at = position;
	let result = 0;
	let buf: u32 = 0;
	let n: i32 = 0;
	for (;;) {
		const b = v >= hr;
		v = select<u64>(v - hr, v, b) << 1;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		buf = (buf << 1) | <u32>b;
		if (++n == 7) {
			replayPush(0x8700 | buf);
			buf = 0;
			n = 0;
		}
		if (!b) break;
		result += 1 << k;
		if (++k > 24) {
			val = v;
			position = at;
			lastSign = 0;
			fail(INVALID_ESCAPE);
			return 0;
		}
	}
	while (k-- > 0) {
		const b = v >= hr;
		v = select<u64>(v - hr, v, b) << 1;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		buf = (buf << 1) | <u32>b;
		if (++n == 7) {
			replayPush(0x8700 | buf);
			buf = 0;
			n = 0;
		}
		result += <i32>b << k;
	}
	const sign = v >= hr;
	v = select<u64>(v - hr, v, sign) << 1;
	if (<u32>v == 0) {
		const rsh = ctz<u64>(v) - 32;
		v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
		at += 4;
	}
	buf = (buf << 1) | <u32>sign;
	n++;
	replayPush(0x8000 | (<u32>n << 8) | buf);
	val = v;
	position = at;
	lastSign = <i32>sign;
	return result;
}

/** One mvd component. `sum` is the neighbours' absolute mvd sum. */
export function decodeMvd(base: i32, sum: i32): i32 {
	let v = val;
	let r23 = range23;
	let at = position;
	const firstIdx = base + (sum < 3 ? 0 : sum > 32 ? 2 : 1);
	if (!logActive) {
		let ctx = contexts + firstIdx;
		let state = <u32>load<u8>(ctx);
		let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
		let lps23 = t & 0x7f800000;
		let rmps23 = r23 - lps23;
		let sc = <u64>rmps23 << 32;
		let isLps = v >= sc;
		v = select<u64>(v - sc, v, isLps);
		r23 = select<u32>(lps23, rmps23, isLps);
		store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
		let sh = clz<u32>(r23);
		r23 <<= sh;
		v <<= <u64>sh;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		if (((state ^ <u32>isLps) & 1) == 0) {
			val = v;
			range23 = r23;
			position = at;
			return 0;
		}
		let absVal = 1;
		let ctxIdx = base + 3;
		while (absVal < 9) {
			ctx = contexts + ctxIdx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) break;
			if (absVal < 4) ctxIdx++;
			absVal++;
		}
		if (absVal == 9) {
			val = v;
			range23 = r23;
			position = at;
			absVal += decodeExpGolomb(3);
			v = val;
			at = position;
		}
		const hr = <u64>r23 << 31;
		const sign = v >= hr;
		v = select<u64>(v - hr, v, sign) << 1;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		val = v;
		range23 = r23;
		position = at;
		return sign ? -absVal : absVal;
	}

	ensureReplay(256);
	let rp = replayEntries + (<usize>replayCount << 1);
	let ctx = contexts + firstIdx;
	let state = <u32>load<u8>(ctx);
	let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
	let lps23 = t & 0x7f800000;
	let rmps23 = r23 - lps23;
	let sc = <u64>rmps23 << 32;
	let isLps = v >= sc;
	v = select<u64>(v - sc, v, isLps);
	r23 = select<u32>(lps23, rmps23, isLps);
	store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
	let sh = clz<u32>(r23);
	r23 <<= sh;
	v <<= <u64>sh;
	if (<u32>v == 0) {
		const rsh = ctz<u64>(v) - 32;
		v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
		at += 4;
	}
	const b0 = (state ^ <u32>isLps) & 1;
	store<u16>(rp, <u16>(firstIdx | (b0 << 9)));
	rp += 2;
	if (b0 == 0) {
		replayCount = <i32>((rp - replayEntries) >> 1);
		val = v;
		range23 = r23;
		position = at;
		return 0;
	}
	let absVal = 1;
	let ctxIdx = base + 3;
	while (absVal < 9) {
		ctx = contexts + ctxIdx;
		state = load<u8>(ctx);
		t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
		lps23 = t & 0x7f800000;
		rmps23 = r23 - lps23;
		sc = <u64>rmps23 << 32;
		isLps = v >= sc;
		v = select<u64>(v - sc, v, isLps);
		r23 = select<u32>(lps23, rmps23, isLps);
		store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
		sh = clz<u32>(r23);
		r23 <<= sh;
		v <<= <u64>sh;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		if (((state ^ <u32>isLps) & 1) == 0) {
			const hr = <u64>r23 << 31;
			const sign = v >= hr;
			v = select<u64>(v - hr, v, sign) << 1;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			store<u16>(rp, <u16>(ctxIdx | (1 << 10) | (<u32>sign << 11)));
			rp += 2;
			replayCount = <i32>((rp - replayEntries) >> 1);
			val = v;
			range23 = r23;
			position = at;
			return sign ? -absVal : absVal;
		}
		store<u16>(rp, <u16>(ctxIdx | (1 << 9)));
		rp += 2;
		if (absVal < 4) ctxIdx++;
		absVal++;
	}
	replayCount = <i32>((rp - replayEntries) >> 1);
	val = v;
	range23 = r23;
	position = at;
	absVal += decodeExpGolombLogSign(3);
	return lastSign != 0 ? -absVal : absVal;
}

/**
 * Bit `blk` says whether the block to the left, or above, block `blk` of the current macroblock is
 * coded. Set both before a macroblock's first `decodeBlocks*`, which keeps them up to date.
 */
export let leftBlocks: i32 = 0;
export let topBlocks: i32 = 0;
export function setNeighbourBlocks(left: i32, top: i32): void {
	leftBlocks = left;
	topBlocks = top;
}

/** Bit of the block to the right of, and below, each 4x4 luma (0..15) or chroma AC (16..23) block. */
export const RIGHT_BIT: usize = memory.data(128, 64);
export const BELOW_BIT: usize = memory.data(128, 64);
export function buildBlockTables(): void {
	for (let blk = 0; blk < 24; blk++) {
		let right = 0;
		let below = 0;
		// Even blocks have their right neighbour next to them, or in the next 8x8.
		if ((blk & 1) == 0) right = 1 << (blk + 1);
		else if (blk < 16 && (blk & 4) == 0) right = 1 << (blk + 3);
		if ((blk & 2) == 0) below = 1 << (blk + 2);
		else if (blk < 16 && (blk & 8) == 0) below = 1 << (blk + 6);
		store<i32>(RIGHT_BIT + (blk << 2), right);
		store<i32>(BELOW_BIT + (blk << 2), below);
	}
}

/** Decode 4x4/DC/AC residual blocks (cat < 5), packing coded blocks into `p.coefs`, without logging. */
export function decodeBlocks4x4(
	p: Picture,
	cat: i32,
	blocks: i32,
	count: i32,
	counts: usize
): i32 {
	let v = val;
	let r23 = range23;
	let at = position;
	let left = leftBlocks;
	let top = topBlocks;
	let cursor = p.coefEnd;
	const coefs = p.coefs;
	const blockShorts = count == 4 ? 4 : 16;
	const acByteOff: usize = count == 15 ? 2 : 0;
	const catOffset = <usize>load<u8>(CATEGORY_OFFSETS + cat);
	const sigBase = contexts + 105 + catOffset;
	const lastBase = contexts + 166 + catOffset;
	const lastIdx = count - 1;
	const flagContexts = contexts + CTX_CODED_BLOCK + cat * 4;
	const levelContexts = contexts + load<i32>(CTX_LEVEL + (cat << 2));
	const maxLarge = cat == CAT_CHROMA_DC ? 3 : 4;
	const zero = i64x2.splat(0);
	let coded = 0;
	for (; blocks != 0; blocks &= blocks - 1) {
		const blk = ctz(blocks);
		const flagCtx = flagContexts + ((left >> blk) & 1) + (((top >> blk) & 1) << 1);
		let state = <u32>load<u8>(flagCtx);
		let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
		let lps23 = t & 0x7f800000;
		let rmps23 = r23 - lps23;
		let sc = <u64>rmps23 << 32;
		let isLps = v >= sc;
		v = select<u64>(v - sc, v, isLps);
		r23 = select<u32>(lps23, rmps23, isLps);
		store<u8>(flagCtx, <u8>select<u32>(t >>> 8, t, isLps));
		let sh = clz<u32>(r23);
		r23 <<= sh;
		v <<= <u64>sh;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		if (((state ^ <u32>isLps) & 1) == 0) continue;
		left |= load<i32>(RIGHT_BIT + (blk << 2));
		top |= load<i32>(BELOW_BIT + (blk << 2));
		coded |= 1 << blk;

		let sigMask: u32 = 0;
		let i = 0;
		for (; i < lastIdx; i++) {
			let ctx = sigBase + i;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) continue;
			sigMask |= (<u32>1) << i;

			ctx = lastBase + i;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 1) break;
		}
		if (i == lastIdx) sigMask |= (<u32>1) << lastIdx;
		store<u8>(counts + blk, <u8>popcnt<u32>(sigMask));

		const dst = coefs + (<usize>cursor << 1);
		if (count == 4) {
			store<u64>(dst, 0);
		} else {
			v128.store(dst, zero);
			v128.store(dst, zero, 16);
		}
		const target = dst + acByteOff;
		cursor += blockShorts;
		let ones = 1;
		let large = 0;
		while (sigMask != 0) {
			const pos = 31 - <i32>clz<u32>(sigMask);
			sigMask ^= (<u32>1) << pos;
			let ctx = levelContexts + (large > 0 ? 0 : ones);
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			let absVal = 1;
			if (((state ^ <u32>isLps) & 1) == 0) {
				if (ones < 4) ones++;
			} else {
				ctx = levelContexts + 5 + min(large, maxLarge);
				large++;
				absVal = 2;
				state = load<u8>(ctx);
				while (absVal < 15) {
					t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
					lps23 = t & 0x7f800000;
					rmps23 = r23 - lps23;
					sc = <u64>rmps23 << 32;
					isLps = v >= sc;
					v = select<u64>(v - sc, v, isLps);
					r23 = select<u32>(lps23, rmps23, isLps);
					const bin = (state ^ <u32>isLps) & 1;
					state = select<u32>(t >>> 8, t, isLps) & 0xff;
					sh = clz<u32>(r23);
					r23 <<= sh;
					v <<= <u64>sh;
					if (<u32>v == 0) {
						const rsh = ctz<u64>(v) - 32;
						v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
						at += 4;
					}
					if (bin == 0) break;
					absVal++;
				}
				store<u8>(ctx, <u8>state);
				if (absVal == 15) {
					val = v;
					range23 = r23;
					position = at;
					absVal += decodeExpGolomb(0);
					v = val;
					at = position;
				}
			}
			const hr = <u64>r23 << 31;
			const sign = v >= hr;
			v = select<u64>(v - hr, v, sign) << 1;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const signMask = -<i32>sign;
			store<i16>(target + (pos << 1), <i16>((absVal ^ signMask) - signMask));
		}
	}
	p.coefEnd = cursor;
	val = v;
	range23 = r23;
	position = at;
	leftBlocks = left;
	topBlocks = top;
	return coded;
}

/** Decode 4x4/DC/AC residual blocks (cat < 5) without storing levels or logging. */
export function decodeBlocks4x4Light(cat: i32, blocks: i32, count: i32, counts: usize): i32 {
	let v = val;
	let r23 = range23;
	let at = position;
	let left = leftBlocks;
	let top = topBlocks;
	const catOffset = <usize>load<u8>(CATEGORY_OFFSETS + cat);
	const sigBase = contexts + 105 + catOffset;
	const lastBase = contexts + 166 + catOffset;
	const lastIdx = count - 1;
	const flagContexts = contexts + CTX_CODED_BLOCK + cat * 4;
	const levelContexts = contexts + load<i32>(CTX_LEVEL + (cat << 2));
	const maxLarge = cat == CAT_CHROMA_DC ? 3 : 4;
	let coded = 0;
	for (; blocks != 0; blocks &= blocks - 1) {
		const blk = ctz(blocks);
		const flagCtx = flagContexts + ((left >> blk) & 1) + (((top >> blk) & 1) << 1);
		let state = <u32>load<u8>(flagCtx);
		let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
		let lps23 = t & 0x7f800000;
		let rmps23 = r23 - lps23;
		let sc = <u64>rmps23 << 32;
		let isLps = v >= sc;
		v = select<u64>(v - sc, v, isLps);
		r23 = select<u32>(lps23, rmps23, isLps);
		store<u8>(flagCtx, <u8>select<u32>(t >>> 8, t, isLps));
		let sh = clz<u32>(r23);
		r23 <<= sh;
		v <<= <u64>sh;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		if (((state ^ <u32>isLps) & 1) == 0) continue;
		left |= load<i32>(RIGHT_BIT + (blk << 2));
		top |= load<i32>(BELOW_BIT + (blk << 2));
		coded |= 1 << blk;

		let rem = 0;
		let i = 0;
		for (; i < lastIdx; i++) {
			let ctx = sigBase + i;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) continue;
			rem++;

			ctx = lastBase + i;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 1) break;
		}
		if (i == lastIdx) rem++;
		store<u8>(counts + blk, <u8>rem);

		let ones = 1;
		let large = 0;
		while (rem-- > 0) {
			let ctx = levelContexts + (large > 0 ? 0 : ones);
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) {
				if (ones < 4) ones++;
			} else {
				ctx = levelContexts + 5 + min(large, maxLarge);
				large++;
				let absVal = 2;
				state = load<u8>(ctx);
				while (absVal < 15) {
					t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
					lps23 = t & 0x7f800000;
					rmps23 = r23 - lps23;
					sc = <u64>rmps23 << 32;
					isLps = v >= sc;
					v = select<u64>(v - sc, v, isLps);
					r23 = select<u32>(lps23, rmps23, isLps);
					const bin = (state ^ <u32>isLps) & 1;
					state = select<u32>(t >>> 8, t, isLps) & 0xff;
					sh = clz<u32>(r23);
					r23 <<= sh;
					v <<= <u64>sh;
					if (<u32>v == 0) {
						const rsh = ctz<u64>(v) - 32;
						v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
						at += 4;
					}
					if (bin == 0) break;
					absVal++;
				}
				store<u8>(ctx, <u8>state);
				if (absVal == 15) {
					val = v;
					range23 = r23;
					position = at;
					decodeExpGolomb(0);
					v = val;
					at = position;
				}
			}
			const hr = <u64>r23 << 31;
			const sign = v >= hr;
			v = select<u64>(v - hr, v, sign) << 1;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
		}
	}
	val = v;
	range23 = r23;
	position = at;
	leftBlocks = left;
	topBlocks = top;
	return coded;
}

/** Decode 4x4/DC/AC residual blocks (cat < 5), logging packed bins, without storing levels. */
export function decodeBlocks4x4LightLog(
	cat: i32,
	blocks: i32,
	count: i32,
	counts: usize
): i32 {
	let v = val;
	let r23 = range23;
	let at = position;
	let left = leftBlocks;
	let top = topBlocks;
	const catOffset = <i32>load<u8>(CATEGORY_OFFSETS + cat);
	const sigBaseIdx = 105 + catOffset;
	const lastBaseIdx = 166 + catOffset;
	const lastIdx = count - 1;
	const flagBaseIdx = CTX_CODED_BLOCK + cat * 4;
	const levelBaseIdx = load<i32>(CTX_LEVEL + (cat << 2));
	const maxLarge = cat == CAT_CHROMA_DC ? 3 : 4;
	ensureReplay(512);
	let rp = replayEntries + (<usize>replayCount << 1);
	let rpLimit = replayEntries + (<usize>(replayCap - 512) << 1);
	let coded = 0;
	for (; blocks != 0; blocks &= blocks - 1) {
		if (rp >= rpLimit) {
			replayCount = <i32>((rp - replayEntries) >> 1);
			ensureReplay(512);
			rp = replayEntries + (<usize>replayCount << 1);
			rpLimit = replayEntries + (<usize>(replayCap - 512) << 1);
		}
		const blk = ctz(blocks);
		const flagCtxIdx = flagBaseIdx + ((left >> blk) & 1) + (((top >> blk) & 1) << 1);
		const flagCtx = contexts + flagCtxIdx;
		let state = <u32>load<u8>(flagCtx);
		let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
		let lps23 = t & 0x7f800000;
		let rmps23 = r23 - lps23;
		let sc = <u64>rmps23 << 32;
		let isLps = v >= sc;
		v = select<u64>(v - sc, v, isLps);
		r23 = select<u32>(lps23, rmps23, isLps);
		store<u8>(flagCtx, <u8>select<u32>(t >>> 8, t, isLps));
		let sh = clz<u32>(r23);
		r23 <<= sh;
		v <<= <u64>sh;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		const cbfBin = (state ^ <u32>isLps) & 1;
		store<u16>(rp, <u16>(flagCtxIdx | (cbfBin << 9)));
		rp += 2;
		if (cbfBin == 0) continue;
		left |= load<i32>(RIGHT_BIT + (blk << 2));
		top |= load<i32>(BELOW_BIT + (blk << 2));
		coded |= 1 << blk;

		let rem = 0;
		let i = 0;
		for (; i < lastIdx; i++) {
			let ctxIdx = sigBaseIdx + i;
			let ctx = contexts + ctxIdx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const sigBin = (state ^ <u32>isLps) & 1;
			store<u16>(rp, <u16>(ctxIdx | (sigBin << 9)));
			rp += 2;
			if (sigBin == 0) continue;
			rem++;

			ctxIdx = lastBaseIdx + i;
			ctx = contexts + ctxIdx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const lastBin = (state ^ <u32>isLps) & 1;
			store<u16>(rp, <u16>(ctxIdx | (lastBin << 9)));
			rp += 2;
			if (lastBin == 1) break;
		}
		if (i == lastIdx) rem++;
		store<u8>(counts + blk, <u8>rem);

		let ones = 1;
		let large = 0;
		while (rem-- > 0) {
			const ctx1Idx = levelBaseIdx + (large > 0 ? 0 : ones);
			let ctx = contexts + ctx1Idx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) {
				if (ones < 4) ones++;
				const hr = <u64>r23 << 31;
				const sign = v >= hr;
				v = select<u64>(v - hr, v, sign) << 1;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				store<u16>(rp, <u16>(ctx1Idx | (1 << 10) | (<u32>sign << 11)));
				rp += 2;
				continue;
			}
			store<u16>(rp, <u16>(ctx1Idx | (1 << 9)));
			rp += 2;
			const ctx2Idx = levelBaseIdx + 5 + min(large, maxLarge);
			ctx = contexts + ctx2Idx;
			large++;
			let absVal = 2;
			state = load<u8>(ctx);
			while (absVal < 15) {
				t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
				lps23 = t & 0x7f800000;
				rmps23 = r23 - lps23;
				sc = <u64>rmps23 << 32;
				isLps = v >= sc;
				v = select<u64>(v - sc, v, isLps);
				r23 = select<u32>(lps23, rmps23, isLps);
				const bin = (state ^ <u32>isLps) & 1;
				state = select<u32>(t >>> 8, t, isLps) & 0xff;
				sh = clz<u32>(r23);
				r23 <<= sh;
				v <<= <u64>sh;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				if (bin == 0) break;
				store<u16>(rp, <u16>(ctx2Idx | (1 << 9)));
				rp += 2;
				absVal++;
			}
			store<u8>(ctx, <u8>state);
			if (absVal == 15) {
				val = v;
				range23 = r23;
				position = at;
				replayCount = <i32>((rp - replayEntries) >> 1);
				decodeExpGolombLogSign(0);
				ensureReplay(512);
				v = val;
				at = position;
				rp = replayEntries + (<usize>replayCount << 1);
				rpLimit = replayEntries + (<usize>(replayCap - 512) << 1);
			} else {
				const hr = <u64>r23 << 31;
				const sign = v >= hr;
				v = select<u64>(v - hr, v, sign) << 1;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				store<u16>(rp, <u16>(ctx2Idx | (1 << 10) | (<u32>sign << 11)));
				rp += 2;
			}
		}
	}
	replayCount = <i32>((rp - replayEntries) >> 1);
	val = v;
	range23 = r23;
	position = at;
	leftBlocks = left;
	topBlocks = top;
	return coded;
}

/** Decode 4x4/DC/AC residual blocks (cat < 5), logging packed bins and packing coded blocks. */
export function decodeBlocks4x4Log(
	p: Picture,
	cat: i32,
	blocks: i32,
	count: i32,
	counts: usize
): i32 {
	let v = val;
	let r23 = range23;
	let at = position;
	let left = leftBlocks;
	let top = topBlocks;
	let cursor = p.coefEnd;
	const blockShorts = count == 4 ? 4 : 16;
	const acByteOff: usize = count == 15 ? 2 : 0;
	const catOffset = <i32>load<u8>(CATEGORY_OFFSETS + cat);
	const sigBaseIdx = 105 + catOffset;
	const lastBaseIdx = 166 + catOffset;
	const lastIdx = count - 1;
	const flagBaseIdx = CTX_CODED_BLOCK + cat * 4;
	const levelBaseIdx = load<i32>(CTX_LEVEL + (cat << 2));
	const maxLarge = cat == CAT_CHROMA_DC ? 3 : 4;
	const zero = i64x2.splat(0);
	ensureReplay(512);
	let rp = replayEntries + (<usize>replayCount << 1);
	let rpLimit = replayEntries + (<usize>(replayCap - 512) << 1);
	let coded = 0;
	for (; blocks != 0; blocks &= blocks - 1) {
		if (rp >= rpLimit) {
			replayCount = <i32>((rp - replayEntries) >> 1);
			ensureReplay(512);
			rp = replayEntries + (<usize>replayCount << 1);
			rpLimit = replayEntries + (<usize>(replayCap - 512) << 1);
		}
		const blk = ctz(blocks);
		const flagCtxIdx = flagBaseIdx + ((left >> blk) & 1) + (((top >> blk) & 1) << 1);
		const flagCtx = contexts + flagCtxIdx;
		let state = <u32>load<u8>(flagCtx);
		let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
		let lps23 = t & 0x7f800000;
		let rmps23 = r23 - lps23;
		let sc = <u64>rmps23 << 32;
		let isLps = v >= sc;
		v = select<u64>(v - sc, v, isLps);
		r23 = select<u32>(lps23, rmps23, isLps);
		store<u8>(flagCtx, <u8>select<u32>(t >>> 8, t, isLps));
		let sh = clz<u32>(r23);
		r23 <<= sh;
		v <<= <u64>sh;
		if (<u32>v == 0) {
			const rsh = ctz<u64>(v) - 32;
			v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
			at += 4;
		}
		const cbfBin = (state ^ <u32>isLps) & 1;
		store<u16>(rp, <u16>(flagCtxIdx | (cbfBin << 9)));
		rp += 2;
		if (cbfBin == 0) continue;
		left |= load<i32>(RIGHT_BIT + (blk << 2));
		top |= load<i32>(BELOW_BIT + (blk << 2));
		coded |= 1 << blk;

		let sigMask: u32 = 0;
		let i = 0;
		for (; i < lastIdx; i++) {
			let ctxIdx = sigBaseIdx + i;
			let ctx = contexts + ctxIdx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const sigBin = (state ^ <u32>isLps) & 1;
			store<u16>(rp, <u16>(ctxIdx | (sigBin << 9)));
			rp += 2;
			if (sigBin == 0) continue;
			sigMask |= (<u32>1) << i;

			ctxIdx = lastBaseIdx + i;
			ctx = contexts + ctxIdx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const lastBin = (state ^ <u32>isLps) & 1;
			store<u16>(rp, <u16>(ctxIdx | (lastBin << 9)));
			rp += 2;
			if (lastBin == 1) break;
		}
		if (i == lastIdx) sigMask |= (<u32>1) << lastIdx;
		store<u8>(counts + blk, <u8>popcnt<u32>(sigMask));

		const blockStart = cursor;
		const dst = p.coefs + (<usize>blockStart << 1);
		if (count == 4) {
			store<u64>(dst, 0);
		} else {
			v128.store(dst, zero);
			v128.store(dst, zero, 16);
		}
		let target = dst + acByteOff;
		cursor = blockStart + blockShorts;
		let ones = 1;
		let large = 0;
		while (sigMask != 0) {
			const pos = 31 - <i32>clz<u32>(sigMask);
			sigMask ^= (<u32>1) << pos;
			const ctx1Idx = levelBaseIdx + (large > 0 ? 0 : ones);
			let ctx = contexts + ctx1Idx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) {
				if (ones < 4) ones++;
				const hr = <u64>r23 << 31;
				const sign = v >= hr;
				v = select<u64>(v - hr, v, sign) << 1;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				store<u16>(rp, <u16>(ctx1Idx | (1 << 10) | (<u32>sign << 11)));
				rp += 2;
				store<i16>(target + (pos << 1), sign ? -1 : 1);
				continue;
			}
			store<u16>(rp, <u16>(ctx1Idx | (1 << 9)));
			rp += 2;
			const ctx2Idx = levelBaseIdx + 5 + min(large, maxLarge);
			ctx = contexts + ctx2Idx;
			large++;
			let absVal = 2;
			state = load<u8>(ctx);
			while (absVal < 15) {
				t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
				lps23 = t & 0x7f800000;
				rmps23 = r23 - lps23;
				sc = <u64>rmps23 << 32;
				isLps = v >= sc;
				v = select<u64>(v - sc, v, isLps);
				r23 = select<u32>(lps23, rmps23, isLps);
				const bin = (state ^ <u32>isLps) & 1;
				state = select<u32>(t >>> 8, t, isLps) & 0xff;
				sh = clz<u32>(r23);
				r23 <<= sh;
				v <<= <u64>sh;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				if (bin == 0) break;
				store<u16>(rp, <u16>(ctx2Idx | (1 << 9)));
				rp += 2;
				absVal++;
			}
			store<u8>(ctx, <u8>state);
			let signInt: i32;
			if (absVal == 15) {
				val = v;
				range23 = r23;
				position = at;
				replayCount = <i32>((rp - replayEntries) >> 1);
				absVal += decodeExpGolombLogSign(0);
				ensureReplay(512);
				target = p.coefs + (<usize>blockStart << 1) + acByteOff;
				v = val;
				at = position;
				rp = replayEntries + (<usize>replayCount << 1);
				rpLimit = replayEntries + (<usize>(replayCap - 512) << 1);
				signInt = lastSign;
			} else {
				const hr = <u64>r23 << 31;
				const sign = v >= hr;
				v = select<u64>(v - hr, v, sign) << 1;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				store<u16>(rp, <u16>(ctx2Idx | (1 << 10) | (<u32>sign << 11)));
				rp += 2;
				signInt = <i32>sign;
			}
			const signMask = -signInt;
			store<i16>(target + (pos << 1), <i16>((absVal ^ signMask) - signMask));
		}
	}
	p.coefEnd = cursor;
	replayCount = <i32>((rp - replayEntries) >> 1);
	val = v;
	range23 = r23;
	position = at;
	leftBlocks = left;
	topBlocks = top;
	return coded;
}

/** Decode 8x8 luma residual blocks (cat == CAT_LUMA_8X8). No coded_block_flag. */
export function decodeBlocks8x8(
	p: Picture,
	blocks: i32,
	counts: usize,
	storeLevels: bool,
	doLog: bool
): void {
	let v = val;
	let r23 = range23;
	let at = position;
	let cursor = storeLevels ? p.coefEnd : 0;
	const significant = CTX_SIGNIFICANT + (5 << 7);
	const last = CTX_LAST + (5 << 7);
	const levelBaseIdx = load<i32>(CTX_LEVEL + (5 << 2));
	const zero = i64x2.splat(0);
	if (doLog) ensureReplay(2048);
	let rp = doLog ? replayEntries + (<usize>replayCount << 1) : 0;
	let rpLimit = doLog ? replayEntries + (<usize>(replayCap - 2048) << 1) : 0;
	for (; blocks != 0; blocks &= blocks - 1) {
		if (doLog && rp >= rpLimit) {
			replayCount = <i32>((rp - replayEntries) >> 1);
			ensureReplay(2048);
			rp = replayEntries + (<usize>replayCount << 1);
			rpLimit = replayEntries + (<usize>(replayCap - 2048) << 1);
		}
		const blk = ctz(blocks);
		let sigMask: u64 = 0;
		let i = 0;
		for (; i < 63; i++) {
			let ctxIdx = <i32>load<u16>(significant + (i << 1));
			let ctx = contexts + ctxIdx;
			let state = <u32>load<u8>(ctx);
			let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			let lps23 = t & 0x7f800000;
			let rmps23 = r23 - lps23;
			let sc = <u64>rmps23 << 32;
			let isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			let sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const sigBin = (state ^ <u32>isLps) & 1;
			if (doLog) {
				store<u16>(rp, <u16>(ctxIdx | (sigBin << 9)));
				rp += 2;
			}
			if (sigBin == 0) continue;
			sigMask |= (<u64>1) << i;

			ctxIdx = <i32>load<u16>(last + (i << 1));
			ctx = contexts + ctxIdx;
			state = load<u8>(ctx);
			t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			lps23 = t & 0x7f800000;
			rmps23 = r23 - lps23;
			sc = <u64>rmps23 << 32;
			isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			const lastBin = (state ^ <u32>isLps) & 1;
			if (doLog) {
				store<u16>(rp, <u16>(ctxIdx | (lastBin << 9)));
				rp += 2;
			}
			if (lastBin == 1) break;
		}
		if (i == 63) sigMask |= (<u64>1) << 63;
		let rem = <i32>popcnt<u64>(sigMask);
		store<u8>(counts + blk, <u8>rem);

		const blockStart = cursor;
		let target: usize = 0;
		if (storeLevels) {
			target = p.coefs + (<usize>blockStart << 1);
			v128.store(target, zero);
			v128.store(target, zero, 16);
			v128.store(target, zero, 32);
			v128.store(target, zero, 48);
			v128.store(target, zero, 64);
			v128.store(target, zero, 80);
			v128.store(target, zero, 96);
			v128.store(target, zero, 112);
			cursor = blockStart + 64;
		}
		let ones = 1;
		let large = 0;
		while (rem-- > 0) {
			let pos = 0;
			if (storeLevels) {
				pos = 63 - <i32>clz<u64>(sigMask);
				sigMask ^= (<u64>1) << pos;
			}
			const ctx1Idx = levelBaseIdx + (large > 0 ? 0 : ones);
			let ctx = contexts + ctx1Idx;
			let state = <u32>load<u8>(ctx);
			let t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
			let lps23 = t & 0x7f800000;
			let rmps23 = r23 - lps23;
			let sc = <u64>rmps23 << 32;
			let isLps = v >= sc;
			v = select<u64>(v - sc, v, isLps);
			r23 = select<u32>(lps23, rmps23, isLps);
			store<u8>(ctx, <u8>select<u32>(t >>> 8, t, isLps));
			let sh = clz<u32>(r23);
			r23 <<= sh;
			v <<= <u64>sh;
			if (<u32>v == 0) {
				const rsh = ctz<u64>(v) - 32;
				v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
				at += 4;
			}
			if (((state ^ <u32>isLps) & 1) == 0) {
				if (ones < 4) ones++;
				const hr = <u64>r23 << 31;
				const sign = v >= hr;
				v = select<u64>(v - hr, v, sign) << 1;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				if (doLog) {
					store<u16>(rp, <u16>(ctx1Idx | (1 << 10) | (<u32>sign << 11)));
					rp += 2;
				}
				if (storeLevels) store<i16>(target + (pos << 1), sign ? -1 : 1);
				continue;
			}
			if (doLog) {
				store<u16>(rp, <u16>(ctx1Idx | (1 << 9)));
				rp += 2;
			}
			const ctx2Idx = levelBaseIdx + 5 + min(large, 4);
			ctx = contexts + ctx2Idx;
			large++;
			let absVal = 2;
			state = load<u8>(ctx);
			while (absVal < 15) {
				t = load<u32>(DECODE_TABLE + (((state << 2) + (r23 >>> 29)) << 2));
				lps23 = t & 0x7f800000;
				rmps23 = r23 - lps23;
				sc = <u64>rmps23 << 32;
				isLps = v >= sc;
				v = select<u64>(v - sc, v, isLps);
				r23 = select<u32>(lps23, rmps23, isLps);
				const bin = (state ^ <u32>isLps) & 1;
				state = select<u32>(t >>> 8, t, isLps) & 0xff;
				sh = clz<u32>(r23);
				r23 <<= sh;
				v <<= <u64>sh;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				if (bin == 0) break;
				if (doLog) {
					store<u16>(rp, <u16>(ctx2Idx | (1 << 9)));
					rp += 2;
				}
				absVal++;
			}
			store<u8>(ctx, <u8>state);
			let signInt: i32;
			if (absVal == 15) {
				val = v;
				range23 = r23;
				position = at;
				if (doLog) {
					replayCount = <i32>((rp - replayEntries) >> 1);
					absVal += decodeExpGolombLogSign(0);
					ensureReplay(2048);
					if (storeLevels) target = p.coefs + (<usize>blockStart << 1);
					v = val;
					at = position;
					rp = replayEntries + (<usize>replayCount << 1);
					rpLimit = replayEntries + (<usize>(replayCap - 2048) << 1);
					signInt = lastSign;
				} else {
					absVal += decodeExpGolomb(0);
					v = val;
					at = position;
					const hr = <u64>r23 << 31;
					const sign = v >= hr;
					v = select<u64>(v - hr, v, sign) << 1;
					if (<u32>v == 0) {
						const rsh = ctz<u64>(v) - 32;
						v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
						at += 4;
					}
					signInt = <i32>sign;
				}
			} else {
				const hr = <u64>r23 << 31;
				const sign = v >= hr;
				v = select<u64>(v - hr, v, sign) << 1;
				if (<u32>v == 0) {
					const rsh = ctz<u64>(v) - 32;
					v = (v & (v - 1)) | (((<u64>bswap<u32>(load<u32>(at)) << 1) | 1) << rsh);
					at += 4;
				}
				if (doLog) {
					store<u16>(rp, <u16>(ctx2Idx | (1 << 10) | (<u32>sign << 11)));
					rp += 2;
				}
				signInt = <i32>sign;
			}
			if (storeLevels) {
				const signMask = -signInt;
				store<i16>(target + (pos << 1), <i16>((absVal ^ signMask) - signMask));
			}
		}
	}
	if (storeLevels) p.coefEnd = cursor;
	if (doLog) replayCount = <i32>((rp - replayEntries) >> 1);
	val = v;
	range23 = r23;
	position = at;
}
