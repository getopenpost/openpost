/**
 * Full-color H.264 transcoder for graded clips, supporting two tiers:
 *
 * 1. Affine fast path (`affine-fast`): re-encodes only the IDR picture with the exact graded
 *    pixels in WASM SIMD, then copies every P and B slice bit for bit under a High-profile PPS
 *    whose flat scaling weights `[wY, wU, wV]` scale residuals by `(aY, aU, aV)`. P slices whose
 *    first macroblock is Intra (where `avail == 0` predicts constant 128) are detected in ~1 us
 *    and have only their first-MB DC shifted via CABAC replay. Explicit weighted-prediction
 *    offsets are updated in the slice header. When an IDR has heavy clipping, that GOP falls
 *    back to the closed-loop tier automatically.
 *
 * 2. Closed-loop full-color path (`closed-loop`): decodes source frames, applies the exact
 *    65x65x65 limited-range BT.709 YCbCr LUT in WASM, blends any overlays on top, and codes Y,
 *    Cb and Cr residuals in WASM SIMD reusing the source's partitions, references, MVs and intra
 *    modes. Used for non-affine looks (curves, 3D LUTs, sepia, hue shift, strong wheels),
 *    clipping GOPs, and graded clips with patches on top.
 */

import {
	blendPicturePatch,
	type PicturePatch,
	type PlanarPicture
} from '../../media/planar-picture';
import {
	buildColorLut65,
	buildYuvToRgbMatrixParams,
	COLOR_LUT_UV_BYTES,
	COLOR_LUT_Y_BYTES,
	type ColorGradeSpec,
	type DiagonalAffine
} from './affine-grade.ts';
import type { ToneMap } from './tone-map.ts';
import { nalType, packetNals, unescapeNal } from './bits.ts';
import { deblockPicture } from './deblock.ts';
import type { SplicePicture } from './gop-splicer.ts';
import { kernel, setGrowth } from './kernel/kernel.ts';
import {
	allocate,
	bytesAt,
	heap,
	release,
	releaseScratchIfIdle,
	scratchBlock,
	wordsAt
} from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import { unsupportedEdit } from './parameter-sets.ts';
import { coverMacroblocks } from './patch-cover.ts';
import {
	COEF_CB_DC,
	COEF_CR_DC,
	COEF_LUMA_DC,
	COEFS_PER_MB,
	createPlanes,
	I_16X16,
	I_4X4,
	I_8X8,
	I_PCM,
	NZ_CB_DC,
	NZ_CR_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_SKIP,
	PictureSyntax,
	planesAddress,
	releasePlanes,
	type Planes
} from './picture.ts';
import { reconstructSamples } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { hasActivePredWeights, parseSliceHeader, slicePpsId } from './slice-header.ts';
import { parseSliceData, ReplayLog } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import type { DecodedSmartHead } from './smart-head.ts';
import { StreamJoinError, type JoinState, type StreamJoiner } from './stream-joiner.ts';
import type {
	PictureParameters,
	PredWeightEntry,
	PredWeightTable,
	SequenceParameters,
	SliceHeader
} from './stream-types.ts';

/** Max weighted fraction of IDR samples deviating > MISMATCH_THRESHOLD before closed-loop fallback. */
const MAX_IDR_MISMATCH_FRACTION = 0.035;
const MISMATCH_THRESHOLD = 5;

const RC_HIGH_RATIO = 0.92;
const RC_LOW_RATIO = 0.72;
const RC_MIN_ADJ = -4;
const RC_MAX_ADJ = 6;

/** Table 8-15 chroma QP mapping (qPI 0..51). */
const CHROMA_QP_TABLE = new Uint8Array([
	0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
	27, 28, 29, 29, 30, 31, 32, 32, 33, 34, 34, 35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39
]);

const NORM_4X4_DC = new Uint8Array([10, 11, 13, 14, 16, 18]);
const NORM_8X8_DC = new Uint8Array([20, 22, 26, 28, 32, 36]);

function chromaQpOf(lumaQp: number, offset: number): number {
	const idx = Math.max(0, Math.min(51, lumaQp + offset));
	return CHROMA_QP_TABLE[idx]!;
}

/**
 * Transform explicit weighted-prediction offsets into the affine-graded space `out = a*in + c`
 * (`c = b - 128*a`). Returns null if any offset overflows H.264's signed 8-bit `[-128, 127]` range.
 */
export function transformPredWeightTable(
	table: PredWeightTable,
	affine: DiagonalAffine
): PredWeightTable | null {
	const lumaUnit = 1 << table.lumaLog2WeightDenom;
	const chromaUnit = 1 << table.chromaLog2WeightDenom;
	const cY = affine.bY - 128 * affine.aY;
	// H.264 Eq. (8-225) centers chroma weighted prediction at 128: predC = (w/D)*(p-128) + o + 128.
	const dU = affine.bU - 128;
	const dV = affine.bV - 128;

	const mapList = (entries: readonly PredWeightEntry[]): PredWeightEntry[] | null => {
		const out: PredWeightEntry[] = [];
		for (const entry of entries) {
			const next: PredWeightEntry = {};
			if (entry.luma) {
				const [w, o] = entry.luma;
				const oNew = Math.round(affine.aY * o + cY * (1 - w / lumaUnit));
				if (oNew < -128 || oNew > 127) return null;
				next.luma = [w, oNew];
			}
			if (entry.chroma) {
				const [wu, ou, wv, ov] = entry.chroma;
				const ouNew = Math.round(affine.aU * ou + dU * (1 - wu / chromaUnit));
				const ovNew = Math.round(affine.aV * ov + dV * (1 - wv / chromaUnit));
				if (ouNew < -128 || ouNew > 127 || ovNew < -128 || ovNew > 127) return null;
				next.chroma = [wu, ouNew, wv, ovNew];
			}
			out.push(next);
		}
		return out;
	};

	const l0 = mapList(table.l0);
	if (!l0) return null;
	const l1 = mapList(table.l1);
	if (!l1) return null;
	return {
		lumaLog2WeightDenom: table.lumaLog2WeightDenom,
		chromaLog2WeightDenom: table.chromaLog2WeightDenom,
		l0,
		l1
	};
}

/**
 * Shift the DC level of `firstMb` (which is Intra with `avail == 0`, predicting constant 128)
 * so its reconstructed samples match `b = a * 128 + c` under the scaled PPS.
 */
function shiftIntraMb0Dc(
	pic: PictureSyntax,
	firstMb: number,
	pps: PictureParameters,
	affine: DiagonalAffine
): void {
	const kind = pic.kind[firstMb]!;
	const flat = pic.unpackCoefs(firstMb) ?? new Int16Array(COEFS_PER_MB);
	const nzBase = firstMb * NZ_PER_MB;

	if (kind === I_PCM) {
		const clampY = (v: number) => Math.max(16, Math.min(235, Math.round(v)));
		const clampC = (v: number) => Math.max(16, Math.min(240, Math.round(v)));
		for (let i = 0; i < 256; i++) {
			flat[i] = clampY(affine.aY * (flat[i]! - 128) + affine.bY);
		}
		for (let i = 256; i < 320; i++) {
			flat[i] = clampC(affine.aU * (flat[i]! - 128) + affine.bU);
		}
		for (let i = 320; i < 384; i++) {
			flat[i] = clampC(affine.aV * (flat[i]! - 128) + affine.bV);
		}
		pic.packCoefs(firstMb, flat);
		return;
	}

	const qp = pic.qp[firstMb]!;
	const rem = qp % 6;
	const scaleShift = 1 << Math.floor(qp / 6);
	const dY = affine.bY - 128;
	const dU = affine.bU - 128;
	const dV = affine.bV - 128;
	let cbp = pic.cbp[firstMb]!;

	if (kind === I_16X16) {
		const step16 = (affine.scaling.y * NORM_4X4_DC[rem]! * scaleShift) / 4096;
		const delta = step16 > 0 ? Math.round(dY / step16) : 0;
		if (delta !== 0) {
			flat[COEF_LUMA_DC] = flat[COEF_LUMA_DC]! + delta;
			let nz = 0;
			for (let i = 0; i < 16; i++) if (flat[COEF_LUMA_DC + i]! !== 0) nz++;
			pic.nonZero[nzBase + NZ_LUMA_DC] = nz;
		}
	} else if (kind === I_8X8 || pic.transform8x8[firstMb] !== 0) {
		const step8 = (affine.scaling.y * NORM_8X8_DC[rem]! * scaleShift) / 4096;
		const delta = step8 > 0 ? Math.round(dY / step8) : 0;
		if (delta !== 0) {
			flat[0] = flat[0]! + delta;
			let nz = 0;
			for (let i = 0; i < 64; i++) if (flat[i]! !== 0) nz++;
			for (let b = 0; b < 4; b++) pic.nonZero[nzBase + b] = nz;
			cbp = nz > 0 ? cbp | 1 : cbp & ~1;
		}
	} else if (kind === I_4X4) {
		const step4 = (affine.scaling.y * NORM_4X4_DC[rem]! * scaleShift) / 1024;
		const delta = step4 > 0 ? Math.round(dY / step4) : 0;
		if (delta !== 0) {
			flat[0] = flat[0]! + delta;
			let nz = 0;
			for (let i = 0; i < 16; i++) if (flat[i]! !== 0) nz++;
			pic.nonZero[nzBase] = nz;
			const any0 =
				pic.nonZero[nzBase]! +
				pic.nonZero[nzBase + 1]! +
				pic.nonZero[nzBase + 2]! +
				pic.nonZero[nzBase + 3]!;
			cbp = any0 > 0 ? cbp | 1 : cbp & ~1;
		}
	}

	const qpU = chromaQpOf(qp, pps.chromaQpOffset);
	const stepU = (affine.scaling.u * NORM_4X4_DC[qpU % 6]! * (1 << Math.floor(qpU / 6))) / 2048;
	const deltaU = stepU > 0 ? Math.round(dU / stepU) : 0;
	if (deltaU !== 0) {
		flat[COEF_CB_DC] = flat[COEF_CB_DC]! + deltaU;
		let nz = 0;
		for (let i = 0; i < 4; i++) if (flat[COEF_CB_DC + i]! !== 0) nz++;
		pic.nonZero[nzBase + NZ_CB_DC] = nz;
	}

	const qpV = chromaQpOf(qp, pps.secondChromaQpOffset);
	const stepV = (affine.scaling.v * NORM_4X4_DC[qpV % 6]! * (1 << Math.floor(qpV / 6))) / 2048;
	const deltaV = stepV > 0 ? Math.round(dV / stepV) : 0;
	if (deltaV !== 0) {
		flat[COEF_CR_DC] = flat[COEF_CR_DC]! + deltaV;
		let nz = 0;
		for (let i = 0; i < 4; i++) if (flat[COEF_CR_DC + i]! !== 0) nz++;
		pic.nonZero[nzBase + NZ_CR_DC] = nz;
	}

	const chromaCbp = cbp >> 4;
	const anyChromaDc = pic.nonZero[nzBase + NZ_CB_DC]! + pic.nonZero[nzBase + NZ_CR_DC]! > 0;
	if (chromaCbp === 0 && anyChromaDc) {
		cbp = (cbp & 15) | 16;
	} else if (chromaCbp === 1 && !anyChromaDc) {
		cbp = cbp & 15;
	}

	pic.cbp[firstMb] = cbp;
	pic.packCoefs(firstMb, flat);
}

/** Peek whether the first macroblock of a CABAC slice NAL is Intra (~1 us). */
function isSliceFirstMbIntra(rbsp: Uint8Array, header: SliceHeader): boolean {
	const start = (header.dataBit + 7) >> 3;
	if (rbsp.length < start + 2) return false;
	const scratch = scratchBlock('slice', rbsp.length + 64);
	heap.set(rbsp, scratch);
	heap.fill(0, scratch + rbsp.length, scratch + rbsp.length + 64);
	return (
		kernel().peekFirstMbIntra(
			scratch,
			rbsp.length,
			start,
			header.type,
			header.cabacInitIdc,
			header.qp
		) !== 0
	);
}

/**
 * Encode `target` planes as a fresh single-slice CABAC I or IDR picture into `joiner` / `state`.
 * When `srcPic` is provided (from a parsed source intra picture), source Intra4x4/Intra16x16 modes
 * are reused for speed and detail; when null, fast SIMD Intra mode selection runs from scratch.
 */
export function encodeIdrPicture(
	joiner: StreamJoiner,
	input: number,
	state: JoinState,
	target: Planes,
	outPic: PictureSyntax,
	outPlanes: Planes,
	sps: SequenceParameters,
	pps: PictureParameters,
	baseHeader: SliceHeader,
	srcPic: PictureSyntax | null,
	qpBias = -2,
	rcAdj = 0,
	poc?: number,
	forceIdr = true
): Uint8Array {
	const mbCount = outPic.mbCount;
	outPic.reset();
	if (srcPic) {
		kernel().prepareToneOutput(srcPic.address, outPic.address);
		outPic.slice.fill(0);
	} else {
		outPic.kind.fill(I_16X16);
		outPic.slice.fill(0);
		outPic.ref.fill(-1);
		outPic.mv.fill(0);
		outPic.sub.fill(0);
		outPic.intraChromaMode.fill(0);
		outPic.transform8x8.fill(0);
		outPic.cbp.fill(0);
		outPic.nonZero.fill(0);
		outPic.coefStart.fill(-1);
	}
	const idrQp = Math.max(18, Math.min(22, baseHeader.qp + qpBias + rcAdj));
	outPic.reserveCoefLevels(mbCount * 64 + 16384);
	setParameters(pps);
	setGrowth(outPic);
	kernel().encodeColorSlice(
		srcPic ? srcPic.address : 0,
		outPic.address,
		planesAddress(target),
		planesAddress(outPlanes),
		0,
		mbCount,
		idrQp,
		rcAdj,
		0,
		1,
		qpBias
	);
	const isIdr = forceIdr || baseHeader.nalType === 5;
	const header: SliceHeader = {
		...baseHeader,
		nalType: isIdr ? 5 : 1,
		nalRefIdc: isIdr ? Math.max(1, baseHeader.nalRefIdc) : baseHeader.nalRefIdc,
		firstMb: 0,
		type: 2,
		frameNum: isIdr ? 0 : baseHeader.frameNum,
		idrPicId: isIdr ? 0 : baseHeader.idrPicId,
		pocLsb: isIdr ? 0 : baseHeader.pocLsb,
		deltaPocBottom: isIdr ? 0 : baseHeader.deltaPocBottom,
		numRefIdx: 0,
		numRefIdxL1: undefined,
		refListModifications: [],
		refListModificationsL1: undefined,
		predWeightTable: undefined,
		marking: isIdr ? undefined : baseHeader.marking,
		longTermReference: isIdr ? false : baseHeader.longTermReference,
		noOutputOfPriorPics: false,
		qp: idrQp,
		disableDeblocking: 0,
		alphaOffset: 0,
		betaOffset: 0
	};
	const data = writeSliceData(outPic, header, sps, pps, 0, 0, mbCount);
	const writer = joiner.startPicture(input, state, poc);
	writer.startSlice(header).appendBits(data, 0, data.length * 8);
	writer.endSlice();
	const packet = writer.finish();
	outPic.releaseCoefs();
	return packet;
}

interface SourceSlice {
	nal: Uint8Array;
	header: SliceHeader;
	references: number[];
}

interface SourcePicture {
	slices: SourceSlice[];
	pps: PictureParameters;
	sps: SequenceParameters;
	bytes: number;
}

/** Reusable per-plane grader shared by `ColorTranscoder` and `transition-splicer.ts`. */
export class PlaneGrader {
	private readonly matrixAddr: number;
	private readonly lutYAddr: number;
	private readonly lutUVAddr: number;
	private readonly toneLutAddr: number;

	constructor(private readonly spec: { color?: ColorGradeSpec; tone?: ToneMap }) {
		const matrixParams = spec.color?.rgbMatrix
			? buildYuvToRgbMatrixParams(spec.color.rgbMatrix)
			: null;
		if (matrixParams) {
			this.matrixAddr = allocate(48);
			wordsAt(this.matrixAddr, 12).set(matrixParams);
			this.lutYAddr = 0;
			this.lutUVAddr = 0;
			this.toneLutAddr = 0;
		} else if (spec.color?.effects) {
			const lut = buildColorLut65(spec.color.effects);
			this.matrixAddr = 0;
			this.lutYAddr = allocate(COLOR_LUT_Y_BYTES);
			this.lutUVAddr = allocate(COLOR_LUT_UV_BYTES);
			heap.set(lut.y, this.lutYAddr);
			heap.set(lut.uv, this.lutUVAddr);
			this.toneLutAddr = 0;
		} else if (spec.tone) {
			this.matrixAddr = 0;
			this.lutYAddr = 0;
			this.lutUVAddr = 0;
			this.toneLutAddr = allocate(256);
			heap.set(spec.tone.luma, this.toneLutAddr);
		} else {
			this.matrixAddr = 0;
			this.lutYAddr = 0;
			this.lutUVAddr = 0;
			this.toneLutAddr = 0;
		}
	}

	/** Grade `src` into `dst`. When there is no grade, copies `src` into `dst` (no-op if same). */
	apply(src: Planes, dst: Planes): void {
		const wasm = kernel();
		if (this.matrixAddr !== 0) {
			wasm.applyRgbMatrix(planesAddress(src), planesAddress(dst), this.matrixAddr);
			return;
		}
		if (this.lutYAddr !== 0) {
			wasm.applyColorLut(planesAddress(src), planesAddress(dst), this.lutYAddr, this.lutUVAddr);
			return;
		}
		if (this.toneLutAddr !== 0) {
			const lut = bytesAt(this.toneLutAddr, 256);
			const sY = src.y;
			const dY = dst.y;
			for (let i = 0; i < sY.length; i++) dY[i] = lut[sY[i]!]!;
			dst.u.fill(128);
			dst.v.fill(128);
			return;
		}
		if (src !== dst) {
			dst.y.set(src.y);
			dst.u.set(src.u);
			dst.v.set(src.v);
		}
	}

	release(): void {
		if (this.matrixAddr !== 0) release(this.matrixAddr, 48);
		if (this.lutYAddr !== 0) release(this.lutYAddr, COLOR_LUT_Y_BYTES);
		if (this.lutUVAddr !== 0) release(this.lutUVAddr, COLOR_LUT_UV_BYTES);
		if (this.toneLutAddr !== 0) release(this.toneLutAddr, 256);
	}
}

interface Workspace {
	mbCount: number;
	srcPic: PictureSyntax;
	outPic: PictureSyntax;
	replay: ReplayLog | null;
	changed: Uint8Array;
	target: Planes;
	targetPlanar: PlanarPicture;
	grader: PlaneGrader;
	coverAddr: number;
	cover: Uint8Array;
	interMask: Uint8Array;
	srcPool: Planes[];
	outPool: Planes[];
	rcAdj: number;
	rcStarted: boolean;
}

export class ColorTranscoder {
	private workspace: Workspace | null = null;
	/** Called with every deblocked closed-loop output picture before recycling. For tests. */
	inspect?: (index: number, output: Planes) => void;
	/** Records which tier ran for the most recent GOP (`'affine-fast'` or `'closed-loop'`). */
	lastTier: 'affine-fast' | 'closed-loop' | null = null;
	/** Number of slices whose first MB required DC shifting in the most recent GOP. */
	lastMb0Shifts = 0;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly input: number,
		private readonly spec: ColorGradeSpec
	) {
		if (!spec.effects || spec.effects.length === 0) {
			throw new StreamJoinError('ColorTranscoder requires a color effect chain.');
		}
	}

	release(): void {
		const ws = this.workspace;
		if (!ws) return;
		this.workspace = null;
		ws.srcPic.release();
		ws.outPic.release();
		ws.replay?.release();
		releasePlanes(ws.target);
		ws.grader.release();
		release(ws.coverAddr, ws.mbCount);
		for (const planes of ws.srcPool) releasePlanes(planes);
		for (const planes of ws.outPool) releasePlanes(planes);
		releaseScratchIfIdle();
	}

	private ensureWorkspace(): Workspace {
		if (this.workspace) return this.workspace;
		const { mbWidth, mbHeight } = this.joiner.sps;
		const mbCount = mbWidth * mbHeight;
		const target = createPlanes(mbWidth, mbHeight);
		const targetPlanar: PlanarPicture = {
			format: 'I420',
			width: target.width,
			height: target.height,
			data: bytesAt(target.y.byteOffset, (target.y.length * 3) >> 1)
		};
		const grader = new PlaneGrader({ color: this.spec });
		const coverAddr = allocate(mbCount);
		this.workspace = {
			mbCount,
			srcPic: new PictureSyntax(mbWidth, mbHeight, 0),
			outPic: new PictureSyntax(mbWidth, mbHeight, 0),
			replay: null,
			changed: new Uint8Array(mbCount),
			target,
			targetPlanar,
			grader,
			coverAddr,
			cover: bytesAt(coverAddr, mbCount),
			interMask: new Uint8Array(mbCount),
			srcPool: [],
			outPool: [],
			rcAdj: 0,
			rcStarted: false
		};
		return this.workspace;
	}

	/**
	 * Transcode one closed GOP (starting at an IDR picture). Uses the zero-CABAC PPS scaling
	 * fast path when eligible and IDR clipping is low; falls back per GOP to closed-loop SIMD.
	 */
	splice(pictures: readonly SplicePicture[], state: JoinState): Uint8Array[] {
		const ws = this.ensureWorkspace();
		const before = { ...state };
		const prevRcAdj = ws.rcAdj;
		const prevRcStarted = ws.rcStarted;
		this.lastMb0Shifts = 0;
		try {
			const hasPatches = pictures.some((p) => p.patches.length > 0);
			if (this.spec.mode === 'affine-fast' && this.spec.affine && !hasPatches) {
				const fast = this.tryAffineFast(pictures, state, ws, this.spec.affine);
				if (fast !== null) {
					this.lastTier = 'affine-fast';
					return fast;
				}
				// Reset join state before closed-loop fallback for this GOP.
				Object.assign(state, before);
			}
			this.lastTier = 'closed-loop';
			const group = new ClosedLoopColorTranscode(this.joiner, this.input, ws, pictures, state);
			group.inspect = this.inspect;
			return group.run();
		} catch (error) {
			Object.assign(state, before);
			ws.rcAdj = prevRcAdj;
			ws.rcStarted = prevRcStarted;
			if (error instanceof StreamJoinError) throw error;
			const reason = error instanceof Error ? error.message : String(error);
			throw new StreamJoinError(`The colour-graded pictures cannot be transcoded. ${reason}`);
		} finally {
			ws.srcPic.releaseCoefs();
			ws.outPic.releaseCoefs();
			ws.replay?.releaseEntries();
		}
	}

	/**
	 * Single-pass affine-fast transcode of a pre-decoded Smart Head GOP: grades `head.planes`
	 * once, encodes ONE graded IDR, and copies the rewritten tail packets without CABAC work.
	 * Returns null if the GOP falls back to closed-loop (caller keeps ownership of `head.planes`).
	 */
	spliceSmartHeadFast(
		head: DecodedSmartHead,
		tailEntries: readonly SplicePicture[],
		firstDisplayOrder: number | undefined,
		state: JoinState
	): Uint8Array[] | null {
		if (this.spec.mode !== 'affine-fast' || !this.spec.affine) return null;
		const affine = this.spec.affine;
		const ws = this.ensureWorkspace();
		const before = { ...state };
		this.lastMb0Shifts = 0;
		try {
			const joinInput = this.joiner.inputs[this.input]!;
			const found = joinInput.pps.get(head.header.ppsId);
			if (!found || !this.joiner.scaledOutputPps(this.input, head.header.ppsId, affine.scaling)) {
				throw new StreamJoinError('Scaled picture parameter set was not registered.');
			}
			const outPlanes =
				ws.outPool[0] ?? createPlanes(this.joiner.sps.mbWidth, this.joiner.sps.mbHeight);
			if (ws.outPool.length === 0) ws.outPool.push(outPlanes);

			const wasm = kernel();
			ws.grader.apply(head.planes, ws.target);
			const bad = wasm.measureAffineMismatch(
				planesAddress(head.planes),
				planesAddress(ws.target),
				Math.round(affine.aY * 256),
				Math.round(affine.bY * 256),
				Math.round(affine.aU * 256),
				Math.round(affine.bU * 256),
				Math.round(affine.aV * 256),
				Math.round(affine.bV * 256),
				MISMATCH_THRESHOLD
			);
			const totalWeighted = head.planes.width * head.planes.height * 2;
			if (bad / totalWeighted > MAX_IDR_MISMATCH_FRACTION) {
				Object.assign(state, before);
				return null;
			}

			const firstPoc = firstDisplayOrder !== undefined ? firstDisplayOrder * 2 : undefined;
			const idrOut = encodeIdrPicture(
				this.joiner,
				this.input,
				state,
				ws.target,
				ws.outPic,
				outPlanes,
				head.sps,
				head.pps,
				head.header,
				null,
				2,
				0,
				firstPoc,
				true
			);
			const srcPlanes =
				ws.srcPool[0] ?? createPlanes(this.joiner.sps.mbWidth, this.joiner.sps.mbHeight);
			if (ws.srcPool.length === 0) ws.srcPool.push(srcPlanes);

			const rest = this.copyAffineTail(
				tailEntries,
				head.header.ppsId,
				state,
				ws,
				affine,
				srcPlanes,
				outPlanes
			);
			if (!rest) {
				Object.assign(state, before);
				return null;
			}
			this.lastTier = 'affine-fast';
			return [idrOut, ...rest];
		} catch (error) {
			Object.assign(state, before);
			if (error instanceof StreamJoinError) throw error;
			const reason = error instanceof Error ? error.message : String(error);
			throw new StreamJoinError(`Smart head colour transcoding failed. ${reason}`);
		} finally {
			ws.srcPic.releaseCoefs();
			ws.outPic.releaseCoefs();
			ws.replay?.releaseEntries();
		}
	}

	/**
	 * Tier 1: Re-encode only the IDR picture in WASM SIMD, verify actual IDR clipping, and copy
	 * all P and B slices bit for bit with the scaled High-profile PPS. Returns null when the GOP
	 * should drop down to closed-loop transcoding (heavy IDR clipping or overflowed pred weights).
	 */
	private tryAffineFast(
		pictures: readonly SplicePicture[],
		state: JoinState,
		ws: Workspace,
		affine: DiagonalAffine
	): Uint8Array[] | null {
		if (pictures.length === 0) throw new StreamJoinError('There are no pictures to transcode.');
		const firstPacket = pictures[0]!.packet;
		if (!firstPacket) throw new StreamJoinError('A group must start with an IDR picture.');

		const joinInput = this.joiner.inputs[this.input]!;
		const idrSlices: Array<{ nal: Uint8Array; header: SliceHeader }> = [];
		let idrPps!: PictureParameters;
		let idrSps!: SequenceParameters;
		let ppsId = -1;

		for (const nal of packetNals(firstPacket, joinInput.lengthSize)) {
			const type = nalType(nal);
			if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
			if (type !== 1 && type !== 5) continue;
			const start = unescapeNal(nal, 1024);
			const id = slicePpsId(start);
			if (ppsId >= 0 && id !== ppsId) return null;
			if (ppsId < 0) {
				const found = joinInput.pps.get(id);
				if (!found) throw new StreamJoinError('A slice uses unknown settings.');
				if (
					!found.source.cabac ||
					found.source.constrainedIntraPred ||
					found.source.scalingWeights
				) {
					return null;
				}
				ppsId = id;
				idrPps = found.source;
				idrSps = found.sourceSps;
			}
			const header = parseSliceHeader(start, idrSps, idrPps);
			if (!header || header.nalType !== 5 || header.type !== 2) {
				throw new StreamJoinError('A group must start with an IDR picture.');
			}
			idrSlices.push({ nal, header });
		}
		if (idrSlices.length === 0) throw new StreamJoinError('An IDR packet has no slices.');

		// Ensure scaled PPS is pre-registered for this input.
		if (!this.joiner.scaledOutputPps(this.input, ppsId, affine.scaling)) {
			throw new StreamJoinError('Scaled picture parameter set was not registered.');
		}

		// 1. Decode and grade ONLY the IDR picture.
		ws.srcPic.reset();
		ws.srcPic.reserveCoefLevels(
			Math.min(ws.mbCount * COEFS_PER_MB, firstPacket.length * 16 + 16384)
		);
		const idrHeaders: SliceHeader[] = [];
		for (const [sliceIdx, { nal, header }] of idrSlices.entries()) {
			const rbsp = unescapeNal(nal);
			const end = parseSliceData(rbsp, header, idrSps, idrPps, ws.srcPic, sliceIdx);
			const expectedEnd = idrSlices[sliceIdx + 1]?.header.firstMb ?? ws.mbCount;
			if (end !== expectedEnd) throw new StreamJoinError('An IDR picture is incomplete.');
			idrHeaders.push(header);
		}
		const srcPlanes =
			ws.srcPool[0] ?? createPlanes(this.joiner.sps.mbWidth, this.joiner.sps.mbHeight);
		if (ws.srcPool.length === 0) ws.srcPool.push(srcPlanes);
		const outPlanes =
			ws.outPool[0] ?? createPlanes(this.joiner.sps.mbWidth, this.joiner.sps.mbHeight);
		if (ws.outPool.length === 0) ws.outPool.push(outPlanes);

		reconstructSamples(
			ws.srcPic,
			idrPps,
			idrHeaders.map(() => []),
			srcPlanes
		);
		ws.srcPic.releaseCoefs();
		deblockPicture(
			ws.srcPic,
			idrHeaders,
			idrPps,
			idrHeaders.map(() => []),
			srcPlanes
		);

		// Apply SIMD RGB matrix (or 65^3 YUV LUT) to IDR pixels.
		const wasm = kernel();
		ws.grader.apply(srcPlanes, ws.target);

		// 2. Per-GOP actual-pixel clipping / gamut deviation check on the IDR.
		const bad = wasm.measureAffineMismatch(
			planesAddress(srcPlanes),
			planesAddress(ws.target),
			Math.round(affine.aY * 256),
			Math.round(affine.bY * 256),
			Math.round(affine.aU * 256),
			Math.round(affine.bU * 256),
			Math.round(affine.aV * 256),
			Math.round(affine.bV * 256),
			MISMATCH_THRESHOLD
		);
		const totalWeighted = srcPlanes.width * srcPlanes.height * 2;
		if (bad / totalWeighted > MAX_IDR_MISMATCH_FRACTION) {
			return null;
		}

		// 3. Encode the graded IDR picture with the unscaled output PPS.
		const firstPoc =
			pictures[0]!.displayOrder !== undefined ? pictures[0]!.displayOrder * 2 : undefined;
		const idrOut = encodeIdrPicture(
			this.joiner,
			this.input,
			state,
			ws.target,
			ws.outPic,
			outPlanes,
			idrSps,
			idrPps,
			idrHeaders[0]!,
			ws.srcPic,
			2,
			0,
			firstPoc
		);
		const rest = this.copyAffineTail(
			pictures.slice(1),
			ppsId,
			state,
			ws,
			affine,
			srcPlanes,
			outPlanes
		);
		return rest ? [idrOut, ...rest] : null;
	}

	/** Copy P/B slices (and re-encode any mid-GOP I-frames) after the IDR in affine-fast mode. */
	private copyAffineTail(
		tail: readonly SplicePicture[],
		idrPpsId: number,
		state: JoinState,
		ws: Workspace,
		affine: DiagonalAffine,
		srcPlanes: Planes,
		outPlanes: Planes
	): Uint8Array[] | null {
		const joinInput = this.joiner.inputs[this.input]!;
		const wasm = kernel();
		const outPackets: Uint8Array[] = [];
		const outFrameNums: number[] = [0];
		const outPocs: number[] = [state.lastOutputPoc];
		const outRange = 2 ** this.joiner.sps.log2MaxFrameNum;

		for (let i = 0; i < tail.length; i++) {
			const idx = i + 1;
			const entry = tail[i]!;
			const poc = entry.displayOrder !== undefined ? entry.displayOrder * 2 : undefined;
			if (entry.packet === null) {
				const targetIdx = entry.repeatOf ?? idx - 1;
				const targetFn = outFrameNums[targetIdx]!;
				const nextFn = (state.refFrameNum + 1) & (outRange - 1);
				const diff = (nextFn - targetFn) & (outRange - 1);
				const refMod: Array<[number, number]> = diff === 1 ? [] : [[0, diff - 1]];
				const repeatPoc = poc ?? outPocs[targetIdx]! + 2;
				outPackets.push(
					this.joiner.writeSkipPicture(this.input, state, idrPpsId, repeatPoc, refMod, 0)
				);
				outFrameNums.push(nextFn);
				outPocs.push(state.lastOutputPoc);
				continue;
			}

			// Inspect slice headers first so mid-GOP all-I pictures can be re-encoded exactly.
			const pktSlices: Array<{
				nal: Uint8Array;
				head: Uint8Array;
				header: SliceHeader;
				sps: SequenceParameters;
				pps: PictureParameters;
			}> = [];
			for (const nal of packetNals(entry.packet, joinInput.lengthSize)) {
				const type = nalType(nal);
				if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
				if (type !== 1 && type !== 5) continue;
				const head = unescapeNal(nal, 1024);
				const sPpsId = slicePpsId(head);
				const found = joinInput.pps.get(sPpsId);
				if (!found) throw new StreamJoinError('A slice uses unknown settings.');
				if (found.source.constrainedIntraPred) return null;
				const header = parseSliceHeader(head, found.sourceSps, found.source);
				if (!header) throw new StreamJoinError('The stream has unsupported slice types.');
				pktSlices.push({ nal, head, header, sps: found.sourceSps, pps: found.source });
			}
			if (pktSlices.length === 0) throw new StreamJoinError('A packet has no picture.');

			const anyIntraSlice = pktSlices.some((s) => s.header.type === 2);
			if (anyIntraSlice) {
				if (
					!pktSlices.every((s) => s.header.type === 2 && s.pps.cabac && s.pps === pktSlices[0]!.pps)
				) {
					return null;
				}
				// Re-encode non-IDR I-frame directly with exact graded pixels under the unscaled PPS.
				const iPps = pktSlices[0]!.pps;
				const iSps = pktSlices[0]!.sps;
				ws.srcPic.reset();
				ws.srcPic.reserveCoefLevels(
					Math.min(ws.mbCount * COEFS_PER_MB, entry.packet.length * 16 + 16384)
				);
				for (const [sIdx, s] of pktSlices.entries()) {
					const rbsp = unescapeNal(s.nal);
					const end = parseSliceData(rbsp, s.header, iSps, iPps, ws.srcPic, sIdx);
					const expectedEnd = pktSlices[sIdx + 1]?.header.firstMb ?? ws.mbCount;
					if (end !== expectedEnd) throw new StreamJoinError('A picture is incomplete.');
				}
				reconstructSamples(
					ws.srcPic,
					iPps,
					pktSlices.map(() => []),
					srcPlanes
				);
				ws.srcPic.releaseCoefs();
				deblockPicture(
					ws.srcPic,
					pktSlices.map((s) => s.header),
					iPps,
					pktSlices.map(() => []),
					srcPlanes
				);
				ws.grader.apply(srcPlanes, ws.target);
				const iOut = encodeIdrPicture(
					this.joiner,
					this.input,
					state,
					ws.target,
					ws.outPic,
					outPlanes,
					iSps,
					iPps,
					pktSlices[0]!.header,
					ws.srcPic,
					2,
					0,
					poc,
					false
				);
				outPackets.push(iOut);
				outFrameNums.push(state.refFrameNum);
				outPocs.push(state.lastOutputPoc);
				continue;
			}

			const writer = this.joiner.startPicture(this.input, state, poc);
			for (const [sliceIdx, { nal, head, header, sps: sSps, pps: sPps }] of pktSlices.entries()) {
				let predWeightTable = header.predWeightTable;
				if (predWeightTable && hasActivePredWeights(predWeightTable)) {
					const mapped = transformPredWeightTable(predWeightTable, affine);
					if (!mapped) return null;
					predWeightTable = mapped;
				}

				const needDcShift =
					Math.abs(affine.bY - 128) > 1.5 ||
					Math.abs(affine.bU - 128) > 1.5 ||
					Math.abs(affine.bV - 128) > 1.5;

				if (needDcShift && sPps.cabac && isSliceFirstMbIntra(head, header)) {
					if (header.type === 1) {
						// B-slice with Intra at firstMb: rare; copy with scaling if small shift, else fallback.
						if (
							Math.abs(affine.bY - 128) > 6 ||
							Math.abs(affine.bU - 128) > 6 ||
							Math.abs(affine.bV - 128) > 6
						) {
							return null;
						}
						writer.copySlice(nal, { scaling: affine.scaling, predWeightTable });
					} else {
						// P-slice with Intra at firstMb (~1-2% of frames): shift only firstMb DC via replay.
						const rbsp = unescapeNal(nal);
						ws.srcPic.reset();
						ws.srcPic.reserveCoefLevels(
							Math.min(ws.mbCount * COEFS_PER_MB, rbsp.length * 16 + 16384)
						);
						ws.replay ??= new ReplayLog(ws.mbCount);
						ws.replay.reset(header.firstMb);
						ws.replay.reserve(rbsp.length * 10 + 4096);
						const endMb = parseSliceData(
							rbsp,
							header,
							sSps,
							sPps,
							ws.srcPic,
							sliceIdx,
							undefined,
							ws.replay
						);
						shiftIntraMb0Dc(ws.srcPic, header.firstMb, sPps, affine);
						ws.changed.fill(0);
						ws.changed[header.firstMb] = 1;
						const rewritten = writeSliceData(
							ws.srcPic,
							header,
							sSps,
							sPps,
							sliceIdx,
							header.firstMb,
							endMb,
							{
								rbsp,
								dataBit: header.dataBit,
								firstChanged: header.firstMb,
								replay: ws.replay,
								changed: ws.changed
							}
						);
						writer
							.startSlice(
								{ ...header, predWeightTable },
								{ scaling: affine.scaling, predWeightTable }
							)
							.appendBits(rewritten, 0, rewritten.length * 8);
						writer.endSlice();
						ws.srcPic.releaseCoefs();
						ws.replay.releaseEntries();
						this.lastMb0Shifts++;
					}
				} else {
					writer.copySlice(nal, { scaling: affine.scaling, predWeightTable });
				}
			}
			outPackets.push(writer.finish());
			outFrameNums.push(state.refFrameNum);
			outPocs.push(state.lastOutputPoc);
		}
		return outPackets;
	}
}

class ClosedLoopColorTranscode {
	inspect?: ColorTranscoder['inspect'];
	private readonly mbWidth: number;
	private readonly mbHeight: number;
	private readonly mbCount: number;
	private readonly sources: Array<SourcePicture | null> = [];
	private readonly shown: number[] = [];
	private readonly lastUse: number[] = [];
	private readonly replaced = new Map<number, number>();
	private readonly srcFrames = new Map<number, Planes>();
	private readonly outFrames = new Map<number, Planes>();
	private readonly singleReference: boolean;
	private lastWasReference = true;
	private gopSrcBytes = 0;
	private gopOutBytes = 0;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly input: number,
		private readonly ws: Workspace,
		private readonly pictures: readonly SplicePicture[],
		private readonly join: JoinState
	) {
		this.mbWidth = joiner.sps.mbWidth;
		this.mbHeight = joiner.sps.mbHeight;
		this.mbCount = this.mbWidth * this.mbHeight;
		this.readHeaders();
		this.singleReference = this.sources.every(
			(source) =>
				source === null ||
				(source.sps.maxRefFrames <= 1 &&
					source.slices.every((slice) => slice.header.numRefIdx <= 1))
		);
	}

	run(): Uint8Array[] {
		return this.pictures.map((_, index) => {
			const packet = this.sources[index] === null ? this.repeat(index) : this.transcode(index);
			this.release(index);
			return packet;
		});
	}

	private readHeaders(): void {
		const { pictures, sources, shown } = this;
		if (pictures.length === 0) throw new StreamJoinError('There are no pictures to transcode.');
		const input = this.joiner.inputs[this.input]!;
		let tracker: ReferencePictures<number> | null = null;
		for (const [index, { packet }] of pictures.entries()) {
			this.lastUse[index] = index;
			if (packet === null) {
				if (index === 0) throw new StreamJoinError('There is no picture to repeat.');
				sources.push(null);
				shown.push(shown[index - 1]!);
				this.lastUse[shown[index]!] = index;
				continue;
			}
			const slices: SourceSlice[] = [];
			let bytes = 0;
			let ppsId = -1;
			let pps!: PictureParameters;
			let sps!: SequenceParameters;
			for (const nal of packetNals(packet, input.lengthSize)) {
				const type = nalType(nal);
				if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
				if (type !== 1 && type !== 5) continue;
				bytes += nal.length + 4;
				const start = unescapeNal(nal, 1024);
				const id = slicePpsId(start);
				if (ppsId >= 0 && id !== ppsId)
					throw new StreamJoinError('The slices of a picture have different settings.');
				if (ppsId < 0) {
					const found = input.pps.get(id);
					if (!found) throw new StreamJoinError('A slice uses unknown settings.');
					const refusal = unsupportedEdit(found.sourceSps, found.source);
					if (refusal) throw new StreamJoinError(`The stream has ${refusal}.`);
					ppsId = id;
					pps = found.source;
					sps = found.sourceSps;
					tracker ??= new ReferencePictures<number>(sps);
				}
				const header = parseSliceHeader(start, sps, pps);
				if (!header || header.type === 1)
					throw new StreamJoinError('Closed-loop colour transcoding needs I and P slices.');
				if (hasActivePredWeights(header.predWeightTable))
					throw new StreamJoinError('The stream uses weighted prediction.');
				if (slices.length === 0) {
					if (header.firstMb !== 0) throw new StreamJoinError('A picture is incomplete.');
					if ((header.nalType === 5) !== (index === 0))
						throw new StreamJoinError('A group must have its only IDR picture first.');
					tracker!.start(header);
				}
				const references = tracker!.list(header);
				for (const reference of references) this.lastUse[reference] = index;
				slices.push({ nal, header, references });
			}
			if (slices.length === 0) throw new StreamJoinError('A packet has no picture.');
			if (slices.length > 255) throw new StreamJoinError('A picture has too many slices.');
			tracker!.finish(slices[0]!.header, index);
			sources.push({ slices, pps, sps, bytes });
			shown.push(index);
		}
	}

	private acquire(pool: Planes[], active: Map<number, Planes>): Planes {
		const used = new Set(active.values());
		let free = pool.find((planes) => !used.has(planes));
		if (!free) {
			free = createPlanes(this.mbWidth, this.mbHeight);
			pool.push(free);
		}
		return free;
	}

	private release(index: number): void {
		const out = this.outFrames.get(index);
		if (out && this.inspect) this.inspect(index, out);
		for (const position of this.srcFrames.keys()) {
			const shown = this.shown[position]!;
			if (this.lastUse[shown]! <= index && shown !== this.shown[index + 1]) {
				this.srcFrames.delete(position);
			}
		}
		for (const position of this.outFrames.keys()) {
			const shown = this.shown[position]!;
			if (this.lastUse[shown]! <= index && shown !== this.shown[index + 1]) {
				this.outFrames.delete(position);
			}
		}
	}

	private outRef(position: number): Planes {
		return this.outFrames.get(this.replaced.get(position) ?? position)!;
	}

	private transcode(index: number): Uint8Array {
		const source = this.sources[index]!;
		const { patches } = this.pictures[index]!;
		const ws = this.ws;
		const { srcPic, outPic, interMask, cover } = ws;
		this.lastWasReference = source.slices[0]!.header.nalRefIdc !== 0;

		if (index === 0 && !ws.rcStarted) {
			const bytesPerMb = source.bytes / this.mbCount;
			ws.rcAdj = bytesPerMb > 22 ? -2 : bytesPerMb > 14 ? -1 : 0;
			ws.rcStarted = true;
		}

		// 1. Parse source picture.
		srcPic.reset();
		srcPic.reserveCoefLevels(Math.min(this.mbCount * COEFS_PER_MB, source.bytes * 16 + 16384));
		const headers: SliceHeader[] = [];
		const srcRefLists: Planes[][] = [];
		const outRefLists: Planes[][] = [];
		let anyInterSlice = false;
		for (const [sliceIdx, { nal, header, references }] of source.slices.entries()) {
			const rbsp = unescapeNal(nal);
			const end = parseSliceData(rbsp, header, source.sps, source.pps, srcPic, sliceIdx);
			const expectedEnd = source.slices[sliceIdx + 1]?.header.firstMb ?? this.mbCount;
			if (end !== expectedEnd) throw new StreamJoinError('A picture is incomplete.');
			headers.push(header);
			if (header.type === 0) anyInterSlice = true;
			srcRefLists.push(references.map((at) => this.srcFrames.get(at)!));
			outRefLists.push(references.map((at) => this.outRef(at)));
		}

		// 2. Reconstruct source picture S (full Y + U + V + full deblocking).
		const srcPlanes = this.acquire(ws.srcPool, this.srcFrames);
		reconstructSamples(srcPic, source.pps, srcRefLists, srcPlanes);
		srcPic.releaseCoefs();
		deblockPicture(srcPic, headers, source.pps, srcRefLists, srcPlanes);
		this.srcFrames.set(index, srcPlanes);

		// 3. Grade S -> target and blend any patches.
		const wasm = kernel();
		ws.grader.apply(srcPlanes, ws.target);
		const hasPatches = patches.length > 0 && coverMacroblocks(patches, this.mbWidth, cover) > 0;
		if (hasPatches) {
			for (const patch of patches) blendPicturePatch(ws.targetPlanar, patch);
		}

		// 4. Prepare output syntax and full Y+U+V inter predictions.
		const outPlanes = this.acquire(ws.outPool, this.outFrames);
		wasm.prepareToneOutput(srcPic.address, outPic.address);
		if (anyInterSlice) {
			const kinds = srcPic.kind;
			let interCount = 0;
			for (let mb = 0; mb < this.mbCount; mb++) {
				const isInter = kinds[mb]! < I_4X4 ? 1 : 0;
				interMask[mb] = isInter;
				interCount += isInter;
			}
			if (interCount === this.mbCount) {
				reconstructSamples(outPic, source.pps, outRefLists, outPlanes);
			} else if (interCount > 0) {
				reconstructSamples(outPic, source.pps, outRefLists, outPlanes, interMask);
			}
		}

		// 5. Encode slices in WASM SIMD.
		outPic.reserveCoefLevels(Math.min(this.mbCount * COEFS_PER_MB, source.bytes * 14 + 16384));
		setParameters(source.pps);
		setGrowth(outPic);
		const targetAddr = planesAddress(ws.target);
		const outAddr = planesAddress(outPlanes);
		const coverAddr = hasPatches ? ws.coverAddr : 0;
		let codedMbs = 0;
		for (let sliceIdx = 0; sliceIdx < source.slices.length; sliceIdx++) {
			const header = headers[sliceIdx]!;
			const firstMb = header.firstMb;
			const endMb = headers[sliceIdx + 1]?.firstMb ?? this.mbCount;
			codedMbs += wasm.encodeColorSlice(
				srcPic.address,
				outPic.address,
				targetAddr,
				outAddr,
				firstMb,
				endMb,
				header.qp,
				ws.rcAdj,
				coverAddr,
				0,
				0
			);
		}

		// 6. Full deblocking of output picture.
		deblockPicture(outPic, headers, source.pps, outRefLists, outPlanes);
		this.outFrames.set(index, outPlanes);

		// 7. Write slices and adjust bit-budget QP gently.
		const writer = this.joiner.startPicture(this.input, this.join);
		for (let sliceIdx = 0; sliceIdx < source.slices.length; sliceIdx++) {
			const header = headers[sliceIdx]!;
			const firstMb = header.firstMb;
			const endMb = headers[sliceIdx + 1]?.firstMb ?? this.mbCount;
			const data = writeSliceData(outPic, header, source.sps, source.pps, sliceIdx, firstMb, endMb);
			writer.startSlice(header).appendBits(data, 0, data.length * 8);
			writer.endSlice();
		}
		const packet = writer.finish();
		outPic.releaseCoefs();
		if (!hasPatches) {
			this.gopSrcBytes += source.bytes;
			this.gopOutBytes += packet.length;
			const ratio = this.gopOutBytes / this.gopSrcBytes;
			if (ratio > RC_HIGH_RATIO && ws.rcAdj < RC_MAX_ADJ) {
				ws.rcAdj++;
			} else if (
				anyInterSlice &&
				ratio < RC_LOW_RATIO &&
				codedMbs * 2 > this.mbCount &&
				ws.rcAdj > RC_MIN_ADJ
			) {
				ws.rcAdj--;
			}
		}
		return packet;
	}

	private repeat(index: number): Uint8Array {
		const { join, ws, singleReference } = this;
		const at = this.shown[index]!;
		const { slices, pps, sps } = this.sources[at]!;
		const last = slices[0]!.header;
		if (last.nalRefIdc === 0) throw new StreamJoinError('A repeated picture is not a reference.');
		if (last.longTermReference || last.marking?.some(([operation]) => operation > 2))
			throw new StreamJoinError('A repeated picture is a long-term reference.');
		if (!singleReference && this.joiner.sps.pocType === 2 && !this.lastWasReference)
			throw new StreamJoinError('A picture is repeated more than once.');
		this.lastWasReference = singleReference;

		const patches = this.pictures[index]!.patches;
		const header: SliceHeader = {
			...last,
			nalType: 1,
			nalRefIdc: singleReference ? last.nalRefIdc : 0,
			type: 0,
			frameNum: (join.sourceRefFrameNum + 1) % 2 ** sps.log2MaxFrameNum,
			pocLsb: 0,
			numRefIdx: 1,
			refListModifications: [],
			predWeightTable: pps.weightedPred
				? { lumaLog2WeightDenom: 0, chromaLog2WeightDenom: 0, l0: [{}], l1: [] }
				: undefined,
			marking: undefined,
			cabacInitIdc: 0,
			qp: Math.max(16, Math.min(22, last.qp)),
			disableDeblocking: 0,
			alphaOffset: 0,
			betaOffset: 0
		};

		const prevOut = this.outRef(at);
		if (patches.length === 0) {
			const data = writeSliceData(
				this.skipPicture(header.qp),
				header,
				sps,
				pps,
				0,
				0,
				this.mbCount
			);
			const writer = this.joiner.startPicture(this.input, join);
			writer.startSlice(header).appendBits(data, 0, data.length * 8);
			writer.endSlice();
			if (this.inspect) this.inspect(index, prevOut);
			return writer.finish();
		}

		// Blended patch on repeated frame: encode delta against `prevOut`.
		const srcPlanes = this.srcFrames.get(at)!;
		const wasm = kernel();
		ws.grader.apply(srcPlanes, ws.target);
		coverMacroblocks(patches, this.mbWidth, ws.cover);
		for (const patch of patches) blendPicturePatch(ws.targetPlanar, patch);

		const outPlanes = this.acquire(ws.outPool, this.outFrames);
		const pic = this.skipPicture(header.qp);
		reconstructSamples(pic, pps, [[prevOut]], outPlanes);
		pic.reserveCoefLevels(this.mbCount * 32 + 4096);
		setParameters(pps);
		setGrowth(pic);
		wasm.encodeColorSlice(
			pic.address,
			pic.address,
			planesAddress(ws.target),
			planesAddress(outPlanes),
			0,
			this.mbCount,
			header.qp,
			0,
			ws.coverAddr,
			0,
			0
		);
		deblockPicture(pic, [header], pps, [[prevOut]], outPlanes);
		if (singleReference) {
			this.outFrames.set(index, outPlanes);
			this.replaced.set(at, index);
		} else if (this.inspect) {
			this.inspect(index, outPlanes);
		}
		const data = writeSliceData(pic, header, sps, pps, 0, 0, this.mbCount);
		const writer = this.joiner.startPicture(this.input, join);
		writer.startSlice(header).appendBits(data, 0, data.length * 8);
		writer.endSlice();
		pic.releaseCoefs();
		return writer.finish();
	}

	private skipPicture(qp: number): PictureSyntax {
		const pic = this.ws.outPic;
		pic.reset();
		pic.kind.fill(P_SKIP);
		pic.slice.fill(0);
		pic.ref.fill(0);
		pic.mv.fill(0);
		pic.intraChromaMode.fill(0);
		pic.transform8x8.fill(0);
		pic.cbp.fill(0);
		pic.qp.fill(qp);
		pic.nonZero.fill(0);
		pic.coefStart.fill(-1);
		return pic;
	}
}
