import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { annexBNals, nalType, unescapeNal } from './bits.ts';
import { neighbourFlags, skipVector, vectorX, vectorY } from './motion-vectors.ts';
import { parsePps, parseSps } from './parameter-sets.ts';
import {
	BLK_TO_RAS,
	COEF_CB_DC,
	COEF_CHROMA_AC,
	COEF_LUMA_DC,
	I_16X16,
	I_4X4,
	I_8X8,
	I_PCM,
	NZ_PER_MB,
	P_16X16,
	P_16X8,
	P_8X16,
	P_8X8,
	P_SKIP,
	PictureSyntax,
	SUB_8X8
} from './picture.ts';
import { PCM_CBP, parseSliceData, ReplayLog, SliceCheckpoints } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import { parseSliceHeader } from './slice-header.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

interface Slice {
	rbsp: Uint8Array;
	header: SliceHeader;
	sps: SequenceParameters;
	pps: PictureParameters;
	/** Index in its picture. */
	index: number;
}

/** Streams that x264 encoded from FFmpeg's test pattern. */
function loadSlices(name: string): Slice[] {
	const stream = readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
	const slices: Slice[] = [];
	let sps: SequenceParameters | undefined;
	let pps: PictureParameters | undefined;
	for (const nal of annexBNals(new Uint8Array(stream))) {
		if (nalType(nal) === 7) sps = parseSps(nal);
		if (nalType(nal) === 8) pps = parsePps(nal);
		if (nalType(nal) !== 1 && nalType(nal) !== 5) continue;
		const rbsp = unescapeNal(nal);
		const header = parseSliceHeader(rbsp, sps!, pps!)!;
		const index = header.firstMb === 0 ? 0 : slices.at(-1)!.index + 1;
		slices.push({ rbsp, header, sps: sps!, pps: pps!, index });
	}
	return slices;
}

/** x264 may set the last padding bit after the stop bit, which no other encoder can know. */
function expectSamePayload(written: Uint8Array, slice: Slice) {
	const source = slice.rbsp.subarray((slice.header.dataBit + 7) >> 3);
	const last = written.length - 1;
	expect(written.length).toBe(source.length);
	expect(written.subarray(0, last)).toEqual(source.subarray(0, last));
	expect(source[last]! & ~1).toBe(written[last]! & ~1);
}

/** `inside` counts the macroblocks that are not the first of their slice. */
const streams = [
	{ name: 'avc-cabac.264', slices: 40, inside: 440 },
	// 8x8 transform, 3 references, 2 slices per picture, cabac_init_idc 2, constrained intra.
	{ name: 'avc-cabac-high.264', slices: 12, inside: 168 }
];

describe.each(streams)('slice data of $name', ({ name, slices: count, inside }) => {
	const slices = loadSlices(name);
	const { mbWidth, mbHeight } = slices[0]!.sps;

	it('is the same after parsing and writing', () => {
		expect(slices.length).toBe(count);
		const picture = new PictureSyntax(mbWidth, mbHeight);
		slices.forEach((slice, i) => {
			const { rbsp, header, sps, pps, index } = slice;
			if (index === 0) picture.reset();
			const end = parseSliceData(rbsp, header, sps, pps, picture, index);
			expect(end).toBe(slices[i + 1]?.header.firstMb || picture.mbCount);
			expectSamePayload(
				writeSliceData(picture, header, sps, pps, index, header.firstMb, end),
				slice
			);
		});
	});

	it('is the same when writing continues at any macroblock', () => {
		const picture = new PictureSyntax(mbWidth, mbHeight);
		const checkpoints = new SliceCheckpoints(mbWidth, mbHeight);
		let continued = 0;
		for (const slice of slices) {
			const { rbsp, header, sps, pps, index } = slice;
			const end = slices[slices.indexOf(slice) + 1]?.header.firstMb || picture.mbCount;
			for (let mb = header.firstMb; mb < end; mb++) {
				if (index === 0) picture.reset();
				checkpoints.reset();
				checkpoints.named = mb;
				parseSliceData(rbsp, header, sps, pps, picture, index, checkpoints);
				expect(checkpoints.mb[checkpoints.find(mb, index)]).toBe(mb);
				if (mb > header.firstMb) continued++;
				expectSamePayload(
					writeSliceData(picture, header, sps, pps, index, header.firstMb, end, {
						rbsp,
						dataBit: header.dataBit,
						checkpoints,
						firstChanged: mb
					}),
					slice
				);
			}
		}
		expect(continued).toBe(inside);
	});

	it('matches large buffers when coefs and replay grow from tiny buffers', () => {
		const mbCount = mbWidth * mbHeight;
		const large = new PictureSyntax(mbWidth, mbHeight, mbCount);
		const largeReplay = new ReplayLog(mbCount, 1 << 18);
		const checkpoints = new SliceCheckpoints(mbWidth, mbHeight);
		const noChanges = new Uint8Array(mbCount);
		const sparseChanges = new Uint8Array(mbCount);
		for (let mb = 0; mb < mbCount; mb += 5) sparseChanges[mb] = 1;
		for (const [coefSlots, replayEntries] of [
			[1, 16],
			[2, 32],
			[3, 64]
		] as const) {
			const tiny = new PictureSyntax(mbWidth, mbHeight, coefSlots);
			const tinyReplay = new ReplayLog(mbCount, replayEntries);
			slices.forEach((slice, i) => {
				const { rbsp, header, sps, pps, index } = slice;
				const end = slices[i + 1]?.header.firstMb || mbCount;
				if (index === 0) {
					large.reset();
					largeReplay.reset(0);
					tiny.reset();
					tinyReplay.reset(0);
					checkpoints.reset();
				}
				expect(parseSliceData(rbsp, header, sps, pps, large, index, undefined, largeReplay)).toBe(
					end
				);
				expect(parseSliceData(rbsp, header, sps, pps, tiny, index, checkpoints, tinyReplay)).toBe(
					end
				);
				for (let mb = header.firstMb; mb < end; mb++) {
					expect(describeMacroblock(tiny, mb)).toEqual(describeMacroblock(large, mb));
				}
				expectSamePayload(
					writeSliceData(tiny, header, sps, pps, index, header.firstMb, end, {
						rbsp,
						dataBit: header.dataBit,
						checkpoints,
						firstChanged: header.firstMb,
						replay: tinyReplay,
						changed: noChanges
					}),
					slice
				);
				expectSamePayload(
					writeSliceData(tiny, header, sps, pps, index, header.firstMb, end, {
						rbsp,
						dataBit: header.dataBit,
						checkpoints,
						firstChanged: header.firstMb,
						replay: tinyReplay,
						changed: sparseChanges
					}),
					slice
				);
			});
			tiny.release();
			tinyReplay.release();
		}
		checkpoints.release();
		large.release();
		largeReplay.release();
	});
});

// SAFETY: slice data only reads these fields of the parameter sets.
const sps = { mbWidth: 6, mbHeight: 5 } as SequenceParameters;
// SAFETY: as above.
const pps = {
	cabac: true,
	transform8x8Mode: true,
	constrainedIntraPred: false
} as PictureParameters;

/** A picture with every macroblock type and random valid fields, in two slices. */
function randomPicture(seed: number, intraOnly: boolean, headers: SliceHeader[]) {
	let state = seed;
	const random = (below: number) => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return (state >> 12) % below;
	};
	const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
	const flat = new Int16Array(408);
	const level = () => {
		const sizes = [1, 1, 1, 1, 3, 20, 2000];
		return (1 + random(sizes[random(7)]!)) * (random(2) ? 1 : -1);
	};
	const block = (start: number, count: number, must: boolean) => {
		const wanted = random(3) || must ? 1 + random(count) : 0;
		let coded = 0;
		for (let i = 0; i < count && coded < wanted; i++) {
			if (random(2) || (must && i === count - 1 && coded === 0)) {
				flat[start + i] = level();
				coded++;
			}
		}
		return coded;
	};
	let qp = 0;
	for (let mb = 0; mb < picture.mbCount; mb++) {
		const index = mb < headers[1]!.firstMb ? 0 : 1;
		if (mb === headers[index]!.firstMb) qp = headers[index]!.qp;
		picture.slice[mb] = index;
		const kind = intraOnly ? I_4X4 + random(4) : random(9);
		picture.kind[mb] = kind;
		picture.coefStart[mb] = -1;
		picture.ref.fill(-1, mb * 4, mb * 4 + 4);
		if (kind === P_SKIP) {
			const vector = skipVector(picture, mb, neighbourFlags(picture, mb));
			picture.ref.fill(0, mb * 4, mb * 4 + 4);
			for (let i = mb * 32; i < mb * 32 + 32; i += 2) {
				picture.mv[i] = vectorX(vector);
				picture.mv[i + 1] = vectorY(vector);
			}
		} else if (kind < I_4X4) {
			for (let b8 = 0; b8 < 4; b8++) {
				const sub = random(4);
				if (kind === P_8X8) picture.sub[mb * 4 + b8] = sub;
				const other = kind === P_16X8 ? b8 & 2 : kind === P_8X16 ? b8 & 1 : kind === P_8X8 ? b8 : 0;
				picture.ref[mb * 4 + b8] =
					other === b8 ? random(headers[index]!.numRefIdx) : picture.ref[mb * 4 + other]!;
			}
			for (let ras = 0; ras < 16; ras++) {
				let first = 0;
				if (kind === P_16X8) first = ras & 8;
				if (kind === P_8X16) first = ras & 2;
				if (kind === P_8X8) {
					const sub = picture.sub[mb * 4 + (ras >> 3) * 2 + ((ras & 2) >> 1)]!;
					first = ras & (10 | (sub & 1 ? 4 : 0) | (sub & 2 ? 1 : 0));
				}
				const at = (mb * 16 + ras) * 2;
				const from = (mb * 16 + first) * 2;
				const range = [3, 40, 3000][random(3)]!;
				picture.mv[at] = first === ras ? random(range) - (range >> 1) : picture.mv[from]!;
				picture.mv[at + 1] = first === ras ? random(range) - (range >> 1) : picture.mv[from + 1]!;
			}
		}
		if (kind === I_PCM) {
			const start = picture.allocateCoefs(mb);
			for (let i = 0; i < 384; i++) picture.coefs[start + i] = random(256);
			picture.cbp[mb] = PCM_CBP;
			picture.nonZero.fill(16, mb * NZ_PER_MB, (mb + 1) * NZ_PER_MB);
		}
		if (kind >= I_4X4 && kind !== I_PCM) picture.intraChromaMode[mb] = random(4);
		if (kind === I_16X16) picture.intra16Mode[mb] = random(4);
		if (kind === I_4X4 || kind === I_8X8) {
			for (let blk = 0; blk < 16; blk++) {
				const ras = BLK_TO_RAS[blk]!;
				const first = kind === I_8X8 ? ras & 10 : ras;
				const modes = picture.intraMode;
				modes[mb * 16 + ras] = first === ras ? random(9) : modes[mb * 16 + first]!;
			}
		}
		if (kind !== P_SKIP && kind !== I_PCM) {
			const luma = kind === I_16X16 ? random(2) * 15 : random(16);
			const cbp = luma | (random(3) << 4);
			picture.cbp[mb] = cbp;
			const whole =
				kind !== P_8X8 || picture.sub.subarray(mb * 4, mb * 4 + 4).every((sub) => sub === SUB_8X8);
			const wide = kind === I_8X8 || (kind < I_4X4 && luma !== 0 && whole && random(2) === 1);
			picture.transform8x8[mb] = wide ? 1 : 0;
			if (cbp !== 0 || kind === I_16X16) {
				qp = random(2) ? random(52) : qp;
				flat.fill(0);
				const counts = picture.nonZero.subarray(mb * NZ_PER_MB, (mb + 1) * NZ_PER_MB);
				if (kind === I_16X16) counts[24] = block(COEF_LUMA_DC, 16, false);
				for (let blk = 0; blk < 16; blk++) {
					if (((luma >> (blk >> 2)) & 1) === 0) continue;
					if (wide) {
						counts[blk] = blk & 3 ? counts[blk & 12]! : block(blk * 16, 64, true);
					} else if (kind === I_16X16) counts[blk] = block(blk * 16 + 1, 15, false);
					else counts[blk] = block(blk * 16, 16, false);
				}
				if (cbp > 15) {
					counts[25] = block(COEF_CB_DC, 4, false);
					counts[26] = block(COEF_CB_DC + 4, 4, false);
				}
				for (let blk = 0; cbp > 31 && blk < 8; blk++) {
					counts[16 + blk] = block(COEF_CHROMA_AC + blk * 16 + 1, 15, false);
				}
				picture.packCoefs(mb, flat);
			}
		}
		picture.qp[mb] = qp;
	}
	return picture;
}

/** Everything that means something for a macroblock. */
function describeMacroblock(picture: PictureSyntax, mb: number) {
	const kind = picture.kind[mb]!;
	const part = (array: ArrayLike<number>, size: number) =>
		Array.from({ length: size }, (_, i) => array[mb * size + i]!);
	const unpacked = picture.unpackCoefs(mb);
	return {
		kind,
		slice: picture.slice[mb],
		sub: kind === P_8X8 ? part(picture.sub, 4) : null,
		ref: part(picture.ref, 4),
		mv: part(picture.mv, 32),
		intraMode: kind === I_4X4 || kind === I_8X8 ? part(picture.intraMode, 16) : null,
		intra16Mode: kind === I_16X16 ? picture.intra16Mode[mb] : null,
		intraChromaMode: picture.intraChromaMode[mb],
		transform8x8: picture.transform8x8[mb],
		cbp: picture.cbp[mb],
		qp: picture.qp[mb],
		nonZero: part(picture.nonZero, NZ_PER_MB),
		coefs: unpacked === null ? null : Array.from(unpacked)
	};
}

describe('slice data of random pictures', () => {
	const header = (firstMb: number, type: 0 | 2, qp: number, cabacInitIdc: number) =>
		// SAFETY: slice data reads no other header fields.
		({
			firstMb,
			type,
			qp,
			cabacInitIdc,
			numRefIdx: type === 0 ? 5 : 0,
			dataBit: 13
		}) as SliceHeader;

	it.each([
		{ type: 2 as const, name: 'I' },
		{ type: 0 as const, name: 'P' }
	])('keeps every field of $name slices', ({ type }) => {
		const kinds = new Set<number>();
		for (let seed = 1; seed <= 60; seed++) {
			const headers = [header(0, type, 26, seed % 3), header(13, type, 40, (seed + 1) % 3)];
			const picture = randomPicture(seed, type === 2, headers);
			const parsed = new PictureSyntax(sps.mbWidth, sps.mbHeight);
			headers.forEach((own, index) => {
				const end = headers[index + 1]?.firstMb ?? picture.mbCount;
				const payload = writeSliceData(picture, own, sps, pps, index, own.firstMb, end);
				const rbsp = new Uint8Array(payload.length + 2);
				rbsp.set(payload, 2);
				expect(parseSliceData(rbsp, own, sps, pps, parsed, index)).toBe(end);
			});
			for (let mb = 0; mb < picture.mbCount; mb++) {
				kinds.add(picture.kind[mb]!);
				expect(describeMacroblock(parsed, mb)).toEqual(describeMacroblock(picture, mb));
			}
		}
		expect(kinds.size).toBe(type === 2 ? 4 : 9);
	});

	it.each([
		{ type: 2 as const, name: 'I' },
		{ type: 0 as const, name: 'P' }
	])('grows tiny coefs and replay buffers mid-macroblock on random $name slices', ({ type }) => {
		const mbCount = sps.mbWidth * sps.mbHeight;
		const checkpoints = new SliceCheckpoints(sps.mbWidth, sps.mbHeight);
		const noChanges = new Uint8Array(mbCount);
		const halfKeep = new Uint8Array(mbCount);
		for (let mb = 0; mb < mbCount; mb++) halfKeep[mb] = mb % 2;
		for (let seed = 1; seed <= 20; seed++) {
			const headers = [header(0, type, 26, seed % 3), header(13, type, 40, (seed + 1) % 3)];
			const picture = randomPicture(seed, type === 2, headers);
			const payloads = headers.map((own, index) => {
				const end = headers[index + 1]?.firstMb ?? mbCount;
				const payload = writeSliceData(picture, own, sps, pps, index, own.firstMb, end);
				const rbsp = new Uint8Array(payload.length + 2);
				rbsp.set(payload, 2);
				return { payload, rbsp, end };
			});
			const tiny = new PictureSyntax(sps.mbWidth, sps.mbHeight, 1);
			const tinyReplay = new ReplayLog(mbCount, 16);
			tiny.reset();
			tinyReplay.reset(0);
			checkpoints.reset();
			headers.forEach((own, index) => {
				const { rbsp, end } = payloads[index]!;
				expect(parseSliceData(rbsp, own, sps, pps, tiny, index, checkpoints, tinyReplay)).toBe(end);
			});
			for (let mb = 0; mb < mbCount; mb++) {
				expect(describeMacroblock(tiny, mb)).toEqual(describeMacroblock(picture, mb));
			}
			headers.forEach((own, index) => {
				const { payload, rbsp, end } = payloads[index]!;
				const replayed = writeSliceData(tiny, own, sps, pps, index, own.firstMb, end, {
					rbsp,
					dataBit: own.dataBit,
					checkpoints,
					firstChanged: own.firstMb,
					replay: tinyReplay,
					changed: noChanges
				});
				expect(replayed).toEqual(payload);
			});
			// Selective levels with tiny buffers and replay must still replay identically.
			const light = new PictureSyntax(sps.mbWidth, sps.mbHeight, 1);
			const lightReplay = new ReplayLog(mbCount, 16);
			light.reset();
			lightReplay.reset(0);
			checkpoints.reset();
			headers.forEach((own, index) => {
				const { rbsp, end } = payloads[index]!;
				expect(
					parseSliceData(rbsp, own, sps, pps, light, index, checkpoints, lightReplay, halfKeep)
				).toBe(end);
			});
			for (let mb = 0; mb < mbCount; mb++) {
				if (halfKeep[mb])
					expect(describeMacroblock(light, mb)).toEqual(describeMacroblock(picture, mb));
			}
			headers.forEach((own, index) => {
				const { payload, rbsp, end } = payloads[index]!;
				const replayed = writeSliceData(light, own, sps, pps, index, own.firstMb, end, {
					rbsp,
					dataBit: own.dataBit,
					checkpoints,
					firstChanged: own.firstMb,
					replay: lightReplay,
					changed: noChanges
				});
				expect(replayed).toEqual(payload);
			});
			picture.release();
			tiny.release();
			tinyReplay.release();
			light.release();
			lightReplay.release();
		}
		checkpoints.release();
	});

	it('refuses fields that the bitstream cannot say', () => {
		const own = header(0, 0, 26, 0);
		const write = (change: (picture: PictureSyntax) => void) => {
			const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
			picture.coefStart.fill(-1);
			picture.qp.fill(26);
			change(picture);
			return writeSliceData(picture, own, sps, pps, 0, 0, picture.mbCount);
		};
		expect(write(() => {}).length).toBeGreaterThan(0);
		expect(() => write((picture) => (picture.mv[8 * 32] = 4))).toThrow(
			'Macroblock 8 cannot be skipped'
		);
		expect(() => write((picture) => (picture.qp[9] = 30))).toThrow('Macroblock 9 has a QP');
		expect(() =>
			write((picture) => {
				picture.kind[7] = P_16X16;
				picture.cbp[7] = 1;
				picture.nonZero[7 * NZ_PER_MB] = 2;
				picture.coefs[picture.allocateCoefs(7)] = 1;
			})
		).toThrow('nonZero does not match');
	});
});
