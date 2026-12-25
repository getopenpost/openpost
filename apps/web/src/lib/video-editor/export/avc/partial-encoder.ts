/**
 * In-house H.264 CABAC encoder for static runs and partial-frame damage updates.
 *
 * Uses the AssemblyScript SIMD kernel (`kernel/assembly/partial.as`) so unchanged macroblocks emit
 * `P_SKIP` without transform, quantisation, motion search, or deblocking. Maintains an exact
 * deblocked copy of the decoder's reference picture so long runs (300+ frames) stay bit-exact with
 * Chrome and ffmpeg.
 */
import type { RenderQuality } from '../render-bitrate';
import { deblockPicture, type MacroblockArea } from './deblock.ts';
import type { FrameHints } from './frame-hints.ts';
import { kernel, setGrowth } from './kernel/kernel.ts';
import { allocate, bytesAt, release, releaseScratchIfIdle, shortsAt } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import {
	buildAvcC,
	levelForDpb,
	writePps,
	writeSps,
	type ParsedPps,
	type ParsedSps
} from './parameter-sets.ts';
import {
	createPlanes,
	PictureSyntax,
	planesAddress,
	releasePlanes,
	type Planes
} from './picture.ts';
import { writeSliceData } from './slice-writer.ts';
import type { JoinState, StreamJoiner } from './stream-joiner.ts';
import type { SliceHeader } from './stream-types.ts';

/** Default frames between IDR key frames on long static/partial runs. */
export const PARTIAL_KEYFRAME_INTERVAL = 300;

/** Maximum POC delta before forcing a cached IDR reset (well under 2^15). */
const MAX_POC_DELTA = 30_000;

const QUALITY_QP = {
	high: { base: 20, min: 17, max: 28 },
	standard: { base: 24, min: 20, max: 32 },
	draft: { base: 28, min: 24, max: 36 }
} as const satisfies Record<RenderQuality, { base: number; min: number; max: number }>;

export interface PartialEncoderParams {
	sps: ParsedSps;
	pps: ParsedPps;
	description: Uint8Array;
}

export interface PartialEncoderOptions {
	bitrate: number;
	fps: number;
	quality?: RenderQuality;
	keyFrameIntervalFrames?: number;
}

export interface PartialEncodeResult {
	packet: Uint8Array;
	type: 'key' | 'delta';
	/** Number of macroblocks actually coded (0 for all-P_SKIP frames). */
	codedMacroblocks: number;
}

/** Build the Main Profile CABAC SPS and PPS for `PartialAvcEncoder`. */
export function partialEncoderParams(width: number, height: number): PartialEncoderParams {
	const mbWidth = Math.ceil(width / 16);
	const mbHeight = Math.ceil(height / 16);
	const mbCount = mbWidth * mbHeight;
	const minLevel = mbCount <= 3600 ? 31 : mbCount <= 8192 ? 40 : mbCount <= 22080 ? 50 : 51;
	const levelIdc = levelForDpb(minLevel, mbCount, 2) ?? 52;
	const sps: ParsedSps = {
		id: 0,
		profileIdc: 77,
		constraintFlags: 0x40,
		levelIdc,
		log2MaxFrameNum: 16,
		pocType: 0,
		log2MaxPocLsb: 16,
		deltaPicOrderAlwaysZero: false,
		maxRefFrames: 1,
		gapsInFrameNumAllowed: false,
		mbWidth,
		mbHeight,
		direct8x8Inference: true,
		crop: {
			left: 0,
			right: mbWidth * 16 - width,
			top: 0,
			bottom: mbHeight * 16 - height
		},
		// BT.709 limited range matches VIDEO_COLOR_SPACE and rendered planar frames.
		colour: { fullRange: false, primaries: 1, transfer: 1, matrix: 1 },
		maxReorderFrames: 0,
		maxDecFrameBuffering: 1
	};
	const pps: ParsedPps = {
		id: 0,
		spsId: 0,
		cabac: true,
		picOrderPresent: false,
		numRefIdxDefault: 1,
		numRefIdxL1Default: 1,
		weightedPred: false,
		weightedBipredIdc: 0,
		initQp: 26,
		chromaQpOffset: 0,
		secondChromaQpOffset: 0,
		deblockingControl: true,
		constrainedIntraPred: false,
		redundantPicCnt: false,
		transform8x8Mode: false
	};
	const description = buildAvcC(writeSps(sps), [writePps(pps)]);
	return { sps, pps, description };
}

/** Convenience wrapper returning only the avcC record for `StreamJoiner`. */
export function partialEncoderDescription(width: number, height: number): Uint8Array {
	return partialEncoderParams(width, height).description;
}

/**
 * Copy an I420 frame (`width x height`) into padded `Planes` (`codedWidth x codedHeight`),
 * replicating the bottom and right edges when dimensions are not multiples of 16.
 * When `only` (one byte per MB) is given, only macroblocks with `only[mb] != 0` are copied.
 */
function copyI420IntoPlanes(
	i420: Uint8Array,
	width: number,
	height: number,
	dst: Planes,
	only?: Uint8Array
): void {
	const codedW = dst.width;
	const codedH = dst.height;
	const mbWidth = codedW >> 4;
	const mbHeight = codedH >> 4;
	const cw = width >> 1;
	const ch = height >> 1;
	const codedCw = codedW >> 1;
	const codedCh = codedH >> 1;
	const srcU = width * height;
	const srcV = srcU + cw * ch;

	if (!only) {
		if (width === codedW) {
			dst.y.set(i420.subarray(0, width * height), 0);
			dst.u.set(i420.subarray(srcU, srcV), 0);
			dst.v.set(i420.subarray(srcV, srcV + cw * ch), 0);
		} else {
			for (let y = 0; y < height; y++) {
				const dRow = y * codedW;
				dst.y.set(i420.subarray(y * width, (y + 1) * width), dRow);
				dst.y.fill(dst.y[dRow + width - 1]!, dRow + width, dRow + codedW);
			}
			for (let y = 0; y < ch; y++) {
				const dRow = y * codedCw;
				dst.u.set(i420.subarray(srcU + y * cw, srcU + (y + 1) * cw), dRow);
				dst.u.fill(dst.u[dRow + cw - 1]!, dRow + cw, dRow + codedCw);
				dst.v.set(i420.subarray(srcV + y * cw, srcV + (y + 1) * cw), dRow);
				dst.v.fill(dst.v[dRow + cw - 1]!, dRow + cw, dRow + codedCw);
			}
		}
		if (height < codedH) {
			const lastY = dst.y.subarray((height - 1) * codedW, height * codedW);
			for (let y = height; y < codedH; y++) dst.y.set(lastY, y * codedW);
			const lastU = dst.u.subarray((ch - 1) * codedCw, ch * codedCw);
			const lastV = dst.v.subarray((ch - 1) * codedCw, ch * codedCw);
			for (let y = ch; y < codedCh; y++) {
				dst.u.set(lastU, y * codedCw);
				dst.v.set(lastV, y * codedCw);
			}
		}
		return;
	}

	// Copy only macroblocks marked in `only` (coalescing horizontal runs for fast row copies).
	for (let mbY = 0; mbY < mbHeight; mbY++) {
		const rowBase = mbY * mbWidth;
		for (let mbX = 0; mbX < mbWidth; mbX++) {
			if (only[rowBase + mbX] === 0) continue;
			const firstX = mbX;
			while (mbX < mbWidth && only[rowBase + mbX] !== 0) mbX++;
			const x0 = firstX * 16;
			const x1 = Math.min(width, mbX * 16);
			const padRight = mbX * 16 - x1;
			const y0 = mbY * 16;
			const y1 = Math.min(height, y0 + 16);
			for (let y = y0; y < y1; y++) {
				const sAt = y * width + x0;
				const dAt = y * codedW + x0;
				dst.y.set(i420.subarray(sAt, sAt + (x1 - x0)), dAt);
				if (padRight > 0)
					dst.y.fill(dst.y[dAt + (x1 - x0) - 1]!, dAt + (x1 - x0), dAt + (x1 - x0) + padRight);
			}
			if (y1 < y0 + 16) {
				const lastRow = (y1 - 1) * codedW + x0;
				const span = mbX * 16 - x0;
				for (let y = y1; y < y0 + 16; y++)
					dst.y.copyWithin(y * codedW + x0, lastRow, lastRow + span);
			}

			const cx0 = firstX * 8;
			const cx1 = Math.min(cw, mbX * 8);
			const cPadRight = mbX * 8 - cx1;
			const cy0 = mbY * 8;
			const cy1 = Math.min(ch, cy0 + 8);
			for (let y = cy0; y < cy1; y++) {
				const sOff = y * cw + cx0;
				const dOff = y * codedCw + cx0;
				const len = cx1 - cx0;
				dst.u.set(i420.subarray(srcU + sOff, srcU + sOff + len), dOff);
				dst.v.set(i420.subarray(srcV + sOff, srcV + sOff + len), dOff);
				if (cPadRight > 0) {
					dst.u.fill(dst.u[dOff + len - 1]!, dOff + len, dOff + len + cPadRight);
					dst.v.fill(dst.v[dOff + len - 1]!, dOff + len, dOff + len + cPadRight);
				}
			}
			if (cy1 < cy0 + 8) {
				const lastRow = (cy1 - 1) * codedCw + cx0;
				const span = mbX * 8 - cx0;
				for (let y = cy1; y < cy0 + 8; y++) {
					dst.u.copyWithin(y * codedCw + cx0, lastRow, lastRow + span);
					dst.v.copyWithin(y * codedCw + cx0, lastRow, lastRow + span);
				}
			}
		}
	}
}

function maskBounds(mask: Uint8Array, mbWidth: number, mbHeight: number): MacroblockArea | null {
	let x0 = mbWidth;
	let y0 = mbHeight;
	let x1 = -1;
	let y1 = -1;
	for (let y = 0; y < mbHeight; y++) {
		const row = y * mbWidth;
		for (let x = 0; x < mbWidth; x++) {
			if (mask[row + x] === 0) continue;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
		}
	}
	return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

export class PartialAvcEncoder {
	readonly mbWidth: number;
	readonly mbHeight: number;
	readonly mbCount: number;
	readonly keyFrameIntervalFrames: number;
	private readonly sps: ParsedSps;
	private readonly pps: ParsedPps;
	private readonly picture: PictureSyntax;
	private readonly target: Planes;
	private readonly ref: Planes;
	private readonly out: Planes;
	private readonly masksAddr: number;
	private readonly masksBytes: number;
	private readonly unchangedAddr: number;
	private readonly borderAddr: number;
	private readonly deblockAddr: number;
	private readonly changedAddr: number;
	private readonly copyInAddr: number;
	private readonly copyBackAddr: number;
	private readonly unchanged: Uint8Array;
	private readonly borderTouched: Uint8Array;
	private readonly deblockMask: Uint8Array;
	private readonly changedMask: Uint8Array;
	private readonly copyBackMask: Uint8Array;
	private readonly copyTargetMask: Uint8Array;
	private motionAddr = 0;
	private motionView: Int16Array | null = null;
	private disposed = false;

	private readonly baseQp: number;
	private readonly minQp: number;
	private readonly maxQp: number;
	private readonly bitsPerFrame: number;
	private currentQp: number;
	private bufferBits = 0;
	private readonly maxBufferBits: number;

	private sourceFrameNum = 0;
	private pocInGop = 0;
	private framesSinceKey = 0;
	private hasReference = false;
	private cachedKeySlice: Uint8Array | null = null;
	private cachedKeyQp = 20;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly inputIndex: number,
		readonly width: number,
		readonly height: number,
		options: PartialEncoderOptions
	) {
		const params = partialEncoderParams(width, height);
		this.sps = params.sps;
		this.pps = params.pps;
		this.mbWidth = params.sps.mbWidth;
		this.mbHeight = params.sps.mbHeight;
		this.mbCount = this.mbWidth * this.mbHeight;
		this.keyFrameIntervalFrames = options.keyFrameIntervalFrames ?? PARTIAL_KEYFRAME_INTERVAL;

		const qpRange = QUALITY_QP[options.quality ?? 'high'];
		this.baseQp = qpRange.base;
		this.minQp = qpRange.min;
		this.maxQp = qpRange.max;
		this.currentQp = qpRange.base;
		this.bitsPerFrame = Math.max(10_000, options.bitrate / Math.max(1, options.fps));
		this.maxBufferBits = this.bitsPerFrame * Math.max(15, Math.round(options.fps * 1.5));

		this.picture = new PictureSyntax(this.mbWidth, this.mbHeight, 128);
		this.target = createPlanes(this.mbWidth, this.mbHeight);
		this.ref = createPlanes(this.mbWidth, this.mbHeight);
		this.out = createPlanes(this.mbWidth, this.mbHeight);

		// Six mbCount-byte masks allocated together in shared WASM memory.
		const stride = (this.mbCount + 63) & ~63;
		this.masksBytes = stride * 6;
		this.masksAddr = allocate(this.masksBytes, true);
		this.unchangedAddr = this.masksAddr;
		this.borderAddr = this.masksAddr + stride;
		this.deblockAddr = this.masksAddr + stride * 2;
		this.changedAddr = this.masksAddr + stride * 3;
		this.copyInAddr = this.masksAddr + stride * 4;
		this.copyBackAddr = this.masksAddr + stride * 5;
		this.unchanged = bytesAt(this.unchangedAddr, this.mbCount);
		this.borderTouched = bytesAt(this.borderAddr, this.mbCount);
		this.deblockMask = bytesAt(this.deblockAddr, this.mbCount);
		this.changedMask = bytesAt(this.changedAddr, this.mbCount);
		this.copyBackMask = bytesAt(this.copyBackAddr, this.mbCount);
		this.copyTargetMask = new Uint8Array(this.mbCount);
	}

	/** Exact deblocked reference planes matching what decoders hold (for tests). */
	get referencePlanes(): Planes {
		return this.ref;
	}

	/** Frames encoded since the last IDR picture. */
	get gopPosition(): number {
		return this.framesSinceKey;
	}

	/** Whether a cached IDR slice is available for zero-cost keyframe repeats during static holds. */
	get hasCachedKey(): boolean {
		return this.cachedKeySlice !== null;
	}

	/** Encode an IDR key frame from tight I420 planes. */
	encodeKeyFrame(i420: Uint8Array, state: JoinState): PartialEncodeResult {
		copyI420IntoPlanes(i420, this.width, this.height, this.target);
		const qp = Math.max(this.minQp, this.currentQp - 1);
		const k = kernel();
		setParameters(this.pps);
		setGrowth(this.picture);
		k.encodeKeySlice(this.picture.address, planesAddress(this.target), planesAddress(this.ref), qp);
		this.borderTouched.fill(0);
		const header = this.makeHeader(true, qp, 0, 0, 0);
		deblockPicture(this.picture, [header], this.pps, [], this.ref);
		const sliceData = writeSliceData(this.picture, header, this.sps, this.pps, 0, 0, this.mbCount);
		// Cache slice data in case a long static hold repeats this exact IDR at key frame cadence.
		this.cachedKeySlice = sliceData.slice();
		this.cachedKeyQp = qp;
		const packet = this.wrapSlice(header, sliceData, state, 0);
		this.sourceFrameNum = 0;
		this.pocInGop = 0;
		this.framesSinceKey = 1;
		this.hasReference = true;
		this.updateRateControl(packet.byteLength * 8, true);
		return { packet, type: 'key', codedMacroblocks: this.mbCount };
	}

	/**
	 * Re-emit the cached IDR key frame when a static hold reaches the key frame interval, without
	 * re-encoding any macroblocks. Keeps `ref` intact.
	 */
	repeatKeyFrame(state: JoinState): PartialEncodeResult {
		if (!this.cachedKeySlice) throw new Error('No key frame available to repeat.');
		const header = this.makeHeader(true, this.cachedKeyQp, 0, 0, 0);
		const packet = this.wrapSlice(header, this.cachedKeySlice, state, 0);
		this.sourceFrameNum = 0;
		this.pocInGop = 0;
		this.framesSinceKey = 1;
		this.updateRateControl(packet.byteLength * 8, true);
		return { packet, type: 'key', codedMacroblocks: 0 };
	}

	/**
	 * Emit an all-P_SKIP frame repeating the current reference picture with zero decode/draw/encode.
	 * Uses a cached IDR reset if `framesSinceKey` hits the key frame interval and a key cache exists.
	 */
	encodeSkipFrame(state: JoinState): PartialEncodeResult {
		if (!this.hasReference) throw new Error('Cannot emit a skip frame before a key frame.');
		const nextPoc = this.pocInGop + 2;
		const pocDelta = nextPoc - state.outputRefPoc;
		if (
			this.cachedKeySlice &&
			(this.framesSinceKey >= this.keyFrameIntervalFrames || pocDelta >= MAX_POC_DELTA)
		) {
			return this.repeatKeyFrame(state);
		}
		// Non-reference all-P_SKIP: does not advance frame_num or disturb the reference picture.
		const packet = this.joiner.writeSkipPicture(this.inputIndex, state, 0, nextPoc, [], 0);
		this.pocInGop = nextPoc;
		this.framesSinceKey++;
		this.updateRateControl(packet.byteLength * 8, false);
		return { packet, type: 'delta', codedMacroblocks: 0 };
	}

	/**
	 * Encode a frame given damage hints. Emits an IDR on key frame intervals, a zero-cost all-P_SKIP
	 * when nothing changed, or a sparse CABAC P-slice coding only the changed macroblocks.
	 */
	encodeDeltaFrame(
		i420: Uint8Array,
		hints: FrameHints,
		state: JoinState,
		forceKey = false
	): PartialEncodeResult {
		if (!this.hasReference || forceKey || this.framesSinceKey >= this.keyFrameIntervalFrames) {
			return this.encodeKeyFrame(i420, state);
		}
		if (this.pocInGop + 2 - state.outputRefPoc >= MAX_POC_DELTA) {
			return this.encodeKeyFrame(i420, state);
		}

		// Copy only dirty and border-touched macroblocks from `i420` into `target`.
		const { unchanged: hintUnchanged } = hints;
		let anyDirty = false;
		for (let mb = 0; mb < this.mbCount; mb++) {
			const u = hintUnchanged[mb]!;
			this.unchanged[mb] = u;
			const need = u === 0 || this.borderTouched[mb] !== 0 ? 1 : 0;
			this.copyTargetMask[mb] = need;
			if (need !== 0) anyDirty = true;
		}
		if (!anyDirty) return this.encodeSkipFrame(state);

		copyI420IntoPlanes(i420, this.width, this.height, this.target, this.copyTargetMask);

		let motionPtr = 0;
		if (hints.motion) {
			if (this.motionAddr === 0) {
				this.motionAddr = allocate(this.mbCount * 4, false);
				this.motionView = shortsAt(this.motionAddr, this.mbCount * 2);
			}
			this.motionView!.set(hints.motion.subarray(0, this.mbCount * 2));
			motionPtr = this.motionAddr;
		}

		const qp = this.currentQp;
		const k = kernel();
		setParameters(this.pps);
		setGrowth(this.picture);
		const coded = k.encodeDeltaSlice(
			this.picture.address,
			planesAddress(this.target),
			planesAddress(this.ref),
			planesAddress(this.out),
			this.unchangedAddr,
			this.borderAddr,
			motionPtr,
			qp,
			this.deblockAddr,
			this.changedAddr,
			this.copyInAddr
		);
		if (coded === 0) return this.encodeSkipFrame(state);

		// A new coded P-frame invalidates the cached IDR (picture contents changed).
		this.cachedKeySlice = null;
		const nextFrameNum = (this.sourceFrameNum + 1) & 0xffff;
		const nextPoc = this.pocInGop + 2;
		const header = this.makeHeader(false, qp, nextFrameNum, nextPoc & 0xffff, 0);
		const area = maskBounds(this.deblockMask, this.mbWidth, this.mbHeight);
		if (area) {
			deblockPicture(
				this.picture,
				[header],
				this.pps,
				[[this.ref]],
				this.out,
				area,
				this.deblockMask
			);
		}
		k.finishPartialMasks(
			this.changedAddr,
			this.copyBackAddr,
			this.borderAddr,
			this.mbWidth,
			this.mbHeight
		);
		k.copyMacroblocks(planesAddress(this.out), planesAddress(this.ref), this.copyBackAddr);

		const sliceData = writeSliceData(this.picture, header, this.sps, this.pps, 0, 0, this.mbCount);
		const packet = this.wrapSlice(header, sliceData, state, nextPoc);
		this.sourceFrameNum = nextFrameNum;
		this.pocInGop = nextPoc;
		this.framesSinceKey++;
		this.updateRateControl(packet.byteLength * 8, false);
		return { packet, type: 'delta', codedMacroblocks: coded };
	}

	/** Release WASM kernel allocations. */
	release(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.picture.release();
		releasePlanes(this.target);
		releasePlanes(this.ref);
		releasePlanes(this.out);
		release(this.masksAddr, this.masksBytes);
		if (this.motionAddr !== 0) {
			release(this.motionAddr, this.mbCount * 4);
			this.motionAddr = 0;
			this.motionView = null;
		}
		this.cachedKeySlice = null;
		releaseScratchIfIdle();
	}

	private makeHeader(
		idr: boolean,
		qp: number,
		frameNum: number,
		pocLsb: number,
		disableDeblocking: 0 | 1 | 2
	): SliceHeader {
		return {
			nalType: idr ? 5 : 1,
			nalRefIdc: idr ? 3 : 2,
			firstMb: 0,
			type: idr ? 2 : 0,
			ppsId: 0,
			frameNum,
			idrPicId: 0,
			pocLsb,
			deltaPocBottom: 0,
			deltaPoc0: 0,
			deltaPoc1: 0,
			redundantPicCnt: 0,
			numRefIdx: idr ? 0 : 1,
			refListModifications: [],
			noOutputOfPriorPics: false,
			longTermReference: false,
			cabacInitIdc: 0,
			qp,
			disableDeblocking,
			alphaOffset: 0,
			betaOffset: 0,
			dataBit: 0
		};
	}

	private wrapSlice(
		header: SliceHeader,
		sliceData: Uint8Array,
		state: JoinState,
		explicitPoc: number
	): Uint8Array {
		const writer = this.joiner.startPicture(this.inputIndex, state, explicitPoc);
		writer.startSlice(header).appendBits(sliceData, 0, sliceData.length * 8);
		writer.endSlice();
		return writer.finish();
	}

	private updateRateControl(bits: number, isKey: boolean): void {
		// Allow key frames to amortise over a short window without spiking subsequent delta QP.
		const excess = isKey ? Math.max(0, bits - this.bitsPerFrame * 6) : bits - this.bitsPerFrame;
		this.bufferBits = Math.max(0, Math.min(this.maxBufferBits * 2, this.bufferBits + excess));
		if (this.bufferBits > this.maxBufferBits * 0.85) {
			this.currentQp = Math.min(this.maxQp, this.currentQp + 2);
		} else if (this.bufferBits > this.maxBufferBits * 0.5) {
			this.currentQp = Math.min(this.maxQp, this.currentQp + 1);
		} else if (this.bufferBits < this.maxBufferBits * 0.15 && this.currentQp > this.baseQp) {
			this.currentQp = Math.max(this.baseQp, this.currentQp - 1);
		}
	}
}
