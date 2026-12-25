/** SPS, PPS and the avcC box: parsing, writing, and which streams can be joined or edited. */

import { BitReader, BitWriter, escapeNal, unescapeNal } from './bits.ts';
import type { PictureParameters, SequenceParameters } from './stream-types.ts';

/** VUI value for "unspecified" colour primaries, transfer and matrix. */
export const UNSPECIFIED_COLOUR = 2;

export interface ParsedSps extends SequenceParameters {
	/** Sample aspect ratio, when coded. */
	sampleAspect?: { width: number; height: number };
	/** A property of the stream that `SequenceParameters` cannot express, in words. */
	unsupported?: string;
}

export interface ParsedPps extends PictureParameters {
	unsupported?: string;
}

export interface AvcConfig {
	/** Bytes of the length before each NAL unit in a packet. */
	lengthSize: number;
	sps: ParsedSps[];
	pps: ParsedPps[];
}

/** Profiles whose SPS carries chroma format, bit depth and scaling matrices. */
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);

/** Table E-1, aspect_ratio_idc 1..16. */
const SAMPLE_ASPECTS: ReadonlyArray<readonly [number, number]> = [
	[1, 1],
	[12, 11],
	[10, 11],
	[16, 11],
	[40, 33],
	[24, 11],
	[20, 11],
	[32, 11],
	[80, 33],
	[18, 11],
	[15, 11],
	[64, 33],
	[160, 99],
	[4, 3],
	[3, 2],
	[2, 1]
];
const EXTENDED_SAR = 255;

/** Table A-1 MaxDpbMbs by level_idc (level 1.0..6.2). */
const LEVEL_DPB_MBS: ReadonlyArray<readonly [levelIdc: number, maxDpbMbs: number]> = [
	[10, 396],
	[11, 900],
	[12, 2376],
	[13, 2376],
	[20, 2376],
	[21, 4752],
	[22, 8100],
	[30, 8100],
	[31, 18000],
	[32, 20480],
	[40, 32768],
	[41, 32768],
	[42, 34816],
	[50, 110400],
	[51, 184320],
	[52, 184320],
	[60, 696320],
	[61, 696320],
	[62, 696320]
];

/** Maximum decoded picture buffer capacity in frames for a level and picture size (Annex A). */
export function maxDpbFrames(
	levelIdc: number,
	profileIdc: number,
	constraintFlags: number,
	mbCount: number
): number {
	let mbs = 696320;
	// Level 1b is level_idc 9 in High profiles or level_idc 11 with constraint_set3_flag below High.
	if (levelIdc === 9 || (levelIdc === 11 && profileIdc < 100 && (constraintFlags & 0x10) !== 0)) {
		mbs = 396;
	} else {
		for (const [level, limit] of LEVEL_DPB_MBS) {
			if (level >= levelIdc) {
				mbs = limit;
				break;
			}
		}
	}
	return Math.min(16, Math.floor(mbs / Math.max(1, mbCount)));
}

/** Lowest level at or above `minLevel` whose DPB fits `frames` pictures, or null if none fits. */
export function levelForDpb(minLevel: number, mbCount: number, frames: number): number | null {
	for (const [level, mbs] of LEVEL_DPB_MBS) {
		if (level >= minLevel && Math.min(16, Math.floor(mbs / Math.max(1, mbCount))) >= frames) {
			return level;
		}
	}
	return null;
}

/** Parse one SPS NAL unit, header byte included. Throws on damaged data. */
export function parseSps(nal: Uint8Array): ParsedSps {
	const reader = new BitReader(unescapeNal(nal), 8);
	const profileIdc = reader.u(8);
	const constraintFlags = reader.u(8);
	const levelIdc = reader.u(8);
	const id = reader.ue();
	let unsupported: string | undefined;
	if (HIGH_PROFILES.has(profileIdc)) {
		const chromaFormat = reader.ue();
		if (chromaFormat === 3) reader.flag();
		const lumaDepth = 8 + reader.ue();
		const chromaDepth = 8 + reader.ue();
		if (chromaFormat !== 1) unsupported ??= 'chroma is not 4:2:0';
		if (lumaDepth !== 8 || chromaDepth !== 8) unsupported ??= 'samples are not 8 bit';
		if (reader.flag()) unsupported ??= 'lossless transform bypass';
		if (reader.flag()) {
			const lists = chromaFormat === 3 ? 12 : 8;
			if (!readFlatScalingLists(reader, lists, false)) {
				unsupported ??= 'scaling matrices';
			}
		}
	} else if (profileIdc !== 66 && profileIdc !== 77) {
		unsupported ??= `profile ${profileIdc}`;
	}
	const log2MaxFrameNum = 4 + reader.ue();
	const pocType = reader.ue();
	let log2MaxPocLsb = 0;
	let deltaPicOrderAlwaysZero = false;
	if (pocType === 0) {
		log2MaxPocLsb = 4 + reader.ue();
	} else if (pocType === 1) {
		deltaPicOrderAlwaysZero = reader.flag();
		reader.se();
		reader.se();
		for (let left = reader.ue(); left > 0; left--) reader.se();
	}
	const maxRefFrames = reader.ue();
	const gapsInFrameNumAllowed = reader.flag();
	const mbWidth = 1 + reader.ue();
	const mapHeight = 1 + reader.ue();
	const framesOnly = reader.flag();
	if (!framesOnly) {
		unsupported ??= 'interlaced';
		reader.flag();
	}
	const direct8x8Inference = reader.flag();
	const crop = { left: 0, right: 0, top: 0, bottom: 0 };
	if (reader.flag()) {
		const vertical = framesOnly ? 2 : 4;
		crop.left = 2 * reader.ue();
		crop.right = 2 * reader.ue();
		crop.top = vertical * reader.ue();
		crop.bottom = vertical * reader.ue();
	}
	const sps: ParsedSps = {
		id,
		profileIdc,
		constraintFlags,
		levelIdc,
		log2MaxFrameNum,
		pocType,
		log2MaxPocLsb,
		deltaPicOrderAlwaysZero,
		maxRefFrames,
		gapsInFrameNumAllowed,
		mbWidth,
		mbHeight: framesOnly ? mapHeight : mapHeight * 2,
		direct8x8Inference,
		crop
	};
	if (reader.flag()) parseVui(reader, sps);
	if (unsupported) sps.unsupported = unsupported;
	return sps;
}

/**
 * Parse a single H.264 scaling list (7.3.2.1.1.1). Returns its constant weight (1..255) when every
 * entry is equal and the non-flat ITU-T default matrix is not requested, or -1 otherwise.
 */
function readFlatScalingList(reader: BitReader, size: number): number {
	let last = 8;
	let next = 8;
	let uniform = -1;
	for (let i = 0; i < size; i++) {
		if (next !== 0) {
			next = (last + reader.se() + 256) % 256;
			if (i === 0 && next === 0) return -1; // useDefaultScalingMatrixFlag: non-flat Table 7-3/7-4
		}
		const val = next === 0 ? last : next;
		if (uniform < 0) uniform = val;
		else if (val !== uniform) uniform = 0;
		last = val;
	}
	return uniform > 0 ? uniform : -1;
}

/**
 * Parse SPS or PPS scaling lists. Returns flat `{ y, u, v }` weights when every effective list is
 * flat and consistent across Intra/Inter (and 4x4/8x8 luma), or null if non-flat. When
 * `allowNonDefault` is false, only flat-16 (identity) lists are accepted.
 */
function readFlatScalingLists(
	reader: BitReader,
	lists: number,
	allowNonDefault: boolean
): { y: number; u: number; v: number } | null {
	const values = new Int32Array(lists);
	for (let i = 0; i < lists; i++) {
		if (reader.flag()) {
			const weight = readFlatScalingList(reader, i < 6 ? 16 : 64);
			values[i] = weight;
		} else {
			// Fallback rule A (SPS) / B (PPS without SPS lists): 0, 3, 6, 7 fall back to non-flat defaults.
			if (i === 0 || i === 3 || i === 6 || i === 7) values[i] = -1;
			else values[i] = values[i - 1]!;
		}
	}
	if (values.some((w) => w <= 0)) return null;
	const y = values[0]!;
	const u = values[1]!;
	const v = values[2]!;
	if (values[3] !== y || values[4] !== u || values[5] !== v) return null;
	if (lists >= 8 && (values[6] !== y || values[7] !== y)) return null;
	if (lists > 8) return null;
	if (!allowNonDefault && (y !== 16 || u !== 16 || v !== 16)) return null;
	return { y, u, v };
}

function writeFlatScalingList(writer: BitWriter, weight: number): void {
	writer.flag(true);
	writer.se(weight - 8);
	// Next delta pushes nextScale to 0 so all remaining entries inherit `weight`.
	writer.se(weight <= 128 ? -weight : 256 - weight);
}

function parseVui(reader: BitReader, sps: ParsedSps): void {
	if (reader.flag()) {
		const idc = reader.u(8);
		if (idc === EXTENDED_SAR) {
			const width = reader.u(16);
			const height = reader.u(16);
			if (width > 0 && height > 0) sps.sampleAspect = { width, height };
		} else {
			const known = SAMPLE_ASPECTS[idc - 1];
			if (known) sps.sampleAspect = { width: known[0], height: known[1] };
		}
	}
	if (reader.flag()) reader.flag(); // overscan
	if (reader.flag()) {
		reader.u(3); // video_format
		const colour = {
			fullRange: reader.flag(),
			primaries: UNSPECIFIED_COLOUR,
			transfer: UNSPECIFIED_COLOUR,
			matrix: UNSPECIFIED_COLOUR
		};
		if (reader.flag()) {
			colour.primaries = reader.u(8);
			colour.transfer = reader.u(8);
			colour.matrix = reader.u(8);
		}
		sps.colour = colour;
	}
	if (reader.flag()) {
		reader.ue(); // chroma sample location, top and bottom field
		reader.ue();
	}
	if (reader.flag()) {
		reader.u(32); // num_units_in_tick, time_scale, fixed_frame_rate_flag
		reader.u(32);
		reader.flag();
	}
	const nalHrd = reader.flag();
	if (nalHrd) skipHrd(reader);
	const vclHrd = reader.flag();
	if (vclHrd) skipHrd(reader);
	if (nalHrd || vclHrd) reader.flag(); // low_delay_hrd_flag
	reader.flag(); // pic_struct_present_flag
	if (reader.flag()) {
		reader.flag(); // motion_vectors_over_pic_boundaries_flag
		for (let i = 0; i < 4; i++) reader.ue(); // size and vector limits
		sps.maxReorderFrames = reader.ue();
		sps.maxDecFrameBuffering = reader.ue();
	}
}

function skipHrd(reader: BitReader): void {
	const count = 1 + reader.ue();
	reader.u(8);
	for (let i = 0; i < count; i++) {
		reader.ue();
		reader.ue();
		reader.flag();
	}
	reader.u(20);
}

/** Parse one PPS NAL unit, header byte included. Throws on damaged data. */
export function parsePps(nal: Uint8Array): ParsedPps {
	const reader = new BitReader(unescapeNal(nal), 8);
	const pps: ParsedPps = {
		id: reader.ue(),
		spsId: reader.ue(),
		cabac: reader.flag(),
		picOrderPresent: reader.flag(),
		numRefIdxDefault: 1,
		numRefIdxL1Default: 1,
		weightedPred: false,
		weightedBipredIdc: 0,
		initQp: 26,
		chromaQpOffset: 0,
		secondChromaQpOffset: 0,
		deblockingControl: false,
		constrainedIntraPred: false,
		redundantPicCnt: false,
		transform8x8Mode: false
	};
	if (reader.ue() > 0) {
		// The slice group map sits before everything else, and nothing after it is needed.
		pps.unsupported = 'slice groups';
		return pps;
	}
	pps.numRefIdxDefault = 1 + reader.ue();
	pps.numRefIdxL1Default = 1 + reader.ue();
	pps.weightedPred = reader.flag();
	pps.weightedBipredIdc = reader.u(2);
	if (pps.weightedBipredIdc > 2) pps.unsupported = `weighted biprediction ${pps.weightedBipredIdc}`;
	pps.initQp = 26 + reader.se();
	reader.se(); // pic_init_qs
	pps.chromaQpOffset = reader.se();
	pps.secondChromaQpOffset = pps.chromaQpOffset;
	pps.deblockingControl = reader.flag();
	pps.constrainedIntraPred = reader.flag();
	pps.redundantPicCnt = reader.flag();
	if (reader.moreRbspData()) {
		pps.transform8x8Mode = reader.flag();
		if (reader.flag()) {
			const flat = readFlatScalingLists(reader, pps.transform8x8Mode ? 8 : 6, true);
			if (!flat) {
				pps.unsupported = 'scaling matrices';
				return pps;
			}
			if (flat.y !== 16 || flat.u !== 16 || flat.v !== 16) {
				pps.scalingWeights = flat;
			}
		}
		pps.secondChromaQpOffset = reader.se();
	}
	return pps;
}

/** Write an SPS NAL unit for a progressive 4:2:0 8 bit stream. */
export function writeSps(sps: ParsedSps): Uint8Array {
	const writer = new BitWriter(64);
	writer.u(8, 0x67);
	writer.u(8, sps.profileIdc);
	writer.u(8, sps.constraintFlags);
	writer.u(8, sps.levelIdc);
	writer.ue(sps.id);
	if (HIGH_PROFILES.has(sps.profileIdc)) {
		writer.ue(1); // 4:2:0
		writer.ue(0); // 8 bit luma, 8 bit chroma
		writer.ue(0);
		writer.flag(false); // transform bypass
		writer.flag(false); // scaling matrices
	}
	writer.ue(sps.log2MaxFrameNum - 4);
	writer.ue(sps.pocType);
	if (sps.pocType === 0) writer.ue(sps.log2MaxPocLsb - 4);
	else if (sps.pocType === 1) throw new RangeError('Picture order type 1 is never written.');
	writer.ue(sps.maxRefFrames);
	writer.flag(sps.gapsInFrameNumAllowed);
	writer.ue(sps.mbWidth - 1);
	writer.ue(sps.mbHeight - 1);
	writer.flag(true); // frame_mbs_only_flag
	writer.flag(sps.direct8x8Inference);
	const { left, right, top, bottom } = sps.crop;
	const cropped = left + right + top + bottom > 0;
	writer.flag(cropped);
	if (cropped) for (const samples of [left, right, top, bottom]) writer.ue(samples / 2);

	const { sampleAspect, colour, maxReorderFrames, maxDecFrameBuffering } = sps;
	const hasVui = !!sampleAspect || !!colour || maxReorderFrames !== undefined;
	writer.flag(hasVui);
	if (hasVui) {
		writer.flag(!!sampleAspect);
		if (sampleAspect) {
			const known = SAMPLE_ASPECTS.findIndex(
				([width, height]) => width === sampleAspect.width && height === sampleAspect.height
			);
			writer.u(8, known < 0 ? EXTENDED_SAR : known + 1);
			if (known < 0) {
				writer.u(16, sampleAspect.width);
				writer.u(16, sampleAspect.height);
			}
		}
		writer.flag(false); // overscan
		writer.flag(!!colour);
		if (colour) {
			writer.u(3, 5); // video_format: unspecified
			writer.flag(colour.fullRange);
			const parts = [colour.primaries, colour.transfer, colour.matrix];
			const described = parts.some((part) => part !== UNSPECIFIED_COLOUR);
			writer.flag(described);
			if (described) for (const part of parts) writer.u(8, part);
		}
		// Chroma location, timing, HRD and pic_struct. The container owns the timing.
		writer.u(5, 0);
		writer.flag(maxReorderFrames !== undefined);
		if (maxReorderFrames !== undefined) {
			writer.flag(true); // vectors may point outside the picture
			writer.ue(0); // no limit on picture or macroblock size
			writer.ue(0);
			writer.ue(15); // the widest vector range
			writer.ue(15);
			writer.ue(maxReorderFrames);
			writer.ue(maxDecFrameBuffering ?? Math.max(sps.maxRefFrames, maxReorderFrames));
		}
	}
	writer.rbspTrailing();
	return escapeNal(writer.bytes()).slice();
}

/** Write a PPS NAL unit. */
export function writePps(pps: PictureParameters): Uint8Array {
	const writer = new BitWriter(32);
	writer.u(8, 0x68);
	writer.ue(pps.id);
	writer.ue(pps.spsId);
	writer.flag(pps.cabac);
	writer.flag(pps.picOrderPresent);
	writer.ue(0); // one slice group
	writer.ue(pps.numRefIdxDefault - 1);
	writer.ue(pps.numRefIdxL1Default - 1);
	writer.flag(pps.weightedPred);
	writer.u(2, pps.weightedBipredIdc);
	writer.se(pps.initQp - 26);
	writer.se(0); // pic_init_qs
	writer.se(pps.chromaQpOffset);
	writer.flag(pps.deblockingControl);
	writer.flag(pps.constrainedIntraPred);
	writer.flag(pps.redundantPicCnt);
	if (needsHighProfile(pps)) {
		writer.flag(pps.transform8x8Mode);
		const weights = pps.scalingWeights;
		const scaled =
			weights !== undefined && (weights.y !== 16 || weights.u !== 16 || weights.v !== 16);
		writer.flag(scaled);
		if (scaled) {
			writeFlatScalingList(writer, weights.y);
			writeFlatScalingList(writer, weights.u);
			writeFlatScalingList(writer, weights.v);
			writeFlatScalingList(writer, weights.y);
			writeFlatScalingList(writer, weights.u);
			writeFlatScalingList(writer, weights.v);
			if (pps.transform8x8Mode) {
				writeFlatScalingList(writer, weights.y);
				writeFlatScalingList(writer, weights.y);
			}
		}
		writer.se(pps.secondChromaQpOffset);
	}
	writer.rbspTrailing();
	return escapeNal(writer.bytes()).slice();
}

/** Whether a PPS uses the extension that only the High profiles have. */
export function needsHighProfile(pps: PictureParameters): boolean {
	return (
		pps.transform8x8Mode ||
		pps.secondChromaQpOffset !== pps.chromaQpOffset ||
		(pps.scalingWeights !== undefined &&
			(pps.scalingWeights.y !== 16 || pps.scalingWeights.u !== 16 || pps.scalingWeights.v !== 16))
	);
}

/** Parse the `avcC` box contents, which WebCodecs calls the decoder `description`. */
export function parseAvcC(avcC: Uint8Array): AvcConfig {
	const reader = new BitReader(avcC);
	if (reader.u(8) !== 1) throw new RangeError('Not an avcC record.');
	reader.u(24); // profile, constraints and level, repeated in the SPS
	const lengthSize = 1 + (reader.u(8) & 3);
	const readSets = (count: number): Uint8Array[] =>
		Array.from({ length: count }, () => {
			const length = reader.u(16);
			const start = reader.position / 8;
			if (start + length > avcC.length) throw new RangeError('The avcC record is cut short.');
			reader.position += length * 8;
			return avcC.subarray(start, start + length);
		});
	const sps = readSets(reader.u(8) & 31).map(parseSps);
	const pps = readSets(reader.u(8)).map(parsePps);
	return { lengthSize, sps, pps };
}

/** Build an avcC record with 4 byte lengths from complete NAL units of a 4:2:0 8 bit stream. */
export function buildAvcC(sps: Uint8Array, pps: readonly Uint8Array[]): Uint8Array {
	const profile = sps[1]!;
	const bytes = [1, profile, sps[2]!, sps[3]!, 0xff, 0xe1, sps.length >> 8, sps.length & 255];
	bytes.push(...sps, pps.length);
	for (const nal of pps) bytes.push(nal.length >> 8, nal.length & 255, ...nal);
	// chroma_format 1, 8 bit luma, 8 bit chroma, no SPS extensions.
	if (HIGH_PROFILES.has(profile)) bytes.push(0xfd, 0xf8, 0xf8, 0);
	return new Uint8Array(bytes);
}

/** RFC 6381 codec string of an SPS NAL unit. */
export function codecString(sps: Uint8Array): string {
	const hex = Array.from(sps.subarray(1, 4), (byte) => byte.toString(16).padStart(2, '0'));
	return `avc1.${hex.join('')}`;
}

/** The first property that stops a stream from being joined, or null. */
export function unsupportedStream(sps: ParsedSps, pps: ParsedPps): string | null {
	if (sps.unsupported) return sps.unsupported;
	if (pps.unsupported) return pps.unsupported;
	if (sps.log2MaxFrameNum > 16 || sps.log2MaxPocLsb > 16) return 'out-of-range counters';
	if (sps.maxRefFrames > 16) return 'more than 16 reference frames';
	if (sps.pocType > 2) return `picture order type ${sps.pocType}`;
	// Type 1 order needs tables we do not keep, so only a promise in the VUI can be trusted.
	if (sps.pocType === 1 && sps.maxReorderFrames !== 0) return 'picture order type 1';
	if (pps.redundantPicCnt) return 'redundant pictures';
	return null;
}

/** The first property that stops macroblocks from being changed, or null. Joining needs less. */
export function unsupportedEdit(sps: ParsedSps, pps: ParsedPps): string | null {
	const refusal = unsupportedStream(sps, pps);
	if (refusal) return refusal;
	if (sps.maxReorderFrames) return 'reordered frames';
	if (!pps.cabac) return 'CAVLC entropy coding';
	// Turning an inter macroblock into an intra one would change how its neighbours predict.
	if (pps.constrainedIntraPred) return 'constrained intra prediction';
	// Reconstructor dequantisation assumes flat-16 scaling lists.
	if (pps.scalingWeights) return 'scaling matrices';
	// PPS weighted_pred_flag is allowed here; slices with non-identity weights are refused per slice.
	return null;
}
