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
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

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

/** Enough for any slice header; the rest of a slice is copied without looking at it. */
const HEADER_BYTES = 1024;
/** Bits of frame_num and the picture order in the output, unless a CAVLC input needs one less. */
const COUNTER_BITS = 16;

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
	/** Picture order of the input, to notice reordering. */
	sourcePocMsb: number;
	sourcePocLsb: number;
	lastSourcePoc: number;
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
		lastSourcePoc: -Infinity
	};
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

	/** `descriptions` holds the avcC of every input. Throws StreamJoinError when they do not fit. */
	constructor(descriptions: readonly Uint8Array[]) {
		const configs = descriptions.map(readConfig);
		this.sps = commonSps(configs);
		const inputs = configs.map((config) => ({
			lengthSize: config.lengthSize,
			sps: new Map(config.sps.map((sps) => [sps.id, sps])),
			pps: new Map<number, InputPps>()
		}));
		const outputs: ParsedPps[] = [];
		const byContent = new Map<string, ParsedPps>();
		// CAVLC first, because only some ids suit it.
		for (const cabac of [false, true]) {
			for (const [index, config] of configs.entries()) {
				const { sps, pps } = inputs[index]!;
				for (const source of config.pps) {
					if (source.cabac !== cabac) continue;
					const sourceSps = sps.get(source.spsId)!;
					const wanted = outputPps(source, sourceSps, this.sps);
					const key = JSON.stringify(wanted);
					let output = byContent.get(key);
					if (!output) {
						output = { ...wanted.pps, id: freeId(outputs, wanted.idLength) };
						outputs[output.id] = output;
						byContent.set(key, output);
					}
					pps.set(source.id, { source, sourceSps, output });
				}
			}
		}
		this.inputs = inputs;
		this.pps = outputs;
		const spsNal = writeSps(this.sps);
		this.description = buildAvcC(spsNal, Object.values(outputs).map(writePps));
		this.codec = codecString(spsNal);
	}

	/**
	 * Rewrite one packet (one picture) of an input for the output. Parameter sets, SEI, delimiters
	 * and filler are dropped. The result has 4 byte NAL lengths. Throws StreamJoinError when the
	 * picture cannot be joined, and RangeError when its data is damaged.
	 */
	rewritePacket(packet: Uint8Array, input: number, state: JoinState): Uint8Array {
		const picture = this.startPicture(input, state);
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
	startPicture(input: number, state: JoinState): PictureWriter {
		return new PictureWriter(this, input, state);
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
	private readonly joiner: StreamJoiner;
	private readonly input: number;
	private readonly state: JoinState;

	constructor(joiner: StreamJoiner, input: number, state: JoinState) {
		this.joiner = joiner;
		this.input = input;
		this.state = state;
	}

	/** Copy a slice NAL unit of the input, with its header rewritten. */
	copySlice(nal: Uint8Array): void {
		let raw = unescapeNal(nal, HEADER_BYTES);
		const { source, sourceSps } = this.parameterSets(slicePpsId(raw));
		const header = parseSliceHeader(raw, sourceSps, source);
		if (!header) throw new StreamJoinError('The stream has slices other than plain I and P.');
		const writer = this.writeHeader(header);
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
	startSlice(header: SliceHeader): BitWriter {
		if (!this.parameterSets(header.ppsId).output.cabac) {
			throw new StreamJoinError('New slices need CABAC.');
		}
		return this.writeHeader(header);
	}

	private writeHeader(header: SliceHeader & Partial<ParsedSliceHeader>): BitWriter {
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

		const { sourceSps, output } = this.parameterSets(header.ppsId);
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
				refListModifications: widenModifications(
					header.refListModifications,
					2 ** sourceSps.log2MaxFrameNum,
					2 ** this.joiner.sps.log2MaxFrameNum
				),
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
		const { sourceSps } = this.parameterSets(header.ppsId);
		if (header.nalType === NAL_IDR) {
			state.input = this.input;
			state.idrPicId = nextIdrPicId(state, header.idrPicId);
			resetReferences(state);
		} else if (state.input !== this.input) {
			throw new StreamJoinError('A segment does not start with an IDR picture.');
		}
		// The output may keep more reference pictures than this input expects. They rank after the
		// expected ones, so nothing changes until the stream manages its references by hand.
		const manual = header.longTermReference || header.marking?.some(([op]) => op !== 5);
		if (manual && sourceSps.maxRefFrames < this.joiner.sps.maxRefFrames) {
			throw new StreamJoinError('The stream manages its reference pictures by hand.');
		}
		this.checkOrder(header, sourceSps);

		// Steps larger than one are deliberate gaps (dropped temporal layers) and stay.
		const step = (header.frameNum - state.sourceRefFrameNum) & (2 ** sourceSps.log2MaxFrameNum - 1);
		this.frameNum = (state.refFrameNum + step) & (2 ** this.joiner.sps.log2MaxFrameNum - 1);
		this.pocLsb = (state.pictures * 2) & (2 ** COUNTER_BITS - 1);
		state.pictures++;
		if (header.nalRefIdc !== 0) {
			state.sourceRefFrameNum = header.frameNum;
			state.refFrameNum = this.frameNum;
			// Operation 5 makes this picture count as frame 0 for the ones after it.
			if (header.marking?.some(([op]) => op === 5)) {
				resetReferences(state);
				state.pictures = 1;
			}
		}
	}

	/** P pictures can be shown out of order too, which the output's picture order cannot say. */
	private checkOrder(header: SliceHeader, sps: ParsedSps): void {
		if (sps.pocType !== 0) return;
		const { state } = this;
		const size = 2 ** sps.log2MaxPocLsb;
		let msb = state.sourcePocMsb;
		const change = header.pocLsb - state.sourcePocLsb;
		if (change <= -size / 2) msb += size;
		else if (change > size / 2) msb -= size;
		const poc = msb + header.pocLsb;
		if (poc <= state.lastSourcePoc) throw new StreamJoinError('The stream has reordered frames.');
		state.lastSourcePoc = poc;
		if (header.nalRefIdc !== 0) {
			state.sourcePocMsb = msb;
			state.sourcePocLsb = header.pocLsb;
		}
	}
}

function resetReferences(state: JoinState): void {
	state.sourceRefFrameNum = 0;
	state.refFrameNum = 0;
	state.pictures = 0;
	state.sourcePocMsb = 0;
	state.sourcePocLsb = 0;
	state.lastSourcePoc = -Infinity;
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
	const pps = { ...source, id: 0, spsId: 0, picOrderPresent: false, weightedBipredIdc: 0 };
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
	// Type 0 with steady steps says the same.
	return { log2MaxFrameNum: COUNTER_BITS, pocType: 0, log2MaxPocLsb: COUNTER_BITS };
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

	const pps = configs.flatMap((config) => config.pps);
	const high = all.some((sps) => sps.profileIdc > 77) || pps.some(needsHighProfile);
	const main = all.some((sps) => sps.profileIdc === 77) || pps.some((set) => set.cabac);
	return {
		id: 0,
		// Without slice groups, redundant slices or out of order slices, each profile contains the
		// ones before it. The constraint flags say so for Main and Constrained Baseline.
		profileIdc: high ? 100 : main ? 77 : 66,
		constraintFlags: high ? 0 : main ? 0x40 : 0xc0,
		levelIdc: Math.max(...all.map((sps) => sps.levelIdc)),
		...commonCounters(configs),
		deltaPicOrderAlwaysZero: false,
		maxRefFrames: Math.max(...all.map((sps) => sps.maxRefFrames)),
		gapsInFrameNumAllowed: all.some((sps) => sps.gapsInFrameNumAllowed),
		mbWidth: first.mbWidth,
		mbHeight: first.mbHeight,
		direct8x8Inference: true, // only B slices read it, and higher levels require it
		crop: first.crop,
		...(sampleAspect && { sampleAspect }),
		...(colour && { colour }),
		maxReorderFrames: 0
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
