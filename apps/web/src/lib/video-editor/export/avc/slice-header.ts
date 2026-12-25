/** Slice headers of progressive I, P and B slices (7.3.3). */

import { BitReader, type BitWriter } from './bits.ts';
import type {
	PictureParameters,
	PredWeightEntry,
	PredWeightTable,
	SequenceParameters,
	SliceHeader
} from './stream-types.ts';

/** `modification_of_pic_nums_idc` and `memory_management_control_operation` list terminators. */
const END_OF_MODIFICATIONS = 3;
const END_OF_MARKING = 0;

/** A header from a stream also keeps the choices that change nothing but its length. */
export interface ParsedSliceHeader extends SliceHeader {
	/** Coded as slice_type 5 to 9: every slice of the picture has this type. */
	wholePicture: boolean;
	/** The active reference list sizes were written out, even when matching the PPS defaults. */
	numRefIdxCoded: boolean;
}

/** The PPS id of a slice, needed to find the parameter sets that parse the rest. */
export function slicePpsId(rbsp: Uint8Array): number {
	const reader = new BitReader(rbsp, 8);
	reader.ue();
	reader.ue();
	return reader.ue();
}

function readModifications(reader: BitReader): Array<[number, number]> {
	const modifications: Array<[number, number]> = [];
	if (!reader.flag()) return modifications;
	for (let idc = reader.ue(); idc !== END_OF_MODIFICATIONS; idc = reader.ue()) {
		if (idc > END_OF_MODIFICATIONS) throw new RangeError('Invalid reference list change.');
		modifications.push([idc, reader.ue()]);
	}
	return modifications;
}

function writeModifications(
	writer: BitWriter,
	modifications: ReadonlyArray<[number, number]>
): void {
	writer.flag(modifications.length > 0);
	if (modifications.length === 0) return;
	for (const [idc, value] of modifications) {
		writer.ue(idc);
		writer.ue(value);
	}
	writer.ue(END_OF_MODIFICATIONS);
}

function readWeightList(reader: BitReader, count: number): PredWeightEntry[] {
	const list: PredWeightEntry[] = [];
	for (let index = 0; index < count; index++) {
		const entry: PredWeightEntry = {};
		if (reader.flag()) entry.luma = [reader.se(), reader.se()];
		if (reader.flag()) entry.chroma = [reader.se(), reader.se(), reader.se(), reader.se()];
		list.push(entry);
	}
	return list;
}

function writeWeightList(writer: BitWriter, list: readonly PredWeightEntry[], count: number): void {
	if (list.length !== count) throw new RangeError('Weight table size does not match active refs.');
	for (const entry of list) {
		writer.flag(entry.luma !== undefined);
		if (entry.luma) {
			writer.se(entry.luma[0]);
			writer.se(entry.luma[1]);
		}
		writer.flag(entry.chroma !== undefined);
		if (entry.chroma) {
			writer.se(entry.chroma[0]);
			writer.se(entry.chroma[1]);
			writer.se(entry.chroma[2]);
			writer.se(entry.chroma[3]);
		}
	}
}

function readPredWeightTable(
	reader: BitReader,
	numRefIdxL0: number,
	numRefIdxL1: number,
	bi: boolean
): PredWeightTable {
	const lumaLog2WeightDenom = reader.ue();
	const chromaLog2WeightDenom = reader.ue();
	if (lumaLog2WeightDenom > 7 || chromaLog2WeightDenom > 7) {
		throw new RangeError('Invalid prediction weight denominator.');
	}
	const l0 = readWeightList(reader, numRefIdxL0);
	const l1 = bi ? readWeightList(reader, numRefIdxL1) : [];
	return { lumaLog2WeightDenom, chromaLog2WeightDenom, l0, l1 };
}

function writePredWeightTable(
	writer: BitWriter,
	table: PredWeightTable,
	numRefIdxL0: number,
	numRefIdxL1: number,
	bi: boolean
): void {
	writer.ue(table.lumaLog2WeightDenom);
	writer.ue(table.chromaLog2WeightDenom);
	writeWeightList(writer, table.l0, numRefIdxL0);
	if (bi) writeWeightList(writer, table.l1, numRefIdxL1);
}

/**
 * True when any active list entry overrides the default identity prediction weights
 * (`weight == 1 << log2WeightDenom` and `offset == 0`). Streams with PPS `weighted_pred_flag = 1`
 * (x264's default) still carry identity tables on ordinary slices, which decode identically to
 * unweighted prediction (H.264 8.4.2.3.2).
 */
export function hasActivePredWeights(table: PredWeightTable | undefined): boolean {
	if (!table) return false;
	const lumaUnit = 1 << table.lumaLog2WeightDenom;
	const chromaUnit = 1 << table.chromaLog2WeightDenom;
	const entryActive = ({ luma, chroma }: PredWeightEntry): boolean =>
		(luma !== undefined && (luma[0] !== lumaUnit || luma[1] !== 0)) ||
		(chroma !== undefined &&
			(chroma[0] !== chromaUnit || chroma[1] !== 0 || chroma[2] !== chromaUnit || chroma[3] !== 0));
	return table.l0.some(entryActive) || table.l1.some(entryActive);
}

/**
 * Parse the header of a slice NAL unit. `rbsp` starts with the NAL header byte and may be cut
 * after the header. Null when the slice is not an I, P or B slice (SP, SI, data partitions).
 * Throws on damaged data.
 */
export function parseSliceHeader(
	rbsp: Uint8Array,
	sps: SequenceParameters,
	pps: PictureParameters
): ParsedSliceHeader | null {
	const reader = new BitReader(rbsp);
	const first = reader.u(8);
	const nalType = first & 31;
	if (nalType !== 1 && nalType !== 5) return null;
	const firstMb = reader.ue();
	const sliceType = reader.ue();
	if (sliceType > 9) return null;
	const type = sliceType % 5;
	if (type !== 0 && type !== 1 && type !== 2) return null;
	if (nalType === 5 && type !== 2) return null;

	const header: ParsedSliceHeader = {
		nalType,
		nalRefIdc: (first >> 5) & 3,
		firstMb,
		type,
		wholePicture: sliceType >= 5,
		ppsId: reader.ue(),
		frameNum: reader.u(sps.log2MaxFrameNum),
		idrPicId: nalType === 5 ? reader.ue() : 0,
		pocLsb: 0,
		deltaPocBottom: 0,
		deltaPoc0: 0,
		deltaPoc1: 0,
		redundantPicCnt: 0,
		numRefIdx: 0,
		numRefIdxCoded: false,
		refListModifications: [],
		noOutputOfPriorPics: false,
		longTermReference: false,
		cabacInitIdc: 0,
		qp: 0,
		disableDeblocking: 0,
		alphaOffset: 0,
		betaOffset: 0,
		dataBit: 0
	};
	if (sps.pocType === 0) {
		header.pocLsb = reader.u(sps.log2MaxPocLsb);
		if (pps.picOrderPresent) header.deltaPocBottom = reader.se();
	} else if (sps.pocType === 1 && !sps.deltaPicOrderAlwaysZero) {
		header.deltaPoc0 = reader.se();
		if (pps.picOrderPresent) header.deltaPoc1 = reader.se();
	}
	if (pps.redundantPicCnt) header.redundantPicCnt = reader.ue();
	if (type === 1) header.directSpatialMvPred = reader.flag();
	if (type === 0 || type === 1) {
		header.numRefIdxCoded = reader.flag();
		header.numRefIdx = header.numRefIdxCoded ? 1 + reader.ue() : pps.numRefIdxDefault;
		if (type === 1) {
			header.numRefIdxL1 = header.numRefIdxCoded ? 1 + reader.ue() : pps.numRefIdxL1Default;
		}
		if (header.numRefIdx > 32 || (header.numRefIdxL1 ?? 0) > 32) {
			throw new RangeError('Invalid active reference count.');
		}
		header.refListModifications = readModifications(reader);
		if (type === 1) header.refListModificationsL1 = readModifications(reader);
	}
	if ((pps.weightedPred && type === 0) || (pps.weightedBipredIdc === 1 && type === 1)) {
		header.predWeightTable = readPredWeightTable(
			reader,
			header.numRefIdx,
			header.numRefIdxL1 ?? 0,
			type === 1
		);
	}
	if (header.nalRefIdc !== 0) {
		if (nalType === 5) {
			header.noOutputOfPriorPics = reader.flag();
			header.longTermReference = reader.flag();
		} else if (reader.flag()) {
			header.marking = [];
			for (let op = reader.ue(); op !== END_OF_MARKING; op = reader.ue()) {
				if (op > 6) throw new RangeError('Invalid reference marking.');
				const value = op === 5 ? 0 : reader.ue();
				header.marking.push([op, value, op === 3 ? reader.ue() : 0]);
			}
		}
	}
	if (pps.cabac && type !== 2) header.cabacInitIdc = reader.ue();
	header.qp = pps.initQp + reader.se();
	if (pps.deblockingControl) {
		const mode = reader.ue();
		if (mode > 2) throw new RangeError('Invalid deblocking mode.');
		header.disableDeblocking = mode === 0 ? 0 : mode === 1 ? 1 : 2;
		if (mode !== 1) {
			header.alphaOffset = 2 * reader.se();
			header.betaOffset = 2 * reader.se();
		}
	}
	header.dataBit = reader.position;
	return header;
}

/**
 * Write a slice header, NAL header byte included, up to slice_data(). For CABAC the caller then
 * calls `alignOne()`. The writer must be at a byte boundary.
 */
export function writeSliceHeader(
	writer: BitWriter,
	header: SliceHeader & Partial<ParsedSliceHeader>,
	sps: SequenceParameters,
	pps: PictureParameters
): void {
	const idr = header.nalType === 5;
	const inter = header.type !== 2;
	const bi = header.type === 1;
	writer.u(8, (header.nalRefIdc << 5) | header.nalType);
	writer.ue(header.firstMb);
	writer.ue(header.wholePicture ? header.type + 5 : header.type);
	writer.ue(header.ppsId);
	writer.u(sps.log2MaxFrameNum, header.frameNum);
	if (idr) writer.ue(header.idrPicId);
	if (sps.pocType === 0) {
		writer.u(sps.log2MaxPocLsb, header.pocLsb);
		if (pps.picOrderPresent) writer.se(header.deltaPocBottom);
	} else if (sps.pocType === 1 && !sps.deltaPicOrderAlwaysZero) {
		writer.se(header.deltaPoc0);
		if (pps.picOrderPresent) writer.se(header.deltaPoc1);
	}
	if (pps.redundantPicCnt) writer.ue(header.redundantPicCnt);
	if (bi) writer.flag(header.directSpatialMvPred ?? true);
	const numRefIdxL1 = bi ? (header.numRefIdxL1 ?? pps.numRefIdxL1Default) : 0;
	if (inter) {
		const override =
			header.numRefIdxCoded ||
			header.numRefIdx !== pps.numRefIdxDefault ||
			(bi && numRefIdxL1 !== pps.numRefIdxL1Default);
		writer.flag(override);
		if (override) {
			writer.ue(header.numRefIdx - 1);
			if (bi) writer.ue(numRefIdxL1 - 1);
		}
		writeModifications(writer, header.refListModifications);
		if (bi) writeModifications(writer, header.refListModificationsL1 ?? []);
	}
	if ((pps.weightedPred && header.type === 0) || (pps.weightedBipredIdc === 1 && bi)) {
		if (!header.predWeightTable) throw new RangeError('Missing prediction weight table.');
		writePredWeightTable(writer, header.predWeightTable, header.numRefIdx, numRefIdxL1, bi);
	}
	if (header.nalRefIdc !== 0) {
		if (idr) {
			writer.flag(header.noOutputOfPriorPics);
			writer.flag(header.longTermReference);
		} else {
			writer.flag(!!header.marking);
			if (header.marking) {
				for (const [op, value, second] of header.marking) {
					writer.ue(op);
					if (op !== 5) writer.ue(value);
					if (op === 3) writer.ue(second);
				}
				writer.ue(END_OF_MARKING);
			}
		}
	}
	if (pps.cabac && inter) writer.ue(header.cabacInitIdc);
	writer.se(header.qp - pps.initQp);
	if (pps.deblockingControl) {
		writer.ue(header.disableDeblocking);
		if (header.disableDeblocking !== 1) {
			writer.se(header.alphaOffset / 2);
			writer.se(header.betaOffset / 2);
		}
	} else if (header.disableDeblocking !== 0 || header.alphaOffset || header.betaOffset) {
		throw new RangeError('These deblocking settings need a PPS that allows them.');
	}
}
