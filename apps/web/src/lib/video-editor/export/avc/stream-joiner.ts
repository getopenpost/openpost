/**
 * Joins H.264 streams from different encoders into one stream with a single SPS.
 *
 * Only slice headers are rewritten. The compressed macroblocks are copied bit for bit, so joining
 * loses nothing and costs almost nothing. A picture can also mix copied slices with new ones.
 *
 * CAVLC slice data does not start on a byte boundary, but the samples of an I_PCM macroblock inside
 * it do. So a rewritten CAVLC header keeps its length modulo 8. The output's counters and PPS ids
 * are chosen for that, and a slice whose header cannot do it is refused.
 */

import {
	BitWriter,
	escapeNal,
	joinNals,
	nalType,
	packetNals,
	rbspStopBit,
	ueLength,
	unescapeNal
} from './bits.ts';
import {
	buildAvcC,
	codecString,
	levelForDpb,
	maxDpbFrames,
	needsHighProfile,
	parseAvcC,
	parsePps,
	parseSps,
	UNSPECIFIED_COLOUR,
	unsupportedStream,
	writePps,
	writeSps,
	type AvcConfig,
	type ParsedPps,
	type ParsedSps
} from './parameter-sets.ts';
import {
	parseSliceHeader,
	slicePpsId,
	writeSliceHeader,
	type ParsedSliceHeader
} from './slice-header.ts';
import type {
	PictureParameters,
	PredWeightTable,
	SequenceParameters,
	SliceHeader
} from './stream-types.ts';

/** Flat PPS scaling weights registered up front so every segment shares the same avcC. */
export interface ScaledPpsSpec {
	input: number;
	scaling: { y: number; u: number; v: number };
}

/** Optional overrides when copying or writing a slice into a PictureWriter. */
export interface SliceWriteOptions {
	scaling?: { y: number; u: number; v: number };
	predWeightTable?: PredWeightTable;
}

/** The streams or a picture cannot be joined. The message says why; the caller renders instead. */
export class StreamJoinError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'StreamJoinError';
	}
}

const NAL_SLICE = 1;
const NAL_PARTITION_A = 2;
const NAL_PARTITION_C = 4;
const NAL_IDR = 5;
const NAL_SPS = 7;
const NAL_PPS = 8;

/** Enough for any slice header, including full L0/L1 weight tables. */
const HEADER_BYTES = 2048;
/** Bits of frame_num and the picture order in the output, unless a CAVLC input needs one less. */
const COUNTER_BITS = 16;

/** rangeTabLPS (Table 9-44) for pure-TS CABAC all-skip repeat slices. */
const RANGE_LPS = new Uint8Array([
	128, 176, 208, 240, 128, 167, 197, 227, 128, 158, 187, 216, 123, 150, 178, 205, 116, 142, 169,
	195, 111, 135, 160, 185, 105, 128, 152, 175, 100, 122, 144, 166, 95, 116, 137, 158, 90, 110, 130,
	150, 85, 104, 123, 142, 81, 99, 117, 135, 77, 94, 111, 128, 73, 89, 105, 122, 69, 85, 100, 116,
	66, 80, 95, 110, 62, 76, 90, 104, 59, 72, 86, 99, 56, 69, 81, 94, 53, 65, 77, 89, 51, 62, 73, 85,
	48, 59, 69, 80, 46, 56, 66, 76, 43, 53, 63, 72, 41, 50, 59, 69, 39, 48, 56, 65, 37, 45, 54, 62,
	35, 43, 51, 59, 33, 41, 48, 56, 32, 39, 46, 53, 30, 37, 43, 50, 29, 35, 41, 48, 27, 33, 39, 45,
	26, 31, 37, 43, 24, 30, 35, 41, 23, 28, 33, 39, 22, 27, 32, 37, 21, 26, 30, 35, 20, 24, 29, 33,
	19, 23, 27, 31, 18, 22, 26, 30, 17, 21, 25, 28, 16, 20, 23, 27, 15, 19, 22, 25, 14, 18, 21, 24,
	14, 17, 20, 23, 13, 16, 19, 22, 12, 15, 18, 21, 12, 14, 17, 20, 11, 14, 16, 19, 11, 13, 15, 18,
	10, 12, 15, 17, 10, 12, 14, 16, 9, 11, 13, 15, 9, 11, 12, 14, 8, 10, 12, 14, 8, 9, 11, 13, 7, 9,
	11, 12, 7, 9, 10, 12, 7, 8, 10, 11, 6, 8, 9, 11, 6, 7, 9, 10, 6, 7, 8, 9, 2, 2, 2, 2
]);

/** transIdxLPS (Table 9-45). */
const NEXT_LPS = new Uint8Array([
	0, 0, 1, 2, 2, 4, 4, 5, 6, 7, 8, 9, 9, 11, 11, 12, 13, 13, 15, 15, 16, 16, 18, 18, 19, 19, 21, 21,
	22, 22, 23, 24, 24, 25, 26, 26, 27, 27, 28, 29, 29, 30, 30, 30, 31, 32, 32, 33, 33, 33, 34, 34,
	35, 35, 35, 36, 36, 36, 37, 37, 37, 38, 38, 63
]);

interface InputPps {
	source: ParsedPps;
	sourceSps: ParsedSps;
	output: ParsedPps;
}

export interface JoinInput {
	/** Length bytes before each NAL unit in this input's packets. */
	readonly lengthSize: number;
	readonly sps: ReadonlyMap<number, ParsedSps>;
	/** By the input's own PPS id. */
	readonly pps: ReadonlyMap<number, InputPps>;
}

/** Snapshot of one reference picture tracked across a DPB size mismatch. */
export interface JoinRef {
	readonly id: number;
	readonly frameNum: number;
	readonly outFrameNum: number;
	readonly poc: number;
	readonly longTerm: number;
}

/** Position in the output stream, carried from picture to picture. */
export interface JoinState {
	readonly segment: number;
	/** Input of the current group of pictures, -1 before the first one. */
	input: number;
	/** Of the last IDR picture, -1 before the first one. */
	idrPicId: number;
	/** frame_num of the last reference picture, in the input and in the output. */
	sourceRefFrameNum: number;
	refFrameNum: number;
	/** Pictures since the last IDR picture or reference reset. */
	pictures: number;
	/** Picture order of the input, for POC MSB wraparound and reorder checks. */
	sourcePocMsb: number;
	sourcePocLsb: number;
	idrSourcePoc: number;
	lastSourcePoc: number;
	/** Output POC of the last reference picture and of the picture just written. */
	outputRefPoc: number;
	lastOutputPoc: number;
	/** Reference pictures of the source and output when source maxRefFrames < joined maxRefFrames. */
	refs: readonly JoinRef[];
	outRefs: readonly JoinRef[];
	nextRefId: number;
}

/**
 * Start an output stream, or one segment of it. Segments that are rewritten apart from each other
 * are numbered in output order, because two IDR pictures in a row must not have the same id.
 */
export function createJoinState(segment = 0): JoinState {
	return {
		segment,
		input: -1,
		idrPicId: -1,
		sourceRefFrameNum: 0,
		refFrameNum: 0,
		pictures: 0,
		sourcePocMsb: 0,
		sourcePocLsb: 0,
		idrSourcePoc: 0,
		lastSourcePoc: -Infinity,
		outputRefPoc: 0,
		lastOutputPoc: 0,
		refs: [],
		outRefs: [],
		nextRefId: 1
	};
}

/** CABAC slice_data() for an all-P_SKIP P slice (cabac_init_idc = 0). */
export function encodeAllSkipCabac(mbCount: number, sliceQp: number): Uint8Array {
	const qp = Math.max(0, Math.min(51, sliceQp));
	// Context 11 (P mb_skip_flag with skipped neighbours): m = 23, n = 33 for cabac_init_idc = 0.
	const pre = Math.max(1, Math.min(126, ((23 * qp) >> 4) + 33));
	let pState = pre <= 63 ? 63 - pre : pre - 64;
	let valMps = pre <= 63 ? 0 : 1;
	let low = 0;
	let range = 510;
	let outstanding = 0;
	let firstBit = true;
	const writer = new BitWriter(Math.max(32, (mbCount >> 4) + 16));
	const putBit = (bit: number): void => {
		if (firstBit) firstBit = false;
		else writer.u(1, bit);
		while (outstanding > 0) {
			writer.u(1, 1 - bit);
			outstanding--;
		}
	};
	const renorm = (): void => {
		while (range < 256) {
			if (low < 256) putBit(0);
			else if (low >= 512) {
				low -= 512;
				putBit(1);
			} else {
				low -= 256;
				outstanding++;
			}
			range <<= 1;
			low <<= 1;
		}
	};
	for (let mb = 0; mb < mbCount; mb++) {
		const lps = RANGE_LPS[pState * 4 + ((range >> 6) & 3)]!;
		range -= lps;
		if (valMps === 1) {
			if (pState < 62) pState++;
		} else {
			low += range;
			range = lps;
			if (pState === 0) valMps = 1;
			pState = NEXT_LPS[pState]!;
		}
		renorm();
		range -= 2;
		if (mb === mbCount - 1) {
			low += range;
			range = 2;
			renorm();
			putBit((low >> 9) & 1);
			writer.u(2, ((low >> 7) & 2) | 1);
			writer.alignZero();
		} else {
			renorm();
		}
	}
	return writer.bytes().slice();
}

export class StreamJoiner {
	readonly inputs: readonly JoinInput[];
	/** The one SPS of the output. */
	readonly sps: ParsedSps;
	/** Output PPS by output id. Some ids may be unused. */
	readonly pps: readonly ParsedPps[];
	/** avcC record of the output. */
	readonly description: Uint8Array;
	/** Codec string of the output, such as `avc1.640028`. */
	readonly codec: string;
	private readonly cabacSkipCache = new Map<number, Uint8Array>();
	private readonly scaledPpsByKey = new Map<string, ParsedPps>();

	/**
	 * `descriptions` holds the avcC of every input. Optional `scaledPps` pre-allocates High-profile
	 * PPS entries with flat scaling lists so affine-graded P/B slices can copy bit for bit.
	 * Throws StreamJoinError when the inputs do not fit.
	 */
	constructor(descriptions: readonly Uint8Array[], scaledPps: readonly ScaledPpsSpec[] = []) {
		const configs = descriptions.map(readConfig);
		const baseSps = commonSps(configs);
		this.sps =
			scaledPps.length > 0 && baseSps.profileIdc < 100
				? { ...baseSps, profileIdc: 100, constraintFlags: 0 }
				: baseSps;
		const inputs = configs.map((config) => ({
			lengthSize: config.lengthSize,
			sps: new Map(config.sps.map((sps) => [sps.id, sps])),
			pps: new Map<number, InputPps>()
		}));
		const outputs: ParsedPps[] = [];
		const byContent = new Map<string, ParsedPps>();
		const allocateOutput = (wanted: WantedPps): ParsedPps => {
			const key = JSON.stringify(wanted);
			let output = byContent.get(key);
			if (!output) {
				output = { ...wanted.pps, id: freeId(outputs, wanted.idLength) };
				outputs[output.id] = output;
				byContent.set(key, output);
			}
			return output;
		};
		// CAVLC first, because only some ids suit it.
		for (const cabac of [false, true]) {
			for (const [index, config] of configs.entries()) {
				const { sps, pps } = inputs[index]!;
				for (const source of config.pps) {
					if (source.cabac !== cabac) continue;
					const sourceSps = sps.get(source.spsId)!;
					const output = allocateOutput(outputPps(source, sourceSps, this.sps));
					pps.set(source.id, { source, sourceSps, output });
				}
			}
		}
		for (const { input, scaling } of scaledPps) {
			const entry = inputs[input];
			if (!entry) continue;
			for (const [sourcePpsId, { source, sourceSps }] of entry.pps) {
				const wanted = outputPps(
					{ ...source, scalingWeights: { y: scaling.y, u: scaling.u, v: scaling.v } },
					sourceSps,
					this.sps
				);
				const output = allocateOutput(wanted);
				this.scaledPpsByKey.set(scaledKey(input, sourcePpsId, scaling), output);
			}
		}
		this.inputs = inputs;
		this.pps = outputs;
		const spsNal = writeSps(this.sps);
		this.description = buildAvcC(spsNal, Object.values(outputs).map(writePps));
		this.codec = codecString(spsNal);
	}

	/** Output PPS registered for `(input, sourcePpsId, scaling)`, or undefined if not registered. */
	scaledOutputPps(
		input: number,
		sourcePpsId: number,
		scaling: { y: number; u: number; v: number }
	): ParsedPps | undefined {
		return this.scaledPpsByKey.get(scaledKey(input, sourcePpsId, scaling));
	}

	/**
	 * Rewrite one packet (one picture) of an input for the output. Parameter sets, SEI, delimiters
	 * and filler are dropped. The result has 4 byte NAL lengths. Throws StreamJoinError when the
	 * picture cannot be joined, and RangeError when its data is damaged.
	 */
	rewritePacket(packet: Uint8Array, input: number, state: JoinState, poc?: number): Uint8Array {
		const picture = this.startPicture(input, state, poc);
		for (const nal of packetNals(packet, this.inputs[input]!.lengthSize)) {
			const type = nalType(nal);
			if (type === NAL_SLICE || type === NAL_IDR) picture.copySlice(nal);
			else if (type === NAL_SPS || type === NAL_PPS) this.checkInBand(nal, input);
			else if (type >= NAL_PARTITION_A && type <= NAL_PARTITION_C)
				throw new StreamJoinError('The stream uses data partitions.');
		}
		return picture.finish();
	}

	/** Build one output picture from copied and new slices of an input. */
	startPicture(input: number, state: JoinState, poc?: number): PictureWriter {
		return new PictureWriter(this, input, state, poc);
	}

	/**
	 * Write an all-P_SKIP picture copying a picture already in the output DPB. Works for both
	 * CABAC and CAVLC outputs without changing slice data of any other picture.
	 */
	writeSkipPicture(
		input: number,
		state: JoinState,
		sourcePpsId: number,
		poc: number,
		refMod: Array<[number, number]>,
		nalRefIdc = 0
	): Uint8Array {
		const found = this.inputs[input]?.pps.get(sourcePpsId);
		if (!found) throw new StreamJoinError('A slice uses unknown settings.');
		const { output } = found;
		const outputRange = 2 ** this.sps.log2MaxFrameNum;
		const frameNum = (state.refFrameNum + 1) & (outputRange - 1);
		let pocLsb = 0;
		if (this.sps.pocType === 0) {
			const pocRange = 2 ** this.sps.log2MaxPocLsb;
			const delta = poc - state.outputRefPoc;
			if (delta <= -(pocRange / 2) || delta > pocRange / 2) {
				throw new StreamJoinError('Picture order jump is too large.');
			}
			pocLsb = ((poc % pocRange) + pocRange) % pocRange;
		}
		const mbCount = this.sps.mbWidth * this.sps.mbHeight;
		const header: ParsedSliceHeader = {
			nalType: 1,
			nalRefIdc,
			firstMb: 0,
			type: 0,
			wholePicture: false,
			ppsId: output.id,
			frameNum,
			idrPicId: 0,
			pocLsb,
			deltaPocBottom: 0,
			deltaPoc0: 0,
			deltaPoc1: 0,
			redundantPicCnt: 0,
			numRefIdx: 1,
			numRefIdxCoded: false,
			refListModifications: refMod,
			predWeightTable: output.weightedPred
				? { lumaLog2WeightDenom: 0, chromaLog2WeightDenom: 0, l0: [{}], l1: [] }
				: undefined,
			noOutputOfPriorPics: false,
			longTermReference: false,
			cabacInitIdc: 0,
			qp: output.initQp,
			disableDeblocking: output.deblockingControl ? 1 : 0,
			alphaOffset: 0,
			betaOffset: 0,
			dataBit: 0
		};
		const writer = new BitWriter(64);
		writeSliceHeader(writer, header, this.sps, output);
		if (output.cabac) {
			writer.alignOne();
			let skipData = this.cabacSkipCache.get(output.initQp);
			if (!skipData) {
				skipData = encodeAllSkipCabac(mbCount, output.initQp);
				this.cabacSkipCache.set(output.initQp, skipData);
			}
			writer.appendBits(skipData, 0, skipData.length * 8);
		} else {
			writer.ue(mbCount);
			writer.rbspTrailing();
		}
		state.lastOutputPoc = poc;
		if (nalRefIdc !== 0) {
			state.refFrameNum = frameNum;
			state.outputRefPoc = poc;
		}
		return joinNals([escapeNal(writer.bytes())]);
	}

	/** A parameter set inside a packet may only repeat what the avcC already said. */
	private checkInBand(nal: Uint8Array, input: number): void {
		const known = this.inputs[input]!;
		let same: boolean;
		if (nalType(nal) === NAL_SPS) {
			const sps = parseSps(nal);
			same = JSON.stringify(sps) === JSON.stringify(known.sps.get(sps.id));
		} else {
			const pps = parsePps(nal);
			same = JSON.stringify(pps) === JSON.stringify(known.pps.get(pps.id)?.source);
		}
		if (!same) throw new StreamJoinError('The stream changes its settings part way through.');
	}
}

export class PictureWriter {
	private readonly nals: Uint8Array[] = [];
	private writer: BitWriter | null = null;
	private first: SliceHeader | null = null;
	private lastMb = -1;
	private frameNum = 0;
	private pocLsb = 0;
	private outputPoc = 0;
	private marking: Array<[number, number, number]> | undefined = undefined;
	private refsBefore: readonly JoinRef[] = [];
	private outRefsBefore: readonly JoinRef[] = [];
	private readonly joiner: StreamJoiner;
	private readonly input: number;
	private readonly state: JoinState;
	private readonly explicitPoc: number | undefined;

	constructor(joiner: StreamJoiner, input: number, state: JoinState, explicitPoc?: number) {
		this.joiner = joiner;
		this.input = input;
		this.state = state;
		this.explicitPoc = explicitPoc;
	}

	/** Copy a slice NAL unit of the input, with its header rewritten. */
	copySlice(nal: Uint8Array, options?: SliceWriteOptions): void {
		let raw = unescapeNal(nal, HEADER_BYTES);
		const { source, sourceSps } = this.parameterSets(slicePpsId(raw));
		const header = parseSliceHeader(raw, sourceSps, source);
		if (!header) throw new StreamJoinError('The stream has slices other than I, P and B.');
		if (header.type === 1 && sourceSps.direct8x8Inference !== this.joiner.sps.direct8x8Inference) {
			throw new StreamJoinError('The stream uses a different direct 8x8 inference setting.');
		}
		const writer = this.writeHeader(header, options);
		if (!source.cabac && ((writer.position - header.dataBit) & 7) !== 0) {
			throw new StreamJoinError('A slice header cannot keep its length.');
		}
		// From the first whole byte of data on, the bytes are the same in both streams. Which zeros
		// need escaping only depends on the bytes since the last non-zero one, so after the first
		// non-zero data byte the escaped bytes are the same too and can be copied as they are.
		const start = source.cabac ? (header.dataBit + 7) & ~7 : header.dataBit;
		let sync = (start + 7) >> 3;
		while (sync < raw.length && raw[sync] === 0) sync++;
		if (sync >= raw.length) {
			raw = unescapeNal(nal);
			while (sync < raw.length && raw[sync] === 0) sync++;
			if (rbspStopBit(raw) < start) throw new StreamJoinError('A slice has no data.');
		}
		const end = Math.min(sync + 1, raw.length);
		writer.appendBits(raw, start, end * 8);
		const head = escapeNal(writer.bytes());
		const tail = nal.subarray(escapedLength(nal, end));
		const out = new Uint8Array(head.length + tail.length);
		out.set(head);
		out.set(tail, head.length);
		this.nals.push(out);
		this.writer = null;
	}

	/**
	 * Start a new CABAC slice. `header` is in the input's terms, as parsed from its stream: the
	 * output's frame_num, ids and picture order replace the input's. Append slice_data() to the
	 * returned writer, which is already aligned, including the final stop bit, then call
	 * `endSlice()`. The output PPS allows `disableDeblocking` and the filter offsets.
	 */
	startSlice(header: SliceHeader, options?: SliceWriteOptions): BitWriter {
		if (!this.parameterSets(header.ppsId).output.cabac) {
			throw new StreamJoinError('New slices need CABAC.');
		}
		return this.writeHeader(header, options);
	}

	private writeHeader(
		header: SliceHeader & Partial<ParsedSliceHeader>,
		options?: SliceWriteOptions
	): BitWriter {
		if (this.writer) throw new StreamJoinError('The previous slice is not finished.');
		if (!this.first) {
			this.advance(header);
			this.first = header;
		} else if (
			header.nalType !== this.first.nalType ||
			header.frameNum !== this.first.frameNum ||
			header.idrPicId !== this.first.idrPicId ||
			header.pocLsb !== this.first.pocLsb
		) {
			throw new StreamJoinError('A packet holds more than one picture.');
		}
		if (header.firstMb <= this.lastMb) throw new StreamJoinError('Slices are out of order.');
		this.lastMb = header.firstMb;

		const { sourceSps, output: defaultOutput } = this.parameterSets(header.ppsId);
		let output = defaultOutput;
		if (options?.scaling) {
			const scaled = this.joiner.scaledOutputPps(this.input, header.ppsId, options.scaling);
			if (!scaled) throw new StreamJoinError('Scaled picture parameter set was not registered.');
			output = scaled;
		}
		const sourceRange = 2 ** sourceSps.log2MaxFrameNum;
		const outputRange = 2 ** this.joiner.sps.log2MaxFrameNum;
		const refListModifications = widenModifications(
			header.refListModifications,
			sourceRange,
			outputRange
		);
		const refListModificationsL1 =
			header.type === 1
				? widenModifications(header.refListModificationsL1 ?? [], sourceRange, outputRange)
				: undefined;

		// For CAVLC B slices when the joined DPB is larger, verify extra older refs do not alter L0/L1.
		if (
			header.type === 1 &&
			!output.cabac &&
			sourceSps.maxRefFrames < this.joiner.sps.maxRefFrames
		) {
			const srcLists = buildBLists(
				this.refsBefore,
				header.frameNum,
				sourceRange,
				this.outputPoc,
				header.numRefIdx,
				header.numRefIdxL1 ?? output.numRefIdxL1Default,
				header.refListModifications,
				header.refListModificationsL1 ?? []
			);
			const outLists = buildBLists(
				this.outRefsBefore,
				this.frameNum,
				outputRange,
				this.outputPoc,
				header.numRefIdx,
				header.numRefIdxL1 ?? output.numRefIdxL1Default,
				refListModifications,
				refListModificationsL1 ?? []
			);
			if (!sameLists(srcLists, outLists)) {
				throw new StreamJoinError(
					'The stream needs fewer reference pictures than the joined stream keeps.'
				);
			}
		}

		const writer = new BitWriter(HEADER_BYTES);
		writeSliceHeader(
			writer,
			{
				...header,
				ppsId: output.id,
				frameNum: this.frameNum,
				idrPicId: this.state.idrPicId,
				pocLsb: this.pocLsb,
				deltaPocBottom: 0,
				refListModifications,
				refListModificationsL1,
				predWeightTable: options?.predWeightTable ?? header.predWeightTable,
				marking: this.marking,
				noOutputOfPriorPics: false,
				// CABAC needs no particular length, and new slices may differ from the source's.
				wholePicture: !output.cabac && header.wholePicture,
				numRefIdxCoded: !output.cabac && header.numRefIdxCoded
			},
			this.joiner.sps,
			output
		);
		if (output.cabac) writer.alignOne();
		this.writer = writer;
		return writer;
	}

	/** Finish the slice from `startSlice`. Its data must already end with the stop bit. */
	endSlice(): void {
		if (!this.writer) throw new StreamJoinError('No slice was started.');
		this.writer.alignZero();
		this.nals.push(escapeNal(this.writer.bytes()));
		this.writer = null;
	}

	/** The finished packet, with 4 byte NAL lengths. */
	finish(): Uint8Array {
		if (this.writer) throw new StreamJoinError('The last slice is not finished.');
		if (this.nals.length === 0) throw new StreamJoinError('A packet has no picture.');
		return joinNals(this.nals);
	}

	private parameterSets(ppsId: number): InputPps {
		const found = this.joiner.inputs[this.input]!.pps.get(ppsId);
		if (!found) throw new StreamJoinError('A slice uses unknown settings.');
		return found;
	}

	/** Give the picture its place in the output, from its first slice. */
	private advance(header: SliceHeader): void {
		const { state } = this;
		const { sourceSps, output } = this.parameterSets(header.ppsId);
		if (header.nalType === NAL_IDR) {
			state.input = this.input;
			state.idrPicId = nextIdrPicId(state, header.idrPicId);
			resetReferences(state);
		} else if (state.input !== this.input) {
			throw new StreamJoinError('A segment does not start with an IDR picture.');
		}
		if (sourceSps.pocType === 0 && header.deltaPocBottom !== 0) {
			throw new StreamJoinError('The stream uses field picture order.');
		}
		const smallerDpb = sourceSps.maxRefFrames < this.joiner.sps.maxRefFrames;
		const manual = header.longTermReference || header.marking?.some(([op]) => op !== 5);
		// CAVLC headers cannot add synthetic MMCO 1, so manual reference management needs matching DPB size.
		if (manual && smallerDpb && !output.cabac) {
			throw new StreamJoinError('The stream manages its reference pictures by hand.');
		}

		const sourceRange = 2 ** sourceSps.log2MaxFrameNum;
		const outputRange = 2 ** this.joiner.sps.log2MaxFrameNum;
		// Steps larger than one are deliberate gaps (dropped temporal layers) and stay.
		const step = (header.frameNum - state.sourceRefFrameNum) & (sourceRange - 1);
		if (smallerDpb && header.nalType !== NAL_IDR && step > 1) {
			throw new StreamJoinError('The stream has frame number gaps with fewer references.');
		}
		this.frameNum = (state.refFrameNum + step) & (outputRange - 1);

		const { poc: sourcePoc, msb: sourcePocMsb } = this.computeSourcePoc(header, sourceSps);
		let outputPoc: number;
		if (this.explicitPoc !== undefined) {
			outputPoc = this.explicitPoc;
		} else if (sourceSps.pocType === 0) {
			outputPoc = sourcePoc - state.idrSourcePoc;
		} else {
			outputPoc = state.pictures * 2;
		}
		if (this.joiner.sps.pocType === 0) {
			const pocRange = 2 ** this.joiner.sps.log2MaxPocLsb;
			if (header.nalType !== NAL_IDR) {
				const delta = outputPoc - state.outputRefPoc;
				if (delta <= -(pocRange / 2) || delta > pocRange / 2) {
					throw new StreamJoinError('Picture order jump is too large.');
				}
			}
			this.pocLsb = ((outputPoc % pocRange) + pocRange) % pocRange;
		} else {
			this.pocLsb = 0;
		}
		this.outputPoc = outputPoc;
		state.lastOutputPoc = outputPoc;
		state.pictures++;

		this.refsBefore = state.refs;
		this.outRefsBefore = state.outRefs;
		this.marking = header.marking;

		if (header.nalRefIdc !== 0) {
			if (smallerDpb) {
				const refId = state.nextRefId++;
				const { nextRefs, dropped } = updateJoinRefs(
					state.refs,
					sourceSps.maxRefFrames,
					sourceRange,
					header,
					refId,
					header.frameNum,
					this.frameNum,
					outputPoc
				);
				if (output.cabac) {
					// Emit MMCO 1 for references that slid out in the source so the larger output DPB stays identical.
					if (header.nalType !== NAL_IDR && !header.marking && dropped.length > 0) {
						this.marking = dropped.map((ref) => [
							1,
							((this.frameNum - ref.outFrameNum) & (outputRange - 1)) - 1,
							0
						]);
					}
					state.refs = nextRefs;
					state.outRefs = nextRefs;
				} else {
					const { nextRefs: nextOut } = updateJoinRefs(
						state.outRefs,
						this.joiner.sps.maxRefFrames,
						outputRange,
						header,
						refId,
						this.frameNum,
						this.frameNum,
						outputPoc
					);
					state.refs = nextRefs;
					state.outRefs = nextOut;
				}
			}
			state.sourceRefFrameNum = header.frameNum;
			state.refFrameNum = this.frameNum;
			state.outputRefPoc = outputPoc;
			if (sourceSps.pocType === 0) {
				state.sourcePocMsb = sourcePocMsb;
				state.sourcePocLsb = header.pocLsb;
			}
			// Operation 5 makes this picture count as frame 0 and POC 0 for the ones after it.
			if (header.marking?.some(([op]) => op === 5)) {
				const keptRefs = state.refs;
				const keptOutRefs = state.outRefs;
				resetReferences(state);
				state.pictures = 1;
				state.refs = keptRefs;
				state.outRefs = keptOutRefs;
			}
		}
	}

	/** Compute signed source POC (8.2.1.1) and enforce order when the source promised no reordering. */
	private computeSourcePoc(header: SliceHeader, sps: ParsedSps): SourcePoc {
		if (sps.pocType !== 0) return { poc: 0, msb: 0 };
		const { state } = this;
		if (header.nalType === NAL_IDR) {
			state.idrSourcePoc = header.pocLsb;
			state.lastSourcePoc = header.pocLsb;
			return { poc: header.pocLsb, msb: 0 };
		}
		const size = 2 ** sps.log2MaxPocLsb;
		let msb = state.sourcePocMsb;
		const change = header.pocLsb - state.sourcePocLsb;
		if (change <= -size / 2) msb += size;
		else if (change > size / 2) msb -= size;
		const poc = msb + header.pocLsb;
		if (poc < state.idrSourcePoc) {
			throw new StreamJoinError('A picture comes before its key frame.');
		}
		if (sps.maxReorderFrames === 0 && poc <= state.lastSourcePoc) {
			throw new StreamJoinError('The stream has reordered frames.');
		}
		state.lastSourcePoc = poc;
		return { poc, msb };
	}
}

interface SourcePoc {
	poc: number;
	msb: number;
}

interface JoinRefUpdate {
	nextRefs: JoinRef[];
	dropped: JoinRef[];
}

function scaledKey(
	input: number,
	sourcePpsId: number,
	scaling: { y: number; u: number; v: number }
): string {
	return `${input}:${sourcePpsId}:${scaling.y},${scaling.u},${scaling.v}`;
}

function resetReferences(state: JoinState): void {
	state.sourceRefFrameNum = 0;
	state.refFrameNum = 0;
	state.pictures = 0;
	state.sourcePocMsb = 0;
	state.sourcePocLsb = 0;
	state.idrSourcePoc = 0;
	state.lastSourcePoc = -Infinity;
	state.outputRefPoc = 0;
	state.refs = [];
	state.outRefs = [];
}

function refPicNum(ref: JoinRef, current: number, range: number, useOut: boolean): number {
	const fn = useOut ? ref.outFrameNum : ref.frameNum;
	return fn > current ? fn - range : fn;
}

/** Update an immutable DPB snapshot and return any short-term refs dropped by sliding window. */
function updateJoinRefs(
	refs: readonly JoinRef[],
	capacity: number,
	range: number,
	header: SliceHeader,
	id: number,
	frameNum: number,
	outFrameNum: number,
	poc: number
): JoinRefUpdate {
	let list = refs.map((ref) => ({ ...ref }));
	const dropped: JoinRef[] = [];
	const added = { id, frameNum, outFrameNum, poc, longTerm: -1 };
	if (header.nalType === NAL_IDR) {
		list = [];
		if (header.longTermReference) added.longTerm = 0;
	} else if (header.marking === undefined) {
		while (list.length >= capacity) {
			let oldest = -1;
			let oldestPicNum = Infinity;
			for (let i = 0; i < list.length; i++) {
				const ref = list[i]!;
				if (ref.longTerm >= 0) continue;
				const pn = refPicNum(ref, frameNum, range, false);
				if (pn < oldestPicNum) {
					oldestPicNum = pn;
					oldest = i;
				}
			}
			if (oldest < 0) break;
			dropped.push(list.splice(oldest, 1)[0]!);
		}
	} else {
		for (const [op, first, second] of header.marking) {
			if (op === 1) {
				const target = frameNum - (first + 1);
				list = list.filter(
					(ref) => ref.longTerm >= 0 || refPicNum(ref, frameNum, range, false) !== target
				);
			} else if (op === 2) {
				list = list.filter((ref) => ref.longTerm !== first);
			} else if (op === 3) {
				const target = frameNum - (first + 1);
				const found = list.find(
					(ref) => ref.longTerm < 0 && refPicNum(ref, frameNum, range, false) === target
				);
				list = list.filter((ref) => ref === found || ref.longTerm !== second);
				if (found) found.longTerm = second;
			} else if (op === 4) {
				list = list.filter((ref) => ref.longTerm < 0 || ref.longTerm < first);
			} else if (op === 5) {
				list = [];
				added.frameNum = 0;
				added.outFrameNum = 0;
				added.poc = 0;
			} else if (op === 6) {
				list = list.filter((ref) => ref.longTerm !== first);
				added.longTerm = first;
			}
		}
	}
	list.push(added);
	if (list.length > capacity) {
		throw new StreamJoinError('The stream exceeds its reference picture buffer.');
	}
	return { nextRefs: list, dropped };
}

/** Build B-slice L0 and L1 lists as reference ids, for verifying CAVLC DPB equivalence. */
function buildBLists(
	refs: readonly JoinRef[],
	current: number,
	range: number,
	poc: number,
	numL0: number,
	numL1: number,
	modL0: ReadonlyArray<[number, number]>,
	modL1: ReadonlyArray<[number, number]>
): [number[], number[]] {
	const shortTerm = refs.filter((r) => r.longTerm < 0);
	const longTerm = refs.filter((r) => r.longTerm >= 0).sort((a, b) => a.longTerm - b.longTerm);
	const past = shortTerm.filter((r) => r.poc < poc).sort((a, b) => b.poc - a.poc);
	const future = shortTerm.filter((r) => r.poc >= poc).sort((a, b) => a.poc - b.poc);
	const initL0 = [...past, ...future, ...longTerm];
	const initL1 = [...future, ...past, ...longTerm];
	if (initL1.length > 1 && initL1.every((r, i) => r === initL0[i])) {
		[initL1[0], initL1[1]] = [initL1[1]!, initL1[0]!];
	}
	const apply = (
		initial: readonly JoinRef[],
		count: number,
		mods: ReadonlyArray<[number, number]>
	): number[] => {
		const list: Array<JoinRef | undefined> = [...initial];
		list.length = count;
		let predicted = current;
		let index = 0;
		for (const [op, value] of mods) {
			let picked: JoinRef | undefined;
			if (op === 2) picked = longTerm.find((r) => r.longTerm === value);
			else {
				const step = op === 0 ? -(value + 1) : value + 1;
				predicted = (predicted + step + range) % range;
				const picNum = predicted > current ? predicted - range : predicted;
				picked = shortTerm.find((r) => refPicNum(r, current, range, false) === picNum);
			}
			if (!picked) return [-1];
			const rest = list.slice(index).filter((r) => r !== picked);
			list.splice(index, list.length - index, picked, ...rest);
			list.length = count;
			index++;
		}
		return list.map((r) => r?.id ?? -1);
	};
	return [apply(initL0, numL0, modL0), apply(initL1, numL1, modL1)];
}

function sameLists(a: [number[], number[]], b: [number[], number[]]): boolean {
	return (
		a[0].length === b[0].length &&
		a[1].length === b[1].length &&
		a[0].every((id, i) => id === b[0][i]) &&
		a[1].every((id, i) => id === b[1][i])
	);
}

/**
 * An id that differs from the last IDR picture's and from those of the segments around this one,
 * with the code length of the source's id modulo 8. The four lengths have 256 ids each, from 255,
 * 511, 1023 and 2047.
 */
function nextIdrPicId(state: JoinState, sourceId: number): number {
	const lengthClass = (ueLength(sourceId) & 7) >> 1;
	const id = (256 << lengthClass) - 1 + ((state.segment * 2) & 255);
	return id === state.idrPicId ? id + 1 : id;
}

/**
 * Reference list changes are steps between frame numbers, and may wrap around the input's small
 * range. Say the same with steps that do not wrap in the output's larger range.
 */
function widenModifications(
	modifications: ReadonlyArray<[number, number]>,
	sourceRange: number,
	outputRange: number
): Array<[number, number]> {
	let from = 0; // distance behind the current picture
	return modifications.map(([idc, value]) => {
		if (idc > 1) return [idc, value]; // long-term
		const wrapped = from + (idc === 0 ? value + 1 : -value - 1);
		const to = ((wrapped % sourceRange) + sourceRange) % sourceRange;
		const back = to - from;
		from = to;
		if (back === 0) return [0, outputRange - 1]; // the same picture again: once around
		return back > 0 ? [0, back - 1] : [1, -back - 1];
	});
}

/** How many escaped bytes hold the first `rawLength` bytes of a NAL unit. */
function escapedLength(nal: Uint8Array, rawLength: number): number {
	let zeros = 0;
	let at = 0;
	for (let raw = 0; raw < rawLength; raw++) {
		if (zeros >= 2 && nal[at] === 3) {
			at++;
			zeros = 0;
		}
		zeros = nal[at++] === 0 ? zeros + 1 : 0;
	}
	return at;
}

function readConfig(description: Uint8Array): AvcConfig {
	let config: AvcConfig;
	try {
		config = parseAvcC(description);
	} catch {
		throw new StreamJoinError('The stream settings cannot be read.');
	}
	if (config.sps.length === 0 || config.pps.length === 0) {
		throw new StreamJoinError('The stream has no settings.');
	}
	for (const pps of config.pps) {
		const sps = config.sps.find((candidate) => candidate.id === pps.spsId);
		if (!sps) throw new StreamJoinError('The stream settings are incomplete.');
		const refusal = unsupportedStream(sps, pps);
		if (refusal) throw new StreamJoinError(`The stream has ${refusal}.`);
	}
	return config;
}

/** Header bits whose number the parameter sets fix, apart from the PPS id. */
function counterLength(sps: SequenceParameters, picOrderPresent: boolean): number {
	if (sps.pocType === 0) {
		return sps.log2MaxFrameNum + sps.log2MaxPocLsb + (picOrderPresent ? 1 : 0);
	}
	const deltas = sps.pocType === 1 && !sps.deltaPicOrderAlwaysZero;
	return sps.log2MaxFrameNum + (deltas ? (picOrderPresent ? 2 : 1) : 0);
}

interface WantedPps {
	/** With id 0 until it gets its own. */
	pps: ParsedPps;
	/** Length modulo 8 that the code of the id must have so that slice headers keep theirs. */
	idLength: number | null;
}

/** The part of a source PPS that matters in the output. */
function outputPps(
	source: ParsedPps,
	sourceSps: SequenceParameters,
	sps: SequenceParameters
): WantedPps {
	const pps = { ...source, id: 0, spsId: 0, picOrderPresent: false };
	// New slices may choose their deblocking.
	if (source.cabac) return { pps: { ...pps, deblockingControl: true }, idLength: null };
	const length = ueLength(source.id) + counterLength(sourceSps, source.picOrderPresent);
	const idLength = (length - counterLength(sps, false)) & 7;
	if (idLength % 2 === 1) return { pps, idLength };
	// Codes have odd lengths. The second picture order, always 0 here, is one more bit.
	return { pps: { ...pps, picOrderPresent: true }, idLength: (idLength - 1) & 7 };
}

/** The first unused PPS id, with a code of the given length modulo 8 if there is one. */
function freeId(used: readonly PictureParameters[], length: number | null): number {
	for (let id = 0; id < 256; id++) {
		if (!used[id] && (length === null || (ueLength(id) & 7) === length)) return id;
	}
	throw new StreamJoinError('Too many picture parameter sets.');
}

/** How the output counts frames and says their order. */
function commonCounters(
	configs: readonly AvcConfig[]
): Pick<ParsedSps, 'log2MaxFrameNum' | 'pocType' | 'log2MaxPocLsb'> {
	// Type 2 means output order is decode order. It costs no bits and no decoder waits for
	// reordered frames, but it forbids two non-reference pictures in a row, which only inputs that
	// already use it promise. It also has no spare bit for the header length of CAVLC inputs, so
	// their counters must all be odd or all be even.
	const all = configs.flatMap((config) => config.sps);
	const cavlc = configs.flatMap((config) =>
		config.sps.filter((sps) => config.pps.some((pps) => !pps.cabac && pps.spsId === sps.id))
	);
	const bits = [COUNTER_BITS, COUNTER_BITS - 1].find(
		(size) =>
			all.every((sps) => sps.log2MaxFrameNum <= size) &&
			cavlc.every((sps) => (size - sps.log2MaxFrameNum) % 2 === 0)
	);
	if (bits !== undefined && all.every((sps) => sps.pocType === 2)) {
		return { log2MaxFrameNum: bits, pocType: 2, log2MaxPocLsb: 0 };
	}
	// Type 0 carries arbitrary POC differences, including reordered B frames.
	return { log2MaxFrameNum: COUNTER_BITS, pocType: 0, log2MaxPocLsb: COUNTER_BITS };
}

/** Inferred max_num_reorder_frames when VUI bitstream_restriction_flag is absent (Annex E.2.1). */
function effectiveReorderFrames(sps: ParsedSps, mbCount: number): number {
	if (sps.maxReorderFrames !== undefined) return sps.maxReorderFrames;
	if (
		sps.pocType === 2 ||
		sps.profileIdc === 66 ||
		(sps.profileIdc >= 100 && (sps.constraintFlags & 0x10) !== 0)
	) {
		return 0;
	}
	return maxDpbFrames(sps.levelIdc, sps.profileIdc, sps.constraintFlags, mbCount);
}

/** Inferred max_dec_frame_buffering (Annex E.2.1). */
function effectiveDecBuffering(sps: ParsedSps, mbCount: number): number {
	if (sps.maxDecFrameBuffering !== undefined) return sps.maxDecFrameBuffering;
	return Math.max(sps.maxRefFrames, effectiveReorderFrames(sps, mbCount));
}

/** One SPS that every input fits in, or a StreamJoinError that names the disagreement. */
function commonSps(configs: readonly AvcConfig[]): ParsedSps {
	const all = configs.flatMap((config) => config.sps);
	const first = all[0];
	if (!first) throw new StreamJoinError('There is nothing to join.');
	let colour = first.colour;
	let sampleAspect = first.sampleAspect;
	for (const sps of all) {
		if (sps.mbWidth !== first.mbWidth || sps.mbHeight !== first.mbHeight) {
			throw new StreamJoinError('The streams have different picture sizes.');
		}
		if (JSON.stringify(sps.crop) !== JSON.stringify(first.crop)) {
			throw new StreamJoinError('The streams are cropped differently.');
		}
		const a = sampleAspect ?? { width: 1, height: 1 };
		const b = sps.sampleAspect ?? { width: 1, height: 1 };
		if (a.width * b.height !== b.width * a.height) {
			throw new StreamJoinError('The streams have different pixel shapes.');
		}
		sampleAspect ??= sps.sampleAspect;
		colour = commonColour(colour, sps.colour);
	}

	const mbCount = first.mbWidth * first.mbHeight;
	const maxRefFrames = Math.max(...all.map((sps) => sps.maxRefFrames));
	const maxReorderFrames = Math.max(...all.map((sps) => effectiveReorderFrames(sps, mbCount)));
	const maxDecFrameBuffering = Math.max(
		maxRefFrames,
		maxReorderFrames,
		...all.map((sps) => effectiveDecBuffering(sps, mbCount))
	);
	if (maxRefFrames > 16 || maxReorderFrames > 16 || maxDecFrameBuffering > 16) {
		throw new StreamJoinError('The stream exceeds H.264 buffer limits.');
	}
	const minLevel = Math.max(...all.map((sps) => (sps.levelIdc === 9 ? 10 : sps.levelIdc)));
	const levelIdc = levelForDpb(minLevel, mbCount, maxDecFrameBuffering);
	if (levelIdc === null) throw new StreamJoinError('The stream exceeds H.264 level limits.');

	const pps = configs.flatMap((config) => config.pps);
	const high = all.some((sps) => sps.profileIdc > 77) || pps.some(needsHighProfile);
	const main =
		all.some((sps) => sps.profileIdc === 77) ||
		maxReorderFrames > 0 ||
		pps.some((set) => set.cabac || set.weightedPred || set.weightedBipredIdc !== 0);
	return {
		id: 0,
		// Without slice groups, redundant slices or out of order slices, each profile contains the
		// ones before it. The constraint flags say so for Main and Constrained Baseline.
		profileIdc: high ? 100 : main ? 77 : 66,
		constraintFlags: high ? 0 : main ? 0x40 : 0xc0,
		levelIdc,
		...commonCounters(configs),
		deltaPicOrderAlwaysZero: false,
		maxRefFrames,
		gapsInFrameNumAllowed: all.some((sps) => sps.gapsInFrameNumAllowed),
		mbWidth: first.mbWidth,
		mbHeight: first.mbHeight,
		direct8x8Inference: levelIdc >= 30 || all.some((sps) => sps.direct8x8Inference),
		crop: first.crop,
		...(sampleAspect && { sampleAspect }),
		...(colour && { colour }),
		maxReorderFrames,
		maxDecFrameBuffering
	};
}

type Colour = ParsedSps['colour'];

/** Unspecified parts agree with anything. A missing range means limited range. */
function commonColour(a: Colour, b: Colour): Colour {
	if ((a?.fullRange ?? false) !== (b?.fullRange ?? false)) {
		throw new StreamJoinError('The streams have different colour ranges.');
	}
	if (!a || !b) return a ?? b;
	const pick = (left: number, right: number): number => {
		if (left === UNSPECIFIED_COLOUR) return right;
		if (right !== UNSPECIFIED_COLOUR && right !== left) {
			throw new StreamJoinError('The streams have different colours.');
		}
		return left;
	};
	return {
		fullRange: a.fullRange,
		primaries: pick(a.primaries, b.primaries),
		transfer: pick(a.transfer, b.transfer),
		matrix: pick(a.matrix, b.matrix)
	};
}
