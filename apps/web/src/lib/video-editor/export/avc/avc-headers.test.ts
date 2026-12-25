import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	annexBNals,
	BitReader,
	BitWriter,
	escapeNal,
	joinNals,
	nalType,
	packetNals,
	rbspStopBit,
	unescapeNal
} from './bits.ts';
import {
	buildAvcC,
	levelForDpb,
	maxDpbFrames,
	parseAvcC,
	parsePps,
	parseSps,
	unsupportedEdit,
	unsupportedStream,
	writePps,
	writeSps
} from './parameter-sets.ts';
import { P_SKIP, PictureSyntax } from './picture.ts';
import {
	hasActivePredWeights,
	parseSliceHeader,
	writeSliceHeader,
	type ParsedSliceHeader
} from './slice-header.ts';
import { writeSliceData } from './slice-writer.ts';
import { createJoinState, encodeAllSkipCabac, StreamJoiner } from './stream-joiner.ts';
import type { SliceHeader } from './stream-types.ts';

const hex = (text: string): Uint8Array =>
	Uint8Array.from(text.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
const bitString = (bytes: Uint8Array): string =>
	Array.from(bytes, (byte) => byte.toString(2).padStart(8, '0')).join('');

/** Two groups of 20 pictures at 64x48: one CABAC slice each, or two CAVLC slices each. */
function loadStream(name: string) {
	const url = new URL(`../fixtures/${name}`, import.meta.url);
	const packets: Uint8Array[][] = [];
	const sets: Uint8Array[] = [];
	for (const nal of annexBNals(new Uint8Array(readFileSync(url)))) {
		if (nalType(nal) >= 7) {
			if (sets.length < 2) sets.push(nal);
		} else if (nal[1]! & 0x80) packets.push([nal]);
		else packets.at(-1)!.push(nal);
	}
	return { sps: sets[0]!, pps: sets[1]!, avcC: buildAvcC(sets[0]!, [sets[1]!]), packets };
}

const cabac = loadStream('avc-cabac.264');
const cavlc = loadStream('avc-cavlc.264');
/** Two groups of two pictures at 64x48, one I_PCM macroblock in each picture. */
const pcm = loadStream('avc-cavlc-pcm.264');

describe('bits', () => {
	it('reads back every kind of value', () => {
		const writer = new BitWriter(16);
		writer.u(3, 5);
		writer.u(32, 0xfedcba98);
		for (const value of [0, 1, 7, 65_535, 0xfffffffe]) writer.ue(value);
		for (const value of [0, 1, -1, 26, -32_768]) writer.se(value);
		writer.flag(true);
		writer.rbspTrailing();
		const reader = new BitReader(writer.bytes());
		expect(reader.u(3)).toBe(5);
		expect(reader.u(32)).toBe(0xfedcba98);
		expect([0, 1, 2, 3, 4].map(() => reader.ue())).toEqual([0, 1, 7, 65_535, 0xfffffffe]);
		expect([0, 1, 2, 3, 4].map(() => reader.se())).toEqual([0, 1, -1, 26, -32_768]);
		expect(reader.moreRbspData()).toBe(true);
		expect(reader.flag()).toBe(true);
		expect(reader.moreRbspData()).toBe(false);
		expect(() => reader.u(16)).toThrow(RangeError);
	});

	it('copies bits at every alignment, also over old contents', () => {
		const source = Uint8Array.from({ length: 24 }, (_, i) => (i * 73 + 41) & 255);
		const all = bitString(source);
		const writer = new BitWriter(16);
		const wrong: string[] = [];
		for (let before = 0; before < 8; before++) {
			for (let from = 0; from < 8; from++) {
				for (const to of [from, from + 3, from + 8, 100 + before, 192]) {
					writer.reset();
					writer.u(before, 0);
					writer.appendBits(source, from, to);
					writer.alignZero();
					const expected = '0'.repeat(before) + all.slice(from, to);
					const padded = expected.padEnd(Math.ceil(expected.length / 8) * 8, '0');
					if (bitString(writer.bytes()) !== padded) wrong.push(`${before}:${from}-${to}`);
				}
			}
		}
		expect(wrong).toEqual([]);
	});

	it.each([
		['65000001', '6500000301'],
		['65000000000000', '65000003000003000003'],
		['650000030000', '65000003030000' + '03'],
		['6500000400', '650000040003'],
		['65010001', '65010001']
	])('escapes %s', (raw, escaped) => {
		expect(escapeNal(hex(raw))).toEqual(hex(escaped));
	});

	it('restores any data it escaped and leaves no start codes', () => {
		// Mostly zeros, from a small fixed generator.
		let seed = 7;
		const raw = Uint8Array.from({ length: 5000 }, () => {
			seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
			return (seed >> 16) % 3 === 0 ? (seed >> 20) & 7 : 0;
		});
		raw[0] = 0x65;
		raw[raw.length - 1] = 0x80;
		const escaped = escapeNal(raw);
		expect(unescapeNal(escaped)).toEqual(raw);
		expect(bytesText(escaped)).not.toMatch(/,0,0,[012],/);
	});

	it('splits packets and Annex B streams', () => {
		const nals = [hex('6742'), hex('68ce01'), hex('658800')];
		expect([...packetNals(joinNals(nals))]).toEqual(nals);
		expect([...packetNals(hex('0002674200016500'), 2)].map(bytesText)).toEqual([
			',103,66,',
			',101,'
		]);
		const stream = hex('000000016742' + '00000168ce01' + '0000000165880000');
		expect([...annexBNals(stream)]).toEqual([hex('6742'), hex('68ce01'), hex('6588')]);
		expect(() => [...packetNals(hex('0000000965'))]).toThrow(RangeError);
	});
});

const bytesText = (bytes: Uint8Array): string => `,${bytes.join(',')},`;

// Real parameter sets from x264 and from Chrome's encoder. Expected values come from
// ffmpeg's trace_headers.
const DESCRIBED_SPS = '6764000aacb208ff37fe00be0100d4080805000003000100000300320f122648';
const HIGH_PPS = '68eb83cb22c0';
const CHROME_AVCC = '014d4c1effe10011674d4c1e8c680a02fa6a0202020f08846a01000468ce3c80';

describe('parameter sets', () => {
	it('reads cropping, pixel shape and colour, and writes them back', () => {
		const sps = parseSps(hex(DESCRIBED_SPS));
		expect(sps).toMatchObject({
			profileIdc: 100,
			levelIdc: 10,
			mbWidth: 4,
			mbHeight: 3,
			crop: { left: 0, right: 0, top: 0, bottom: 10 },
			sampleAspect: { width: 95, height: 128 },
			colour: { fullRange: false, primaries: 2, transfer: 2, matrix: 1 },
			maxReorderFrames: 0
		});
		expect(parseSps(writeSps(sps))).toEqual(sps);
		const pps = parsePps(hex(HIGH_PPS));
		expect(pps).toMatchObject({
			cabac: true,
			initQp: 23,
			chromaQpOffset: -2,
			transform8x8Mode: true
		});
		expect(parsePps(writePps(pps))).toEqual(pps);
	});

	it('reads and builds avcC records', () => {
		const chrome = parseAvcC(hex(CHROME_AVCC));
		expect(chrome.lengthSize).toBe(4);
		expect(chrome.sps[0]).toMatchObject({ profileIdc: 77, mbWidth: 40, mbHeight: 23, pocType: 2 });
		expect(chrome.pps[0]).toMatchObject({ cabac: false, deblockingControl: true });
		const high = buildAvcC(hex(DESCRIBED_SPS), [hex(HIGH_PPS)]);
		// The High profiles repeat chroma format and bit depths at the end.
		expect(high.subarray(-4)).toEqual(hex('fdf8f800'));
		expect(parseAvcC(high).pps).toEqual([parsePps(hex(HIGH_PPS))]);
	});

	it.each([
		['interlaced', '67640015ace4113f2e0220000003002000000643e28549', '68fb83cb22c0'],
		['samples are not 8 bit', '676e000aa6cb208f6022000003000200000300641e244c90', HIGH_PPS],
		['chroma is not 4:2:0', '67f4000a9196411ec044000003000400000300c83c489920', '68eb83c44844'],
		['scaling matrices', '6764000aacb208f60220000003002000000641e244c9', '68eb83cb3002c0']
	])('refuses %s', (reason, sps, pps) => {
		expect(unsupportedStream(parseSps(hex(sps)), parsePps(hex(pps)))).toBe(reason);
	});

	it('allows joining for CAVLC, constrained intra, B-frames and weighted prediction, and permits editing with B-frames (direct 8x8) and PPS weighted_pred_flag', () => {
		const sps = parseSps(cavlc.sps);
		expect(unsupportedStream(sps, parsePps(cavlc.pps))).toBeNull();
		expect(unsupportedEdit(sps, parsePps(cavlc.pps))).toBe('CAVLC entropy coding');
		const high = parseSps(hex('6764000aacb208f60220000003002000000641e244c9'));
		expect(unsupportedEdit(high, parsePps(hex('68eb83cba2c0')))).toBe(
			'constrained intra prediction'
		);
		const reorderedSps = parseSps(hex('6764000aacd9447b011000000300100000030320f1225960'));
		const reorderedPps = parsePps(hex('68eba3cb22c0'));
		expect(unsupportedStream(reorderedSps, reorderedPps)).toBeNull();
		expect(unsupportedEdit(reorderedSps, reorderedPps)).toBeNull();
		expect(unsupportedEdit({ ...reorderedSps, direct8x8Inference: false }, reorderedPps)).toBe(
			'reordered frames'
		);
		expect(unsupportedEdit(reorderedSps, { ...reorderedPps, weightedBipredIdc: 1 })).toBe(
			'explicit weighted biprediction'
		);
		const weightedPps = parsePps(hex('68ebc3cb22c0'));
		expect(unsupportedStream(high, weightedPps)).toBeNull();
		expect(unsupportedEdit(high, weightedPps)).toBeNull();
		expect(unsupportedEdit(parseSps(cabac.sps), parsePps(cabac.pps))).toBeNull();
	});

	it('distinguishes identity prediction weights from active weights', () => {
		expect(hasActivePredWeights(undefined)).toBe(false);
		expect(
			hasActivePredWeights({
				lumaLog2WeightDenom: 0,
				chromaLog2WeightDenom: 0,
				l0: [{}],
				l1: []
			})
		).toBe(false);
		expect(
			hasActivePredWeights({
				lumaLog2WeightDenom: 5,
				chromaLog2WeightDenom: 4,
				l0: [{ luma: [32, 0], chroma: [16, 0, 16, 0] }],
				l1: []
			})
		).toBe(false);
		expect(
			hasActivePredWeights({
				lumaLog2WeightDenom: 5,
				chromaLog2WeightDenom: 4,
				l0: [{ luma: [31, 0] }],
				l1: []
			})
		).toBe(true);
		expect(
			hasActivePredWeights({
				lumaLog2WeightDenom: 0,
				chromaLog2WeightDenom: 0,
				l0: [{ luma: [1, 2] }],
				l1: []
			})
		).toBe(true);
		expect(
			hasActivePredWeights({
				lumaLog2WeightDenom: 0,
				chromaLog2WeightDenom: 2,
				l0: [{ chroma: [4, 0, 4, -1] }],
				l1: []
			})
		).toBe(true);
	});

	it('computes DPB frame limits and bumps level when needed', () => {
		// 1080p is 120 x 68 = 8160 macroblocks: level 4.0 holds 4 DPB frames, level 5.0 holds 13.
		expect(maxDpbFrames(40, 100, 0, 8160)).toBe(4);
		expect(levelForDpb(40, 8160, 4)).toBe(40);
		expect(levelForDpb(40, 8160, 5)).toBe(50);
		expect(levelForDpb(40, 8160, 14)).toBe(51);
	});
});

interface Slice {
	header: SliceHeader;
	/** slice_data() with its trailing bits, without CABAC alignment. */
	data: string;
}

/** Read slices with an avcC, the way a decoder does. */
function readSlices(packet: Uint8Array, avcC: Uint8Array): Slice[] {
	const { sps, pps } = parseAvcC(avcC);
	return [...packetNals(packet)].map((nal) => {
		const raw = unescapeNal(nal);
		const id = new BitReader(raw, 8);
		id.ue();
		id.ue();
		const ppsId = id.ue();
		const set = pps.find((candidate) => candidate.id === ppsId)!;
		const header = parseSliceHeader(raw, sps[0]!, set)!;
		const start = set.cabac ? Math.ceil(header.dataBit / 8) * 8 : header.dataBit;
		return { header, data: bitString(raw).slice(start, rbspStopBit(raw) + 1) };
	});
}

/** The CABAC stream as another encoder could have written it: other order and small counters. */
function withPocType0(step: (picture: number) => number) {
	const sps = { ...parseSps(cabac.sps), pocType: 0, log2MaxPocLsb: 4 };
	const pps = parsePps(cabac.pps);
	const packets = cabac.packets.map(([nal], index) => {
		const raw = unescapeNal(nal!);
		const header = parseSliceHeader(raw, parseSps(cabac.sps), pps)!;
		const writer = new BitWriter();
		writeSliceHeader(writer, { ...header, pocLsb: step(index % 20) & 15 }, sps, pps);
		writer.alignOne();
		writer.appendBits(raw, Math.ceil(header.dataBit / 8) * 8, raw.length * 8);
		return [escapeNal(writer.bytes()).slice()];
	});
	return { avcC: buildAvcC(writeSps(sps), [cabac.pps]), packets };
}

/** The raw sample stream with the header lengths of another encoder. */
function withHeaders(
	spsPatch: Partial<ReturnType<typeof parseSps>>,
	ppsPatch: Partial<ReturnType<typeof parsePps>>
): typeof pcm {
	const source = { sps: parseSps(pcm.sps), pps: parsePps(pcm.pps) };
	const sps = writeSps({ ...source.sps, ...spsPatch });
	const pps = writePps({ ...source.pps, ...ppsPatch });
	const packets = pcm.packets.map((nals) =>
		nals.map((nal) => {
			const raw = unescapeNal(nal);
			const header = parseSliceHeader(raw, source.sps, source.pps)!;
			const writer = new BitWriter();
			const ppsId = parsePps(pps).id;
			writeSliceHeader(writer, { ...header, ppsId }, parseSps(sps), parsePps(pps));
			writer.appendBits(raw, header.dataBit, rbspStopBit(raw) + 1);
			writer.alignZero();
			return escapeNal(writer.bytes()).slice();
		})
	);
	return { sps, pps, avcC: buildAvcC(sps, [pps]), packets };
}

describe('slice headers', () => {
	it('writes back reference changes, marking and deblocking', () => {
		const sps = { ...parseSps(cabac.sps), pocType: 0, log2MaxPocLsb: 6 };
		const pps = { ...parsePps(cabac.pps), picOrderPresent: true };
		const header: ParsedSliceHeader = {
			nalType: 1,
			nalRefIdc: 2,
			firstMb: 5,
			type: 0,
			wholePicture: true,
			ppsId: 0,
			frameNum: 9,
			idrPicId: 0,
			pocLsb: 33,
			deltaPocBottom: -1,
			deltaPoc0: 0,
			deltaPoc1: 0,
			redundantPicCnt: 0,
			numRefIdx: 3,
			numRefIdxCoded: true,
			refListModifications: [
				[0, 1],
				[2, 0]
			],
			noOutputOfPriorPics: false,
			longTermReference: false,
			marking: [
				[1, 2, 0],
				[3, 0, 1],
				[5, 0, 0]
			],
			cabacInitIdc: 2,
			qp: 31,
			disableDeblocking: 2,
			alphaOffset: -4,
			betaOffset: 6,
			dataBit: 0
		};
		const writer = new BitWriter();
		writeSliceHeader(writer, header, sps, pps);
		const dataBit = writer.position;
		writer.alignOne();
		expect(parseSliceHeader(writer.bytes(), sps, pps)).toEqual({ ...header, dataBit });
	});

	it('writes back B slice headers with direct prediction, L1 modifications and explicit weights', () => {
		const sps = { ...parseSps(cabac.sps), pocType: 0, log2MaxPocLsb: 6, maxReorderFrames: 2 };
		const pps = {
			...parsePps(cabac.pps),
			numRefIdxDefault: 3,
			numRefIdxL1Default: 2,
			weightedBipredIdc: 1
		};
		const header: ParsedSliceHeader = {
			nalType: 1,
			nalRefIdc: 1,
			firstMb: 0,
			type: 1,
			wholePicture: false,
			ppsId: 0,
			frameNum: 4,
			idrPicId: 0,
			pocLsb: 12,
			deltaPocBottom: 0,
			deltaPoc0: 0,
			deltaPoc1: 0,
			redundantPicCnt: 0,
			directSpatialMvPred: false,
			numRefIdx: 2,
			numRefIdxL1: 2,
			numRefIdxCoded: true,
			refListModifications: [[0, 2]],
			refListModificationsL1: [[1, 0]],
			predWeightTable: {
				lumaLog2WeightDenom: 5,
				chromaLog2WeightDenom: 4,
				l0: [{ luma: [24, -3], chroma: [16, 1, 12, -2] }, {}],
				l1: [{}, { luma: [8, 2] }]
			},
			noOutputOfPriorPics: false,
			longTermReference: false,
			marking: [[1, 1, 0]],
			cabacInitIdc: 1,
			qp: 28,
			disableDeblocking: 0,
			alphaOffset: 0,
			betaOffset: 0,
			dataBit: 0
		};
		const writer = new BitWriter();
		writeSliceHeader(writer, header, sps, pps);
		const dataBit = writer.position;
		writer.alignOne();
		expect(parseSliceHeader(writer.bytes(), sps, pps)).toEqual({ ...header, dataBit });
	});

	it('returns null for an SP or SI slice', () => {
		// first_mb 0 (1), slice_type 3 SP (00100) -> 10010000 = 0x90.
		expect(
			parseSliceHeader(hex('4190000000'), parseSps(cabac.sps), parsePps(cabac.pps))
		).toBeNull();
	});
});

describe('StreamJoiner', () => {
	it('joins alternating encoders into one valid stream without touching slice data', () => {
		const joiner = new StreamJoiner([cabac.avcC, cavlc.avcC]);
		const output = parseAvcC(joiner.description);
		expect(output.sps).toHaveLength(1);
		expect(output.sps[0]).toMatchObject({ profileIdc: 77, maxRefFrames: 2, maxReorderFrames: 0 });
		expect(output.pps.map((pps) => pps.cabac)).toEqual([true, false]);
		expect(joiner.codec).toBe('avc1.4d400a');

		const state = createJoinState();
		const joined: Slice[][] = [];
		const source: Slice[][] = [];
		for (const group of [0, 20]) {
			for (const [input, stream] of [cabac, cavlc].entries()) {
				for (const nals of stream.packets.slice(group, group + 20)) {
					const packet = joinNals([stream.sps, stream.pps, hex('0605'), ...nals, hex('0cff80')]);
					joined.push(readSlices(joiner.rewritePacket(packet, input, state), joiner.description));
					source.push(readSlices(joinNals(nals), stream.avcC));
				}
			}
		}
		expect(joined).toHaveLength(80);
		expect(joined.map((slices) => slices.map((slice) => slice.data))).toEqual(
			source.map((slices) => slices.map((slice) => slice.data))
		);
		// The sources count frames in 4 bits; the output counts through every group of 20.
		expect(joined.map((slices) => slices.map((slice) => slice.header.frameNum))).toEqual(
			source.map((slices, index) => slices.map(() => index % 20))
		);
		const idr = joined.filter((slices) => slices[0]!.header.nalType === 5);
		const ids = idr.map((slices) => slices[0]!.header.idrPicId);
		expect(ids).toHaveLength(4);
		expect(ids.every((id, index) => index === 0 || id !== ids[index - 1])).toBe(true);
	});

	it.each([
		['one CAVLC input', [pcm]],
		['CABAC and CAVLC inputs', [cabac, pcm]],
		[
			'CAVLC inputs that count frames in 4 and 15 bits',
			[withHeaders({ log2MaxFrameNum: 15 }, {}), pcm]
		],
		[
			'CAVLC inputs with other parameter set ids',
			[withHeaders({}, { id: 5 }), withHeaders({}, { id: 1 }), pcm]
		]
	])('keeps raw samples on byte boundaries for %s', (_, streams) => {
		const joiner = new StreamJoiner(streams.map((stream) => stream.avcC));
		const state = createJoinState();
		let blocks = 0;
		// The sources give their two groups different IDR ids, so both must be tried.
		for (const group of [0, 2]) {
			for (const [input, stream] of streams.entries()) {
				if (stream === cabac) {
					joiner.rewritePacket(joinNals(cabac.packets[0]!), input, state);
					continue;
				}
				for (const nals of stream.packets.slice(group, group + 2)) {
					const packet = joiner.rewritePacket(joinNals(nals), input, state);
					const joined = [...packetNals(packet)].map((nal) => Buffer.from(unescapeNal(nal)));
					for (const [index, nal] of nals.entries()) {
						const raw = Buffer.from(unescapeNal(nal));
						// Only the slice with the 384 raw samples is this long.
						if (raw.length < 384) continue;
						blocks++;
						expect(joined[index]!.includes(raw.subarray(100, 300))).toBe(true);
					}
				}
			}
		}
		expect(blocks).toBe(4 * streams.filter((stream) => stream !== cabac).length);
	});

	it('gives IDR pictures in a row different ids, also across segments', () => {
		const joiner = new StreamJoiner([cabac.avcC, pcm.avcC]);
		const ids = [0, 1, 2].flatMap((segment) => {
			const state = createJoinState(segment);
			const read = (nals: Uint8Array[], input: number) => {
				const packet = joiner.rewritePacket(joinNals(nals), input, state);
				return readSlices(packet, joiner.description)[0]!.header.idrPicId;
			};
			// The two IDR pictures of the source have ids 0 and 1.
			const sources = [0, 0, 2, 2].map((index) => read(pcm.packets[index]!, 1));
			return [...sources, read(cabac.packets[0]!, 0), read(pcm.packets[0]!, 1)];
		});
		expect(ids).toHaveLength(18);
		expect(ids.filter((id, index) => id === ids[index - 1])).toEqual([]);
	});

	it('gives new slices the same place in the stream as copied ones', () => {
		const joiner = new StreamJoiner([cabac.avcC, cavlc.avcC]);
		const copyState = createJoinState(3);
		const newState = createJoinState(3);
		const rebuilt = cabac.packets.slice(0, 20).map((nals) => {
			const picture = joiner.startPicture(0, newState);
			const raw = unescapeNal(nals[0]!);
			const header = parseSliceHeader(raw, parseSps(cabac.sps), parsePps(cabac.pps))!;
			const writer = picture.startSlice(header);
			writer.appendBits(raw, Math.ceil(header.dataBit / 8) * 8, raw.length * 8);
			picture.endSlice();
			return picture.finish();
		});
		const copied = cabac.packets
			.slice(0, 20)
			.map((nals) => joiner.rewritePacket(joinNals(nals), 0, copyState));
		expect(rebuilt).toEqual(copied);
		const [nal] = cavlc.packets[0]!;
		const header = parseSliceHeader(nal!, parseSps(cavlc.sps), parsePps(cavlc.pps))!;
		expect(() => joiner.startPicture(1, newState).startSlice(header)).toThrow('need CABAC');
	});

	it('writes steady picture order when an input does not promise decode order', () => {
		const other = withPocType0((picture) => picture * 2);
		const joiner = new StreamJoiner([cabac.avcC, other.avcC]);
		const state = createJoinState();
		const order = other.packets
			.slice(0, 20)
			.map((nals) => readSlices(joiner.rewritePacket(joinNals(nals), 1, state), joiner.description))
			.map(([slice]) => slice!.header.pocLsb);
		expect(order).toEqual(Array.from({ length: 20 }, (_, index) => index * 2));
	});

	it('refuses frames that are shown out of order', () => {
		const other = withPocType0((picture) => (picture === 5 ? 6 : picture * 2));
		const joiner = new StreamJoiner([other.avcC]);
		const state = createJoinState();
		const rewrite = (index: number) =>
			joiner.rewritePacket(joinNals(other.packets[index]!), 0, state);
		for (let index = 0; index < 5; index++) rewrite(index);
		expect(() => rewrite(5)).toThrow('reordered frames');
	});

	it('keeps reference changes when the input frame counter wraps around', () => {
		const sps = { ...parseSps(cabac.sps), maxRefFrames: 4 };
		const pps = parsePps(cabac.pps);
		const joiner = new StreamJoiner([buildAvcC(writeSps(sps), [cabac.pps])]);
		const state = createJoinState();
		const add = (nal: Uint8Array, patch: Partial<SliceHeader>) => {
			const header = parseSliceHeader(unescapeNal(nal), sps, pps)!;
			const picture = joiner.startPicture(0, state);
			picture.startSlice({ ...header, ...patch }).u(8, 0x80);
			picture.endSlice();
			return readSlices(picture.finish(), joiner.description)[0]!.header.refListModifications;
		};
		add(cabac.packets[0]![0]!, {});
		// Two back is said as "14 forward" in a 4 bit counter, then one back as "15 back from there".
		const changes = add(cabac.packets[1]![0]!, {
			refListModifications: [
				[1, 13],
				[0, 14]
			]
		});
		expect(changes).toEqual([
			[0, 1],
			[1, 0]
		]);
	});

	it('refuses streams that disagree, and segments without a start', () => {
		const patched = (patch: Partial<ReturnType<typeof parseSps>>) =>
			buildAvcC(writeSps({ ...parseSps(cabac.sps), ...patch }), [cabac.pps]);
		const colour = { fullRange: false, primaries: 1, transfer: 1, matrix: 1 };
		const join = (...inputs: Uint8Array[]) => new StreamJoiner(inputs);
		expect(() => join(cabac.avcC, patched({ mbWidth: 5 }))).toThrow('different picture sizes');
		expect(() =>
			join(cabac.avcC, patched({ crop: { left: 0, right: 0, top: 0, bottom: 8 } }))
		).toThrow('cropped differently');
		expect(() =>
			join(patched({ colour }), patched({ colour: { ...colour, transfer: 13 } }))
		).toThrow('different colours');
		expect(() =>
			join(patched({ colour }), patched({ colour: { ...colour, fullRange: true } }))
		).toThrow('different colour ranges');
		expect(join(cabac.avcC, patched({ colour })).sps.colour).toEqual(colour);

		const joiner = join(cabac.avcC, cavlc.avcC);
		const state = createJoinState();
		joiner.rewritePacket(joinNals(cabac.packets[0]!), 0, state);
		expect(() => joiner.rewritePacket(joinNals(cavlc.packets[1]!), 1, state)).toThrow(
			'does not start with an IDR'
		);
		// CAVLC with a smaller DPB cannot insert synthetic MMCO 1, so manual marking is refused.
		const cavlcSmall = withHeaders({ maxRefFrames: 1 }, {});
		const cavlcBig = withHeaders({ maxRefFrames: 3 }, {});
		const cavlcJoiner = join(cavlcSmall.avcC, cavlcBig.avcC);
		const cavlcState = createJoinState();
		cavlcJoiner.rewritePacket(joinNals(cavlcSmall.packets[0]!), 0, cavlcState);
		const smallHeader = parseSliceHeader(
			unescapeNal(cavlcSmall.packets[1]![0]!),
			parseSps(cavlcSmall.sps),
			parsePps(cavlcSmall.pps)
		)!;
		const manualWriter = new BitWriter();
		writeSliceHeader(
			manualWriter,
			{ ...smallHeader, marking: [[1, 0, 0]] },
			parseSps(cavlcSmall.sps),
			parsePps(cavlcSmall.pps)
		);
		manualWriter.rbspTrailing();
		expect(() =>
			cavlcJoiner.rewritePacket(joinNals([escapeNal(manualWriter.bytes())]), 0, { ...cavlcState })
		).toThrow('reference pictures by hand');

		// CABAC with a smaller DPB emits synthetic MMCO 1 when its source sliding window drops a ref.
		const cabacP1 = joiner.rewritePacket(joinNals(cabac.packets[1]!), 0, { ...state });
		expect(readSlices(cabacP1, joiner.description)[0]!.header.marking).toEqual([[1, 0, 0]]);

		const otherPps = writePps({ ...parsePps(cabac.pps), initQp: 30 });
		expect(() =>
			joiner.rewritePacket(joinNals([otherPps, ...cabac.packets[1]!]), 0, state)
		).toThrow('changes its settings');
	});

	it('preserves B-frame SPS limits, bumps level for DPB, and matches WASM all-skip CABAC', () => {
		const baseSps = parseSps(cabac.sps);
		const basePps = parsePps(cabac.pps);
		const bSps = {
			...baseSps,
			mbWidth: 120,
			mbHeight: 68,
			levelIdc: 40,
			pocType: 0,
			log2MaxPocLsb: 6,
			maxRefFrames: 5,
			maxReorderFrames: 2,
			maxDecFrameBuffering: 5
		};
		const bPps = { ...basePps, numRefIdxDefault: 3, numRefIdxL1Default: 2, weightedBipredIdc: 2 };
		const encSps = {
			...baseSps,
			mbWidth: 120,
			mbHeight: 68,
			levelIdc: 40,
			pocType: 2,
			maxRefFrames: 1,
			maxReorderFrames: 0,
			maxDecFrameBuffering: 1
		};
		const joiner = new StreamJoiner([
			buildAvcC(writeSps(encSps), [writePps(basePps)]),
			buildAvcC(writeSps(bSps), [writePps(bPps)])
		]);
		expect(joiner.sps).toMatchObject({
			levelIdc: 50,
			pocType: 0,
			maxRefFrames: 5,
			maxReorderFrames: 2,
			maxDecFrameBuffering: 5
		});
		expect(joiner.inputs[1]!.pps.get(0)!.output).toMatchObject({
			numRefIdxDefault: 3,
			numRefIdxL1Default: 2,
			weightedBipredIdc: 2
		});

		// Verify pure-TS CABAC all-skip encoder is bit-identical to the WASM kernel.
		const picture = new PictureSyntax(8, 6, 0);
		for (const qp of [18, 26, 38]) {
			picture.reset();
			picture.kind.fill(P_SKIP);
			picture.slice.fill(0);
			picture.qp.fill(qp);
			const header: SliceHeader = {
				nalType: 1,
				nalRefIdc: 0,
				firstMb: 0,
				type: 0,
				ppsId: 0,
				frameNum: 1,
				idrPicId: 0,
				pocLsb: 2,
				deltaPocBottom: 0,
				deltaPoc0: 0,
				deltaPoc1: 0,
				redundantPicCnt: 0,
				numRefIdx: 1,
				refListModifications: [],
				noOutputOfPriorPics: false,
				longTermReference: false,
				cabacInitIdc: 0,
				qp,
				disableDeblocking: 1,
				alphaOffset: 0,
				betaOffset: 0,
				dataBit: 0
			};
			const wasmBytes = writeSliceData(picture, header, baseSps, basePps, 0, 0, 48).slice();
			expect(encodeAllSkipCabac(48, qp)).toEqual(wasmBytes);
		}
		picture.release();
	});
});
