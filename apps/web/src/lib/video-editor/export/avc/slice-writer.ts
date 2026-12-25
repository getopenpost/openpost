/**
 * Writes the CABAC slice data of I and P slices from a `PictureSyntax`. The work is done by
 * kernel/assembly/slice-writer.as.
 *
 * Everything the bitstream codes relative to its neighbours (mvd, skip, predicted intra modes,
 * mb_qp_delta, all context choices) is derived there, so a caller changes a macroblock by changing
 * its fields. The fields must be complete: `ref` -1 and `mv` 0 for intra, `nonZero` 0 for every
 * block without levels, `cbp` 0 for P_SKIP and 47 for I_PCM, and `qp` equal to the previous
 * macroblock's where no mb_qp_delta is coded.
 */
import { kernel } from './kernel/kernel.ts';
import { heap, isShared, scratchBlock } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import type { PictureSyntax } from './picture.ts';
import type { ReplayLog, SliceCheckpoints } from './slice-parser.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

/** The slice a picture was parsed from, to copy the part before the first change. */
export interface UnchangedStart {
	/** Unescaped NAL unit the slice was parsed from, with its header byte. */
	rbsp: Uint8Array;
	/** `dataBit` of that NAL unit's header. */
	dataBit: number;
	checkpoints?: SliceCheckpoints;
	/**
	 * First macroblock that differs from the source slice. Everything before it must be as parsed,
	 * and the slice must keep its first macroblock, type, QP and cabac_init_idc.
	 */
	firstChanged: number;
	/** Packed bins logged during parse, to replay unchanged macroblocks after the first change. */
	replay?: ReplayLog;
	/** Non-zero for every macroblock modified since parse, or omitted when none changed. */
	changed?: Uint8Array;
}

/** What is wrong with a macroblock, by the kernel's failure codes. */
const FAILURES = [
	'',
	'belongs to another slice',
	'is inter coded in an I slice',
	'cannot use the 8x8 transform',
	'has the wrong transform size',
	'has a QP that is not coded',
	'cannot be skipped: its vector is not the inferred one',
	'has no levels',
	'has levels that nonZero does not match'
];
const OUTPUT_FULL = -9;
/** Doubled whenever a slice does not fit. */
let outputSize = 1 << 18;

/**
 * Write macroblocks `firstMb` up to but not including `endMb` as one slice and return its CABAC
 * payload from the first byte after cabac_alignment_one_bit up to and including the stop bit. The
 * result is a view, valid until the next call.
 */
export function writeSliceData(
	picture: PictureSyntax,
	header: SliceHeader,
	_sps: SequenceParameters,
	pps: PictureParameters,
	sliceIndex: number,
	firstMb: number,
	endMb: number,
	unchanged?: UnchangedStart
): Uint8Array {
	if (!pps.cabac) throw new Error('Only CABAC slices can be written');
	if (firstMb < 0 || firstMb >= endMb || endMb > picture.mbCount) {
		throw new Error('Invalid slice range');
	}
	let entry = -1;
	let source = 0;
	let start = 0;
	let checkpoints = 0;
	let replayAt = 0;
	let changedAt = 0;
	if (unchanged) {
		const saved = unchanged.checkpoints;
		if (saved) {
			entry = saved.find(Math.min(unchanged.firstChanged, endMb - 1), sliceIndex);
			if (entry >= 0 && saved.mb[entry]! <= firstMb) entry = -1;
			if (entry >= 0) {
				// The bytes the decoder had read at the checkpoint are all that is needed.
				const length = (saved.position[entry]! + 7) >> 3;
				source = scratchBlock('slice', length + 8);
				heap.set(unchanged.rbsp.subarray(0, length), source);
				start = (unchanged.dataBit + 7) >> 3;
				checkpoints = saved.address;
				outputSize = Math.max(outputSize, length * 2);
			}
		}
		if (unchanged.replay) {
			replayAt = unchanged.replay.address;
			if (unchanged.changed) {
				if (isShared(unchanged.changed)) changedAt = unchanged.changed.byteOffset;
				else {
					changedAt = scratchBlock('changed', picture.mbCount);
					heap.set(unchanged.changed.subarray(0, picture.mbCount), changedAt);
				}
			}
		}
	}
	const scratchBytes =
		picture.mbWidth * 24 + (replayAt !== 0 ? picture.mbWidth * 5 + picture.mbCount : 0);
	setParameters(pps);
	for (;;) {
		const output = scratchBlock('written', outputSize);
		const size = kernel().writeSlice(
			picture.address,
			output,
			output + outputSize,
			firstMb,
			endMb,
			sliceIndex,
			header.type,
			header.cabacInitIdc,
			header.qp,
			header.numRefIdx,
			scratchBlock('neighbours', scratchBytes),
			source,
			start,
			checkpoints,
			entry,
			replayAt,
			changedAt,
			header.numRefIdxL1 ?? 0
		);
		if (size > 0) return heap.subarray(output, output + size);
		if (size !== OUTPUT_FULL) {
			throw new Error(`Macroblock ${-size >> 4} ${FAILURES[-size & 15]!}`);
		}
		outputSize *= 2;
	}
}
