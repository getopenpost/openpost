/**
 * The parsed form of one coded H.264 picture, shared by the parser, writer, reconstruction and
 * overlay encoder. Structure of arrays, reused between pictures, so a frame allocates nothing.
 *
 * Pictures and planes live in the WebAssembly kernel's memory, which is not garbage collected: keep
 * them for the next picture, or call `release` and `releasePlanes` when they are not needed.
 *
 * Supported: progressive, 4:2:0, 8 bit, I and P slices, one slice group. Everything else is
 * refused by `unsupportedStream` before a splice is planned, and is rendered instead.
 *
 * Block numbering. `blk` is the H.264 decoding order of 4x4 luma blocks (6.4.3): 0..3 is the top
 * left 8x8, 4..7 the top right, and so on. `ras` is x4 + 4 * y4 inside the macroblock.
 */
import {
	allocate,
	bytesAt,
	grow,
	isShared,
	release,
	shortsAt,
	signedBytesAt,
	trim,
	wordsAt
} from './kernel/memory.ts';

/** Values of `kind`. Plain constants, because these are read in the hottest loops. */
export const P_SKIP = 0;
export const P_16X16 = 1;
export const P_16X8 = 2;
export const P_8X16 = 3;
export const P_8X8 = 4;
export const I_4X4 = 5;
export const I_8X8 = 6;
export const I_16X16 = 7;
export const I_PCM = 8;

export const isIntra = (kind: number): boolean => kind >= I_4X4;

/** Values of `sub`: how one 8x8 of a P_8X8 macroblock is split. */
export const SUB_8X8 = 0;
export const SUB_8X4 = 1;
export const SUB_4X8 = 2;
export const SUB_4X4 = 3;

/** Values of `predFlag` per 8x8 block: bit 0 = L0, bit 1 = L1. */
export const PRED_L0 = 1;
export const PRED_L1 = 2;
export const PRED_BI = 3;

/**
 * Layout of one macroblock's coefficients in `coefs`, all in scan (parsing) order, unscaled.
 * An I_PCM macroblock stores its 384 samples (Y, Cb, Cr raster) from offset 0 instead.
 */
export const COEF_LUMA = 0; // blk * 16 + scan position. I16x16 AC uses positions 1..15. An 8x8
// transform block b8 uses the 64 positions from b8 * 64.
export const COEF_LUMA_DC = 256; // I16x16 DC, 16 levels in 4x4 scan order
export const COEF_CB_DC = 272; // 4 levels
export const COEF_CR_DC = 276; // 4 levels
export const COEF_CHROMA_AC = 280; // (plane * 4 + chroma blk) * 16 + position 1..15
export const COEFS_PER_MB = 408;

/** Layout of `nonZero`: levels coded per block, 0 when the block is not coded. */
export const NZ_LUMA = 0; // blk 0..15. An 8x8 transform block writes its count to all four.
export const NZ_CB = 16; // chroma blk 0..3
export const NZ_CR = 20;
export const NZ_LUMA_DC = 24;
export const NZ_CB_DC = 25;
export const NZ_CR_DC = 26;
export const NZ_PER_MB = 27;

/** `ras` of each `blk`, and the reverse (the mapping is its own inverse). */
export const BLK_TO_RAS = new Uint8Array([0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15]);

const HEADER_BYTES = 128;
const EMPTY_SHORTS = new Int16Array(0);
/** Bytes per macroblock of everything but the levels. */
const FIELD_BYTES = 2 * 32 + 2 * 32 + 4 + 4 + 4 + NZ_PER_MB + 16 + 4 + 4 + 8 + 1;
/** Places in the picture's header. */
const COEFS = 16;
const COEF_CAPACITY = 17;
const COEF_END = 18;

/**
 * Packed level layout per macroblock in `coefs`:
 * - `I_PCM`: 384 samples (256 Y, 64 Cb, 64 Cr).
 * - Other coded macroblocks: only blocks with `nonZero > 0`, in H.264 parse order:
 *   luma DC (16, I_16X16), luma AC/4x4 (16 each) or 8x8 (64 each), Cb DC (4), Cr DC (4),
 *   Cb AC (16 each), Cr AC (16 each).
 */

export class PictureSyntax {
	readonly mbCount: number;
	readonly kind: Uint8Array;
	/** Index into the picture's slices. */
	readonly slice: Uint8Array;
	/** SUB_ value per 8x8, P_8X8 only. */
	readonly sub: Uint8Array;
	/** Reference index per 8x8 (0..3 raster); -1 for intra. P_SKIP has 0. */
	readonly ref: Int8Array;
	/** L1 reference index per 8x8 (0..3 raster); -1 when L1 is unused or intra. */
	readonly ref1: Int8Array;
	/** Absolute vectors in quarter samples: (mb * 16 + ras) * 2 is x, + 1 is y. 0 for intra. */
	readonly mv: Int16Array;
	/** L1 absolute vectors in quarter samples: (mb * 16 + ras) * 2 is x, + 1 is y. */
	readonly mv1: Int16Array;
	/** Prediction direction per 8x8: 0 intra, 1 L0, 2 L1, 3 Bi. */
	readonly predFlag: Uint8Array;
	/** Direct mode bitmask per macroblock: bits 0..3 per 8x8 block, bit 4 for B_Skip/B_Direct_16x16. */
	readonly directFlag: Uint8Array;
	/** Resolved Intra4x4PredMode or Intra8x8PredMode (filled into its four entries) per `ras`. */
	readonly intraMode: Uint8Array;
	readonly intra16Mode: Uint8Array;
	readonly intraChromaMode: Uint8Array;
	/** transform_size_8x8_flag. */
	readonly transform8x8: Uint8Array;
	/** Bits 0..3 luma 8x8 blocks, bits 4..5 the chroma value 0..2. I16x16 luma is 0 or 15. */
	readonly cbp: Uint8Array;
	/** QPY of the macroblock. Without a coded delta it equals the previous macroblock's. */
	readonly qp: Int8Array;
	readonly nonZero: Uint8Array;
	/** Start of the macroblock's levels in `coefs`, or -1 when it has none. */
	readonly coefStart: Int32Array;
	/** Grows on demand; read it again after `allocateCoefs`. */
	coefs: Int16Array;
	/** Where the kernel finds this picture: a `Picture` of kernel/assembly/layout.as. */
	readonly address: number;
	private readonly header: Int32Array;
	private readonly bytes: number;

	constructor(
		readonly mbWidth: number,
		readonly mbHeight: number,
		initialCoefSlots = 64
	) {
		const n = mbWidth * mbHeight;
		this.mbCount = n;
		this.bytes = HEADER_BYTES + n * FIELD_BYTES;
		this.address = allocate(this.bytes);
		let at = this.address + HEADER_BYTES;
		const take = (bytes: number): number => {
			const start = at;
			at += bytes;
			return start;
		};
		// The fields with wider elements come first, which keeps them aligned.
		const coefStart = take(n * 4);
		const mv = take(n * 64);
		const mv1 = take(n * 64);
		const nonZero = take(n * NZ_PER_MB);
		const intraMode = take(n * 16);
		const sub = take(n * 4);
		const ref = take(n * 4);
		const ref1 = take(n * 4);
		const predFlag = take(n * 4);
		const kind = take(n);
		const slice = take(n);
		const intra16Mode = take(n);
		const intraChromaMode = take(n);
		const transform8x8 = take(n);
		const cbp = take(n);
		const qp = take(n);
		const directFlag = take(n);
		const capacity = initialCoefSlots > 0 ? COEFS_PER_MB * Math.min(initialCoefSlots, n) : 0;
		const coefs = capacity > 0 ? allocate(capacity * 2, false) : 0;
		this.header = wordsAt(this.address, HEADER_BYTES / 4);
		// prettier-ignore
		this.header.set([
			mbWidth, mbHeight, n, kind, slice, sub, ref, mv, intraMode, intra16Mode, intraChromaMode,
			transform8x8, cbp, qp, nonZero, coefStart, coefs, capacity, 0, ref1, mv1, predFlag, directFlag
		]);
		this.kind = bytesAt(kind, n);
		this.slice = bytesAt(slice, n);
		this.sub = bytesAt(sub, n * 4);
		this.ref = signedBytesAt(ref, n * 4);
		this.ref1 = signedBytesAt(ref1, n * 4).fill(-1);
		this.mv = shortsAt(mv, n * 32);
		this.mv1 = shortsAt(mv1, n * 32);
		this.predFlag = bytesAt(predFlag, n * 4);
		this.directFlag = bytesAt(directFlag, n);
		this.intraMode = bytesAt(intraMode, n * 16);
		this.intra16Mode = bytesAt(intra16Mode, n);
		this.intraChromaMode = bytesAt(intraChromaMode, n);
		this.transform8x8 = bytesAt(transform8x8, n);
		this.cbp = bytesAt(cbp, n);
		this.qp = signedBytesAt(qp, n);
		this.nonZero = bytesAt(nonZero, n * NZ_PER_MB);
		this.coefStart = wordsAt(coefStart, n);
		this.coefs = capacity > 0 ? shortsAt(coefs, capacity) : EMPTY_SHORTS;
	}

	/** Forget the previous picture's levels. The per-macroblock fields are always overwritten. */
	reset(): void {
		this.header[COEF_END] = 0;
	}

	/** Reserve `count` zeroed levels for a macroblock and set its `coefStart`. */
	allocateCoefs(mb: number, count = COEFS_PER_MB): number {
		const start = this.header[COEF_END]!;
		const end = start + count;
		if (end > this.coefs.length) this.reserveCoefLevels(end);
		this.header[COEF_END] = end;
		if (count > 0) this.coefs.fill(0, start, end);
		this.coefStart[mb] = start;
		return start;
	}

	/** Pack a macroblock's flat 408-level layout into compact storage using its `nonZero` counts. */
	packCoefs(mb: number, flat: ArrayLike<number>): void {
		const kind = this.kind[mb]!;
		if (kind === I_PCM) {
			const start = this.allocateCoefs(mb, 384);
			for (let i = 0; i < 384; i++) this.coefs[start + i] = flat[i]!;
			return;
		}
		const nzBase = mb * NZ_PER_MB;
		const wide = this.transform8x8[mb]! !== 0;
		const start = this.header[COEF_END]!;
		if (start + COEFS_PER_MB > this.coefs.length) this.reserveCoefLevels(start + COEFS_PER_MB);
		let dst = start;
		const copy = (from: number, len: number) => {
			for (let i = 0; i < len; i++) this.coefs[dst + i] = flat[from + i]!;
			dst += len;
		};
		if (kind === I_16X16) {
			if (this.nonZero[nzBase + NZ_LUMA_DC]! !== 0) copy(COEF_LUMA_DC, 16);
			for (let blk = 0; blk < 16; blk++) {
				if (this.nonZero[nzBase + blk]! !== 0) copy(blk * 16, 16);
			}
		} else if (wide) {
			for (let b8 = 0; b8 < 4; b8++) {
				if (this.nonZero[nzBase + b8 * 4]! !== 0) copy(b8 * 64, 64);
			}
		} else {
			for (let blk = 0; blk < 16; blk++) {
				if (this.nonZero[nzBase + blk]! !== 0) copy(blk * 16, 16);
			}
		}
		if (this.nonZero[nzBase + NZ_CB_DC]! !== 0) copy(COEF_CB_DC, 4);
		if (this.nonZero[nzBase + NZ_CR_DC]! !== 0) copy(COEF_CR_DC, 4);
		for (let idx = 0; idx < 8; idx++) {
			if (this.nonZero[nzBase + NZ_CB + idx]! !== 0) copy(COEF_CHROMA_AC + idx * 16, 16);
		}
		this.coefStart[mb] = start;
		this.header[COEF_END] = dst;
	}

	/** Unpack a macroblock's compact levels into the canonical 408-level layout, or null. */
	unpackCoefs(mb: number): Int16Array | null {
		const start = this.coefStart[mb]!;
		if (start < 0) return null;
		const out = new Int16Array(COEFS_PER_MB);
		const kind = this.kind[mb]!;
		if (kind === I_PCM) {
			out.set(this.coefs.subarray(start, start + 384), 0);
			return out;
		}
		const nzBase = mb * NZ_PER_MB;
		const wide = this.transform8x8[mb]! !== 0;
		let src = start;
		const read = (to: number, len: number) => {
			out.set(this.coefs.subarray(src, src + len), to);
			src += len;
		};
		if (kind === I_16X16) {
			if (this.nonZero[nzBase + NZ_LUMA_DC]! !== 0) read(COEF_LUMA_DC, 16);
			for (let blk = 0; blk < 16; blk++) {
				if (this.nonZero[nzBase + blk]! !== 0) read(blk * 16, 16);
			}
		} else if (wide) {
			for (let b8 = 0; b8 < 4; b8++) {
				if (this.nonZero[nzBase + b8 * 4]! !== 0) read(b8 * 64, 64);
			}
		} else {
			for (let blk = 0; blk < 16; blk++) {
				if (this.nonZero[nzBase + blk]! !== 0) read(blk * 16, 16);
			}
		}
		if (this.nonZero[nzBase + NZ_CB_DC]! !== 0) read(COEF_CB_DC, 4);
		if (this.nonZero[nzBase + NZ_CR_DC]! !== 0) read(COEF_CR_DC, 4);
		for (let idx = 0; idx < 8; idx++) {
			if (this.nonZero[nzBase + NZ_CB + idx]! !== 0) read(COEF_CHROMA_AC + idx * 16, 16);
		}
		return out;
	}

	/** Ensure room for at least `levels` packed `i16` values, growing in place when possible. */
	reserveCoefLevels(levels: number): void {
		const wanted = Math.ceil(Math.max(1, levels) / 32) * 32;
		if (wanted <= this.coefs.length) return;
		const old = this.coefs;
		const usedBytes = Math.min(old.byteLength, this.header[COEF_END]! * 2);
		const address =
			old.byteLength > 0
				? grow(old.byteOffset, old.byteLength, wanted * 2, usedBytes, false)
				: allocate(wanted * 2, false);
		this.coefs = shortsAt(address, wanted);
		this.header[COEFS] = address;
		this.header[COEF_CAPACITY] = wanted;
	}

	/** Trim unused level storage in place back to the allocator, keeping optional `headroom` levels. */
	trimCoefs(headroom = 0): void {
		const old = this.coefs;
		if (old.byteLength === 0) return;
		const used = this.header[COEF_END]! + headroom;
		if (used <= 0) {
			this.releaseCoefs();
			return;
		}
		const wanted = Math.ceil(used / 32) * 32;
		if (wanted >= old.length) return;
		trim(old.byteOffset, old.byteLength, wanted * 2);
		this.coefs = shortsAt(old.byteOffset, wanted);
		this.header[COEF_CAPACITY] = wanted;
	}

	/** Give back the level buffer while keeping per-macroblock metadata intact. */
	releaseCoefs(): void {
		const old = this.coefs;
		if (old.byteLength > 0) release(old.byteOffset, old.byteLength);
		this.coefs = EMPTY_SHORTS;
		this.header[COEFS] = 0;
		this.header[COEF_CAPACITY] = 0;
		this.header[COEF_END] = 0;
	}

	/** Grow the room for levels. The kernel calls this too, through the parser. */
	growCoefs(): void {
		const old = this.coefs;
		const used = this.header[COEF_END]!;
		const minNeeded = used + COEFS_PER_MB;
		let nextLength =
			old.length === 0
				? Math.max(COEFS_PER_MB * 4, minNeeded)
				: old.length < 65536
					? old.length * 2
					: old.length + (old.length >> 1);
		if (nextLength < minNeeded) nextLength = minNeeded;
		nextLength = Math.ceil(nextLength / 32) * 32;
		const usedBytes = Math.min(old.byteLength, used * 2);
		const address =
			old.byteLength > 0
				? grow(old.byteOffset, old.byteLength, nextLength * 2, usedBytes, false)
				: allocate(nextLength * 2, false);
		this.coefs = shortsAt(address, nextLength);
		this.header[COEFS] = address;
		this.header[COEF_CAPACITY] = nextLength;
	}

	/** Total kernel bytes held by this picture. */
	get byteLength(): number {
		return this.bytes + this.coefs.byteLength;
	}

	/** Give the memory back. The picture must not be used afterwards. */
	release(): void {
		this.releaseCoefs();
		release(this.address, this.bytes);
	}
}

/** One 4:2:0 picture at coded size (a multiple of 16), without padding. Chroma stride is half. */
export interface Planes {
	/** Coded luma width, also the luma stride. */
	width: number;
	height: number;
	y: Uint8Array;
	u: Uint8Array;
	v: Uint8Array;
}

const PLANES_HEADER = 64;
/** Where the kernel finds each picture's planes: a `Planes` of kernel/assembly/layout.as. */
const planeAddresses = new WeakMap<Planes, number>();

export function createPlanes(mbWidth: number, mbHeight: number): Planes {
	const luma = mbWidth * mbHeight * 256;
	const address = allocate(PLANES_HEADER + luma * 1.5);
	const y = address + PLANES_HEADER;
	const planes = {
		width: mbWidth * 16,
		height: mbHeight * 16,
		y: bytesAt(y, luma),
		u: bytesAt(y + luma, luma / 4),
		v: bytesAt(y + luma * 1.25, luma / 4)
	};
	describePlanes(planes, address);
	return planes;
}

function describePlanes(planes: Planes, address: number): void {
	const { width, height, y, u, v } = planes;
	wordsAt(address, 5).set([width, height, y.byteOffset, u.byteOffset, v.byteOffset]);
	planeAddresses.set(planes, address);
}

/** The kernel's address of planes that `createPlanes` made, or that show parts of such planes. */
export function planesAddress(planes: Planes): number {
	const known = planeAddresses.get(planes);
	if (known !== undefined) return known;
	if (!isShared(planes.y) || !isShared(planes.u) || !isShared(planes.v)) {
		throw new Error('Planes must come from createPlanes');
	}
	const address = allocate(PLANES_HEADER);
	describePlanes(planes, address);
	return address;
}

/** Give the memory of `createPlanes` back. The planes must not be used afterwards. */
export function releasePlanes(planes: Planes): void {
	const address = planeAddresses.get(planes);
	if (address === undefined) return;
	planeAddresses.delete(planes);
	release(address, PLANES_HEADER + planes.y.length * 1.5);
}
