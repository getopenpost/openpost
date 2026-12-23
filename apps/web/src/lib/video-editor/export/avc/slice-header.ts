/** Slice headers of progressive I and P slices (7.3.3). */

import { BitReader, type BitWriter } from './bits.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

/** `modification_of_pic_nums_idc` and `memory_management_control_operation` list terminators. */
const END_OF_MODIFICATIONS = 3;
const END_OF_MARKING = 0;

/** A header from a stream also keeps the choices that change nothing but its length. */
export interface ParsedSliceHeader extends SliceHeader {
	/** Coded as slice_type 5 to 9: every slice of the picture has this type. */
	wholePicture: boolean;
	/** The list 0 size was written out, even when it is the default of the PPS. */
	numRefIdxCoded: boolean;
}

/** The PPS id of a slice, needed to find the parameter sets that parse the rest. */
export function slicePpsId(rbsp: Uint8Array): number {
	const reader = new BitReader(rbsp, 8);
	reader.ue();
	reader.ue();
	return reader.ue();
}

/**
 * Parse the header of a slice NAL unit. `rbsp` starts with the NAL header byte and may be cut
 * after the header. Null when the slice is not a plain I or P slice (B, SP, SI, data partitions,
 * explicit weights). Throws on damaged data.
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
	const type = sliceType % 5;
	if (type !== 0 && type !== 2) return null;
	if (type === 0 && pps.weightedPred) return null;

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
	if (type === 0) {
		header.numRefIdxCoded = reader.flag();
		header.numRefIdx = header.numRefIdxCoded ? 1 + reader.ue() : pps.numRefIdxDefault;
		if (reader.flag()) {
			for (let idc = reader.ue(); idc !== END_OF_MODIFICATIONS; idc = reader.ue()) {
				if (idc > END_OF_MODIFICATIONS) throw new RangeError('Invalid reference list change.');
				header.refListModifications.push([idc, reader.ue()]);
			}
		}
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
	if (pps.cabac && type === 0) header.cabacInitIdc = reader.ue();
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
	const predicted = header.type === 0;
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
	if (predicted) {
		const override = header.numRefIdxCoded || header.numRefIdx !== pps.numRefIdxDefault;
		writer.flag(override);
		if (override) writer.ue(header.numRefIdx - 1);
		const modifications = header.refListModifications;
		writer.flag(modifications.length > 0);
		if (modifications.length > 0) {
			for (const [idc, value] of modifications) {
				writer.ue(idc);
				writer.ue(value);
			}
			writer.ue(END_OF_MODIFICATIONS);
		}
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
	if (pps.cabac && predicted) writer.ue(header.cabacInitIdc);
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
