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
