/**
 * Memory shared with TypeScript. `../memory.ts` writes these structures; keep the fields in step.
 * All pointers are byte offsets.
 */

@unmanaged
export class Picture {
	mbWidth: i32;
	mbHeight: i32;
	mbCount: i32;
	kind: usize;
	slice: usize;
	sub: usize;
	ref: usize;
	mv: usize;
	intraMode: usize;
	intra16Mode: usize;
	intraChromaMode: usize;
	transform8x8: usize;
	cbp: usize;
	qp: usize;
	nonZero: usize;
	coefStart: usize;
	coefs: usize;
	/** In levels, not bytes. */
	coefCapacity: i32;
	coefEnd: i32;
	ref1: usize;
	mv1: usize;
	predFlag: usize;
	directFlag: usize;
}

@unmanaged
export class Planes {
	/** Also the luma stride. */
	width: i32;
	height: i32;
	y: usize;
	u: usize;
	v: usize;
}

/** `SliceCheckpoints` of slice-parser.ts, one element per entry. */
@unmanaged
export class Checkpoints {
	mb: usize;
	slice: usize;
	position: usize;
	range: usize;
	offset: usize;
	contexts: usize;
}

/** `ReplayLog` of slice-parser.ts: packed CABAC bins for replaying unchanged macroblocks. */
@unmanaged
export class Replay {
	from: i32;
	count: i32;
	capacity: i32;
	entries: usize;
	mbOffset: usize;
	mbMeta: usize;
	mbSlice: usize;
	wantGrow: i32;
}

/** One slice header, as far as reconstruction and the filter need it. */
@unmanaged
export class Slice {
	disableDeblocking: i32;
	alphaOffset: i32;
	betaOffset: i32;
	_reserved: i32;
}

/** Picture parameters used by every stage. */
@unmanaged
export class Parameters {
	chromaQpOffset: i32;
	secondChromaQpOffset: i32;
	constrainedIntraPred: i32;
	transform8x8Mode: i32;
}

export const SLICES = 256;
export const SLICE_REFS = 32;

export const parameters = changetype<Parameters>(memory.data(16, 16));
/** `Slice` by slice index. */
export const slices: usize = memory.data(SLICES * 16, 16);
/** By slice * SLICE_REFS + reference index: the `Planes` of each reference picture. */
export const references: usize = memory.data(SLICES * SLICE_REFS * 4, 16);
/** As `references`, but a number that is the same for the same picture. */
export const identities: usize = memory.data(SLICES * SLICE_REFS, 16);
/** By slice * SLICE_REFS + reference index: the `Planes` of each L1 reference picture. */
export const referencesL1: usize = memory.data(SLICES * SLICE_REFS * 4, 16);
/** As `referencesL1`, picture identity per L1 reference entry. */
export const identitiesL1: usize = memory.data(SLICES * SLICE_REFS, 16);
/** Slice type per slice index: 0 = P, 1 = B, 2 = I. */
export const sliceTypes: usize = memory.data(SLICES, 16);
/** Implicit bipred L0 weight `w0` (`i16`, default 32, `w1 = 64 - w0`) by `(slice * 16 + r0) * 16 + r1`. */
export const bipredWeights: usize = memory.data(SLICES * 16 * 16 * 2, 16);

export const PRED_L0 = 1;
export const PRED_L1 = 2;
export const PRED_BI = 3;

export const P_SKIP = 0;
export const P_16X16 = 1;
export const P_16X8 = 2;
export const P_8X16 = 3;
export const P_8X8 = 4;
export const I_4X4 = 5;
export const I_8X8 = 6;
export const I_16X16 = 7;
export const I_PCM = 8;

export const SUB_8X8 = 0;
export const SUB_8X4 = 1;
export const SUB_4X8 = 2;
export const SUB_4X4 = 3;

export const COEF_LUMA_DC = 256;
export const COEF_CB_DC = 272;
export const COEF_CR_DC = 276;
export const COEF_CHROMA_AC = 280;
export const COEFS_PER_MB = 408;

export const NZ_CB = 16;
export const NZ_LUMA_DC = 24;
export const NZ_CB_DC = 25;
export const NZ_PER_MB = 27;

const BLK_TO_RAS_DATA: usize = memory.data<u8>([0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15]);
// @ts-ignore: decorator
@inline
export function blkToRas(blk: i32): i32 {
	return load<u8>(BLK_TO_RAS_DATA + blk);
}

/** QPC for each qPI (table 8-15). */
const CHROMA_QP: usize = memory.data<u8>([
	0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
	27, 28, 29, 29, 30, 31, 32, 32, 33, 34, 34, 35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39
]);

export function chromaQp(lumaQp: i32, offset: i32): i32 {
	return load<u8>(CHROMA_QP + min(max(lumaQp + offset, 0), 51));
}

/**
 * Compute per-MB 4-bit `colZeroFlag` masks (H.264 8.4.1.2.2 with `direct_8x8_inference_flag = 1`)
 * from a decoded reference picture. Bit `b8` (0..3) is 1 when its colocated outer corner has
 * `refIdx == 0` and `|mvx| <= 1 && |mvy| <= 1`.
 */
export function computeColZero(p: Picture, out: usize): void {
	const n = p.mbCount;
	for (let mb = 0; mb < n; mb++) {
		const kind = <i32>load<u8>(p.kind + mb);
		if (kind >= I_4X4) {
			store<u8>(out + mb, 0);
			continue;
		}
		let mask = 0;
		const r0Base = p.ref + (mb << 2);
		const r1Base = p.ref1 + (mb << 2);
		const mv0Base = p.mv + (mb << 6);
		const mv1Base = p.mv1 + (mb << 6);
		for (let b8 = 0; b8 < 4; b8++) {
			const ras = (b8 & 1) * 3 + (b8 >> 1) * 12;
			const r0 = <i32>load<i8>(r0Base + b8);
			if (r0 >= 0) {
				if (r0 == 0) {
					const at = mv0Base + (ras << 2);
					const x = <i32>load<i16>(at);
					const y = <i32>load<i16>(at, 2);
					if (x >= -1 && x <= 1 && y >= -1 && y <= 1) mask |= 1 << b8;
				}
			} else if (<i32>load<i8>(r1Base + b8) == 0) {
				const at = mv1Base + (ras << 2);
				const x = <i32>load<i16>(at);
				const y = <i32>load<i16>(at, 2);
				if (x >= -1 && x <= 1 && y >= -1 && y <= 1) mask |= 1 << b8;
			}
		}
		store<u8>(out + mb, mask);
	}
}
