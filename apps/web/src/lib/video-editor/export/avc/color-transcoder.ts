/**
 * Closed-loop full-color H.264 transcoder for graded clips.
 *
 * Decodes source frames, applies the exact graded colour transform in WASM SIMD (either a verified
 * 3x4 RGB linear matrix or a 65x65x65 limited-range BT.709 YCbCr LUT), blends any overlays on top,
 * and codes Y, Cb and Cr residuals reusing the source's partitions, references, MVs and intra modes.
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
	type ColorGradeSpec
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
	wordsAt
} from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import { unsupportedEdit } from './parameter-sets.ts';
import { coverMacroblocks } from './patch-cover.ts';
import {
	COEFS_PER_MB,
	createPlanes,
	I_16X16,
	I_4X4,
	P_SKIP,
	PictureSyntax,
	planesAddress,
	releasePlanes,
	type Planes
} from './picture.ts';
import { reconstructSamples } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { hasActivePredWeights, parseSliceHeader, slicePpsId } from './slice-header.ts';
import { parseSliceData } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import { StreamJoinError, type JoinState, type StreamJoiner } from './stream-joiner.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

const RC_HIGH_RATIO = 0.92;
const RC_LOW_RATIO = 0.72;
const RC_MIN_ADJ = -4;
const RC_MAX_ADJ = 6;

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

	/** Transcode one closed GOP (starting at an IDR picture) closed-loop in WASM SIMD. */
	splice(pictures: readonly SplicePicture[], state: JoinState): Uint8Array[] {
		const ws = this.ensureWorkspace();
		const before = { ...state };
		const prevRcAdj = ws.rcAdj;
		const prevRcStarted = ws.rcStarted;
		try {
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
		}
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
