/**
 * Splices linear fade transitions (crossfades and clip fade-in/out to black) directly in WASM,
 * decoding only the touched GOP frames from the source AVC streams, applying any monochrome tone
 * map, blending with exact `fadeScale`/`fadeWeight` math, and encoding 1 IDR + zero-MV P-frames.
 */
import { EncodedPacketSink, type EncodedPacket, type InputVideoTrack } from 'mediabunny';
import type { SpliceFade } from '../splice-plan';
import { SAME_TIME } from '../../media/render-plan';
import { fadeScale, fadeWeight } from '../../transitions/renderers/basic';
import { nalType, packetNals, unescapeNal } from './bits.ts';
import { deblockPicture } from './deblock.ts';
import { kernel, setGrowth } from './kernel/kernel.ts';
import { releaseScratchIfIdle } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import { copyMacroblocks } from './overlay-encoder.ts';
import { unsupportedEdit } from './parameter-sets.ts';
import {
	COEFS_PER_MB,
	createPlanes,
	I_16X16,
	P_16X16,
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
import type { ToneMap } from './tone-map.ts';

const TIME_TOLERANCE = 1e-6;
const NAL_IDR = 5;
const DISSOLVE_QP = 18;

function isIdrPacket(packet: EncodedPacket, lengthSize: number): boolean {
	for (const nal of packetNals(packet.data, lengthSize)) {
		const type = nalType(nal);
		if (type >= 1 && type <= 5) return type === NAL_IDR;
	}
	return false;
}

/**
 * Forward-only WASM H.264 decoder over one non-reordered CABAC AVC source clip, decoding only the
 * packets needed to reach each requested timestamp in ascending order.
 */
class AvcFrameStepper {
	private readonly lengthSize: number;
	private readonly mbWidth: number;
	private readonly mbHeight: number;
	private readonly mbCount: number;
	private readonly srcPic: PictureSyntax;
	private readonly pool: Planes[] = [];
	private readonly refs = new Map<number, Planes>();
	private tracker: ReferencePictures<number> | null = null;
	private iter: AsyncGenerator<EncodedPacket, void, unknown> | null = null;
	private peeked: EncodedPacket | null = null;
	private decodedIndex = -1;
	private currentPlanes: Planes | null = null;
	private currentTimestamp = -Infinity;
	sps!: SequenceParameters;
	pps!: PictureParameters;
	firstHeader!: SliceHeader;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly inputIndex: number,
		private readonly keyStart: number
	) {
		this.lengthSize = joiner.inputs[inputIndex]!.lengthSize;
		this.mbWidth = joiner.sps.mbWidth;
		this.mbHeight = joiner.sps.mbHeight;
		this.mbCount = this.mbWidth * this.mbHeight;
		this.srcPic = new PictureSyntax(this.mbWidth, this.mbHeight, 0);
	}

	async open(track: InputVideoTrack): Promise<void> {
		const sink = new EncodedPacketSink(track);
		const key = await sink.getKeyPacket(this.keyStart + TIME_TOLERANCE);
		if (!key || !isIdrPacket(key, this.lengthSize)) {
			throw new StreamJoinError('Transition source has no IDR key frame.');
		}
		this.iter = sink.packets(key);
		this.peeked = await this.nextPacket();
	}

	private async nextPacket(): Promise<EncodedPacket | null> {
		if (!this.iter) return null;
		const res = await this.iter.next();
		return res.done ? null : res.value;
	}

	private acquirePlanes(): Planes {
		for (const p of this.pool) {
			let inUse = p === this.currentPlanes;
			if (!inUse) {
				for (const held of this.refs.values()) {
					if (held === p) {
						inUse = true;
						break;
					}
				}
			}
			if (!inUse) return p;
		}
		const fresh = createPlanes(this.mbWidth, this.mbHeight);
		this.pool.push(fresh);
		return fresh;
	}

	private decodeOne(packet: EncodedPacket): void {
		const input = this.joiner.inputs[this.inputIndex]!;
		const slices: Array<{ nal: Uint8Array; header: SliceHeader; references: number[] }> = [];
		let ppsId = -1;
		let pps!: PictureParameters;
		let sps!: SequenceParameters;

		for (const nal of packetNals(packet.data, this.lengthSize)) {
			const type = nalType(nal);
			if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
			if (type !== 1 && type !== 5) continue;
			const head = unescapeNal(nal, 1024);
			const id = slicePpsId(head);
			if (ppsId >= 0 && id !== ppsId) {
				throw new StreamJoinError('The slices of a picture have different settings.');
			}
			if (ppsId < 0) {
				const found = input.pps.get(id);
				if (!found) throw new StreamJoinError('A slice uses unknown settings.');
				const refusal = unsupportedEdit(found.sourceSps, found.source);
				if (refusal) throw new StreamJoinError(`The stream has ${refusal}.`);
				ppsId = id;
				pps = found.source;
				sps = found.sourceSps;
				this.sps = sps;
				this.pps = pps;
				this.tracker ??= new ReferencePictures<number>(sps);
			}
			const header = parseSliceHeader(head, sps, pps);
			if (!header || header.type === 1) {
				throw new StreamJoinError('Transition decoding only supports I and P slices.');
			}
			if (hasActivePredWeights(header.predWeightTable)) {
				throw new StreamJoinError('The stream uses weighted prediction.');
			}
			if (slices.length === 0) {
				if (header.firstMb !== 0) throw new StreamJoinError('A picture is incomplete.');
				this.tracker!.start(header);
				this.firstHeader ??= header;
			}
			slices.push({ nal, header, references: this.tracker!.list(header) });
		}
		if (slices.length === 0) throw new StreamJoinError('A packet has no picture.');

		this.srcPic.reset();
		this.srcPic.reserveCoefLevels(
			Math.min(this.mbCount * COEFS_PER_MB, packet.data.length * 16 + 16384)
		);
		const headers: SliceHeader[] = [];
		const refLists: Planes[][] = [];
		for (const [sliceIdx, { nal, header, references }] of slices.entries()) {
			const rbsp = unescapeNal(nal);
			const end = parseSliceData(rbsp, header, sps, pps, this.srcPic, sliceIdx);
			const expectedEnd = slices[sliceIdx + 1]?.header.firstMb ?? this.mbCount;
			if (end !== expectedEnd) throw new StreamJoinError('A picture is incomplete.');
			headers.push(header);
			refLists.push(
				references.map((idx) => {
					const refPlanes = this.refs.get(idx);
					if (!refPlanes) throw new StreamJoinError('A transition reference frame is missing.');
					return refPlanes;
				})
			);
		}
		const target = this.acquirePlanes();
		reconstructSamples(this.srcPic, pps, refLists, target);
		this.srcPic.releaseCoefs();
		deblockPicture(this.srcPic, headers, pps, refLists, target);

		const picIdx = ++this.decodedIndex;
		this.tracker!.finish(slices[0]!.header, picIdx);
		this.currentPlanes = target;
		this.currentTimestamp = packet.timestamp;
		if (slices[0]!.header.nalRefIdc !== 0) {
			this.refs.set(picIdx, target);
		}
		for (const id of [...this.refs.keys()]) {
			if (!this.tracker!.uses(id)) this.refs.delete(id);
		}
	}

	/** Advance to the latest picture at or before `targetTime + SAME_TIME`. */
	async frameAt(targetTime: number): Promise<Planes> {
		const limit = targetTime + SAME_TIME;
		while (this.peeked && (this.currentPlanes === null || this.peeked.timestamp <= limit)) {
			const pkt = this.peeked;
			if (pkt.timestamp < this.currentTimestamp - TIME_TOLERANCE) {
				throw new StreamJoinError('Transition source has reordered frames.');
			}
			this.decodeOne(pkt);
			this.peeked = await this.nextPacket();
		}
		if (!this.currentPlanes) {
			throw new StreamJoinError('Transition source ran out of pictures.');
		}
		return this.currentPlanes;
	}

	async close(): Promise<void> {
		if (this.iter) {
			await this.iter.return().catch(() => undefined);
			this.iter = null;
		}
		this.srcPic.release();
		this.refs.clear();
		this.currentPlanes = null;
		for (const p of this.pool) releasePlanes(p);
		this.pool.length = 0;
	}
}

export interface TransitionPacket {
	data: Uint8Array<ArrayBuffer>;
	type: 'key' | 'delta';
	timestamp: number;
	duration: number;
}

/**
 * Decode, grade, blend, and WASM-encode a linear fade transition (crossfade or clip fade to black).
 * Throws `StreamJoinError` on unsupported streams so the caller can fall back cleanly to rendering.
 */
export async function spliceFadeTransition(
	joiner: StreamJoiner,
	videoTrack: (mediaId: string) => Promise<InputVideoTrack | null>,
	fade: SpliceFade,
	firstFrame: number,
	fps: number,
	state: JoinState,
	onFrame: () => void
): Promise<TransitionPacket[]> {
	const count = fade.values.length;
	if (count === 0) return [];
	const { outgoing, incoming } = fade;
	const { mbWidth, mbHeight } = joiner.sps;
	const mbCount = mbWidth * mbHeight;

	const outTrack = await videoTrack(outgoing.mediaId);
	if (!outTrack) throw new StreamJoinError('Transition outgoing source has no video.');
	const inTrack = incoming ? await videoTrack(incoming.mediaId) : null;
	if (incoming && !inTrack) throw new StreamJoinError('Transition incoming source has no video.');

	const stepA = new AvcFrameStepper(joiner, outgoing.input, outgoing.keyStart);
	const stepB = incoming ? new AvcFrameStepper(joiner, incoming.input, incoming.keyStart) : null;
	const toneA: ToneMap | null = outgoing.tone ?? null;
	const toneB: ToneMap | null = incoming?.tone ?? null;

	const gradedA = toneA ? createPlanes(mbWidth, mbHeight) : null;
	const gradedB = toneB ? createPlanes(mbWidth, mbHeight) : null;
	const blended = createPlanes(mbWidth, mbHeight);
	let prevOut = createPlanes(mbWidth, mbHeight);
	let curOut = createPlanes(mbWidth, mbHeight);
	const outPic = new PictureSyntax(mbWidth, mbHeight, 0);

	try {
		await stepA.open(outTrack);
		if (stepB && inTrack) await stepB.open(inTrack);

		const wasm = kernel();
		const packets: TransitionPacket[] = [];
		const outInput = outgoing.input;
		let lastSrcA: Planes | null = null;
		let lastSrcB: Planes | null = null;

		for (let i = 0; i < count; i++) {
			const srcA = await stepA.frameAt(outgoing.sourceTimes[i]!);
			let planeA = srcA;
			if (toneA && gradedA) {
				if (srcA !== lastSrcA) {
					applyTonePlanes(toneA, srcA, gradedA);
					lastSrcA = srcA;
				}
				planeA = gradedA;
			}

			let planeB: Planes | null = null;
			if (stepB && incoming) {
				const srcB = await stepB.frameAt(incoming.sourceTimes[i]!);
				planeB = srcB;
				if (toneB && gradedB) {
					if (srcB !== lastSrcB) {
						applyTonePlanes(toneB, srcB, gradedB);
						lastSrcB = srcB;
					}
					planeB = gradedB;
				}
			}

			const sps = stepA.sps;
			const visW = sps.mbWidth * 16 - sps.crop.left - sps.crop.right;
			const visH = sps.mbHeight * 16 - sps.crop.top - sps.crop.bottom;
			const value = Math.max(0, Math.min(1, fade.values[i]!));
			if (fade.kind === 'crossfade' && planeB) {
				const scaleAQ16 = Math.round(fadeScale(value, true) * 65536);
				const scaleBQ16 = Math.round(fadeScale(value, false) * 65536);
				const alphaAQ8 = Math.round(fadeWeight(value, true) * 256);
				wasm.scaleAndBlendPlanes(
					planesAddress(planeA),
					planesAddress(planeB),
					planesAddress(blended),
					scaleAQ16,
					scaleBQ16,
					alphaAQ8,
					visW,
					visH
				);
			} else {
				const alphaAQ8 = Math.round(value * 256);
				wasm.scaleAndBlendPlanes(
					planesAddress(planeA),
					0,
					planesAddress(blended),
					65536,
					65536,
					alphaAQ8,
					visW,
					visH
				);
			}

			const pps = stepA.pps;
			const baseHeader = stepA.firstHeader;
			const poc = i * 2;
			let encoded: Uint8Array;

			if (i === 0) {
				outPic.reset();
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
				outPic.reserveCoefLevels(mbCount * 64 + 16384);
				setParameters(pps);
				setGrowth(outPic);
				wasm.encodeColorSlice(
					0,
					outPic.address,
					planesAddress(blended),
					planesAddress(prevOut),
					0,
					mbCount,
					DISSOLVE_QP,
					0,
					0,
					1,
					0
				);
				const idrHeader: SliceHeader = {
					...baseHeader,
					nalType: 5,
					nalRefIdc: Math.max(1, baseHeader.nalRefIdc),
					firstMb: 0,
					type: 2,
					frameNum: 0,
					idrPicId: 0,
					pocLsb: 0,
					deltaPocBottom: 0,
					numRefIdx: 0,
					numRefIdxL1: undefined,
					refListModifications: [],
					refListModificationsL1: undefined,
					predWeightTable: undefined,
					marking: undefined,
					longTermReference: false,
					noOutputOfPriorPics: false,
					qp: DISSOLVE_QP,
					disableDeblocking: 0,
					alphaOffset: 0,
					betaOffset: 0
				};
				const data = writeSliceData(outPic, idrHeader, sps, pps, 0, 0, mbCount);
				const writer = joiner.startPicture(outInput, state, poc);
				writer.startSlice(idrHeader).appendBits(data, 0, data.length * 8);
				writer.endSlice();
				encoded = writer.finish();
				outPic.releaseCoefs();
				deblockPicture(outPic, [idrHeader], pps, [[]], prevOut);
			} else {
				// Zero-MV P-frame predicting from `prevOut`.
				copyMacroblocks(prevOut, curOut);
				outPic.reset();
				outPic.kind.fill(P_16X16);
				outPic.slice.fill(0);
				outPic.ref.fill(0);
				outPic.mv.fill(0);
				outPic.sub.fill(0);
				outPic.intraChromaMode.fill(0);
				outPic.transform8x8.fill(0);
				outPic.cbp.fill(0);
				outPic.nonZero.fill(0);
				outPic.coefStart.fill(-1);
				outPic.reserveCoefLevels(mbCount * 32 + 8192);
				setParameters(pps);
				setGrowth(outPic);
				wasm.encodeColorSlice(
					0,
					outPic.address,
					planesAddress(blended),
					planesAddress(curOut),
					0,
					mbCount,
					DISSOLVE_QP,
					0,
					0,
					0,
					0
				);
				const maxFn = 1 << sps.log2MaxFrameNum;
				const maxPocLsb = 1 << sps.log2MaxPocLsb;
				const pHeader: SliceHeader = {
					...baseHeader,
					nalType: 1,
					nalRefIdc: Math.max(1, baseHeader.nalRefIdc),
					firstMb: 0,
					type: 0,
					frameNum: i % maxFn,
					pocLsb: poc % maxPocLsb,
					deltaPocBottom: 0,
					numRefIdx: 1,
					numRefIdxL1: undefined,
					refListModifications: [],
					refListModificationsL1: undefined,
					predWeightTable: pps.weightedPred
						? { lumaLog2WeightDenom: 0, chromaLog2WeightDenom: 0, l0: [{}], l1: [] }
						: undefined,
					marking: undefined,
					longTermReference: false,
					noOutputOfPriorPics: false,
					cabacInitIdc: 0,
					qp: DISSOLVE_QP,
					disableDeblocking: 0,
					alphaOffset: 0,
					betaOffset: 0
				};
				deblockPicture(outPic, [pHeader], pps, [[prevOut]], curOut);
				const data = writeSliceData(outPic, pHeader, sps, pps, 0, 0, mbCount);
				const writer = joiner.startPicture(outInput, state, poc);
				writer.startSlice(pHeader).appendBits(data, 0, data.length * 8);
				writer.endSlice();
				encoded = writer.finish();
				outPic.releaseCoefs();
				[prevOut, curOut] = [curOut, prevOut];
			}

			packets.push({
				data: new Uint8Array(encoded),
				type: i === 0 ? 'key' : 'delta',
				timestamp: (firstFrame + i) / fps,
				duration: 1 / fps
			});
			onFrame();
		}
		return packets;
	} finally {
		await stepA.close();
		if (stepB) await stepB.close();
		if (gradedA) releasePlanes(gradedA);
		if (gradedB) releasePlanes(gradedB);
		releasePlanes(blended);
		releasePlanes(prevOut);
		releasePlanes(curOut);
		outPic.release();
		releaseScratchIfIdle();
	}
}

function applyTonePlanes(tone: ToneMap, src: Planes, dst: Planes): void {
	const lut = tone.luma;
	const sY = src.y;
	const dY = dst.y;
	for (let i = 0; i < sY.length; i++) dY[i] = lut[sY[i]!]!;
	dst.u.fill(128);
	dst.v.fill(128);
}
