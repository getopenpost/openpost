import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { annexBNals, nalType, unescapeNal } from './bits.ts';
import { parsePps, parseSps } from './parameter-sets.ts';
import { createPlanes, I_4X4, I_PCM, PictureSyntax, type Planes } from './picture.ts';
import {
	createMacroblockPlanes,
	predictInterMacroblock,
	reconstructMacroblock,
	reconstructPicture
} from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { requiredMacroblocks, type ParsedPicture } from './required-macroblocks.ts';
import { parseSliceHeader } from './slice-header.ts';
import { parseSliceData } from './slice-parser.ts';
import type { SliceHeader } from './stream-types.ts';
import {
	addResidual4x4,
	chromaQp,
	forward4x4,
	forwardChromaDc,
	forwardLumaDc,
	inverseChromaDc,
	inverseLumaDc,
	quantise4x4
} from './transform.ts';

// Rotated testsrc2 at 128x96, with the MD5 of each frame as FFmpeg decodes it (-f framemd5).
const STREAMS = {
	// One reference, every fractional vector, vectors that leave the picture, 4x4 and 16x16 intra.
	main: [
		'cb2173c6ce33bd573b1098623b36b5f0',
		'b5a35c2b2abec377dea2c4ca3e2d4800',
		'0c6acbcd3d998758630d14ec9d5d91e5',
		'61fdb2055fab1af890b1a1afa531de3d',
		'c0c2c5ddf1c6661957f755c11098627c',
		'a6ea788959affebab447d5e60af6b277',
		'69a851a62cbeef860609615c5088fcd8',
		'edd11ac1738163554d05947174e5c92d',
		'b02dce5110499afcdc1c6857cdd15977',
		'8ffa8746238b14d45b3c8188cd812668',
		'c24201736f0e584a58f1c4d4f5206e47',
		'dbc13d2c02c48ff578b84ec862cb7d6a'
	],
	// Three references, two slices, the 8x8 transform with every Intra8x8 mode, a chroma QP offset.
	high: [
		'd639e3eb60058403489ca5af836db299',
		'3e35cdfa30ba6121495f1ffc836935ed',
		'b17d92820c91819eab8c1562cad53681',
		'986c128675c0e6f08a9b60d9394925db',
		'b28e6cedf89a08f947855f3a01d57af1',
		'ebd26d21f986ba5a8c24caa43e11c01b',
		'eeecadd3499ee3c52008412e918c7ab3',
		'e82e189ee6fff39292343bc12048e7e6',
		'21ff9e5f20fc177e671857790c2d02b2',
		'6bf9f786dbed39a68fa70c633b3e2370'
	]
};

function parseStream(name: keyof typeof STREAMS): ParsedPicture[] {
	const url = new URL(`../fixtures/avc-reconstruct-${name}.264`, import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	const sps = parseSps(nals.find((nal) => nalType(nal) === 7)!);
	const pps = parsePps(nals.find((nal) => nalType(nal) === 8)!);
	const tracker = new ReferencePictures<number>(sps);
	const pictures: ParsedPicture[] = [];
	let headers: SliceHeader[] = [];
	let references: number[][] = [];
	for (const nal of nals) {
		if (nalType(nal) !== 1 && nalType(nal) !== 5) continue;
		const rbsp = unescapeNal(nal);
		const header = parseSliceHeader(rbsp, sps, pps)!;
		if (header.firstMb === 0) {
			if (pictures.length > 0) tracker.finish(headers[0], pictures.length - 1);
			tracker.start(header);
			headers = [];
			references = [];
			const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
			pictures.push({ picture, headers, pps, references });
		}
		references.push(tracker.list(header));
		headers.push(header);
		parseSliceData(rbsp, header, sps, pps, pictures.at(-1)!.picture, headers.length - 1);
	}
	return pictures;
}

function decode(pictures: ParsedPicture[], work?: ReturnType<typeof requiredMacroblocks>) {
	const decoded: Planes[] = [];
	for (const [index, { picture, headers, pps, references }] of pictures.entries()) {
		const out = createPlanes(picture.mbWidth, picture.mbHeight);
		// Anything that is skipped but needed shows up as these values.
		for (const plane of [out.y, out.u, out.v]) plane.fill(0xa5);
		const lists = references.map((list) => list.map((reference) => decoded[reference]));
		reconstructPicture(picture, headers, pps, lists, out, work?.[index]);
		decoded.push(out);
	}
	return decoded;
}

const md5 = ({ y, u, v }: Planes) => createHash('md5').update(y).update(u).update(v).digest('hex');

function macroblockSamples(planes: Planes, mbX: number, mbY: number): number[] {
	const samples: number[] = [];
	for (let y = 0; y < 16; y++)
		for (let x = 0; x < 16; x++)
			samples.push(planes.y[(mbY * 16 + y) * planes.width + mbX * 16 + x]);
	for (const plane of [planes.u, planes.v])
		for (let y = 0; y < 8; y++)
			for (let x = 0; x < 8; x++)
				samples.push(plane[((mbY * 8 + y) * planes.width) / 2 + mbX * 8 + x]);
	return samples;
}

describe('picture reconstruction', () => {
	it.each(['main', 'high'] as const)('decodes the %s stream exactly as FFmpeg does', (name) => {
		expect(decode(parseStream(name)).map(md5)).toEqual(STREAMS[name]);
	});

	it.each(['main', 'high'] as const)('decodes part of the %s stream exactly', (name) => {
		const pictures = parseStream(name);
		const full = decode(pictures);
		const { mbCount, mbWidth } = pictures[0].picture;
		const needed = pictures.map(() => new Uint8Array(mbCount));
		for (const map of needed) map[mbWidth + 1] = 1;
		const work: ReturnType<typeof requiredMacroblocks> = [];
		const starts = pictures.flatMap(({ headers }, index) =>
			headers[0].nalType === 5 ? [index] : []
		);
		for (const [group, start] of starts.entries()) {
			const end = starts[group + 1] ?? pictures.length;
			const relative = pictures.slice(start, end).map((parsed) => ({
				...parsed,
				references: parsed.references.map((list) => list.map((reference) => reference - start))
			}));
			work.push(...requiredMacroblocks(relative, needed.slice(start, end)));
		}
		const partial = decode(pictures, work);
		for (let index = 0; index < pictures.length; index++)
			expect(macroblockSamples(partial[index], 1, 1)).toEqual(macroblockSamples(full[index], 1, 1));
		const last = work.at(-1)!.reconstruct.reduce((sum, value) => sum + value, 0);
		expect(last).toBeGreaterThan(0);
		expect(last).toBeLessThan(mbCount / 2);
	});

	it('predicts one macroblock into its own buffer', () => {
		const pictures = parseStream('main');
		const { picture, headers, pps, references } = pictures[1];
		const refs = [decode(pictures.slice(0, 1))[0]];
		expect(references).toEqual([[0]]);
		const buffer = createMacroblockPlanes();
		const out = createPlanes(picture.mbWidth, picture.mbHeight);
		let compared = 0;
		for (let mb = 0; mb < picture.mbCount; mb++) {
			if (picture.kind[mb] >= I_4X4 || picture.cbp[mb] !== 0) continue;
			predictInterMacroblock(picture, mb, refs, buffer, 0, 0);
			reconstructMacroblock(picture, pps, mb, refs, out);
			const mbX = mb % picture.mbWidth;
			const mbY = Math.floor(mb / picture.mbWidth);
			expect(macroblockSamples(buffer, 0, 0)).toEqual(macroblockSamples(out, mbX, mbY));
			compared++;
		}
		expect(headers).toHaveLength(1);
		expect(compared).toBeGreaterThan(5);
	});

	it('copies the samples of an I_PCM macroblock', () => {
		const [{ pps }] = parseStream('main');
		const picture = new PictureSyntax(1, 1);
		picture.kind[0] = I_PCM;
		const start = picture.allocateCoefs(0);
		const samples = Array.from({ length: 384 }, (_, index) => (index * 7) & 255);
		picture.coefs.set(samples, start);
		const out = createPlanes(1, 1);
		reconstructMacroblock(picture, pps, 0, [], out);
		expect(macroblockSamples(out, 0, 0)).toEqual(samples);
	});

	it('throws instead of silently skipping a macroblock with missing levels', () => {
		// The first picture is a key frame, so it needs no reference pictures.
		const [{ picture, pps }] = parseStream('main');
		const out = createPlanes(picture.mbWidth, picture.mbHeight);
		let coded = -1;
		for (let mb = 0; mb < picture.mbCount; mb++) {
			if (picture.cbp[mb] !== 0 && picture.coefStart[mb] >= 0) {
				coded = mb;
				break;
			}
		}
		expect(coded).toBeGreaterThanOrEqual(0);
		const reconstruct = () => reconstructMacroblock(picture, pps, coded, [], out);
		expect(reconstruct).not.toThrow();
		picture.coefStart[coded] = -1;
		expect(reconstruct).toThrow(WebAssembly.RuntimeError);

		const pcm = new PictureSyntax(1, 1, 0);
		pcm.kind[0] = I_PCM;
		pcm.coefStart[0] = -1;
		expect(() => reconstructMacroblock(pcm, pps, 0, [], createPlanes(1, 1))).toThrow(
			WebAssembly.RuntimeError
		);
	});
});

describe('residuals', () => {
	const noise = (seed: number) => {
		let state = seed;
		return Uint8Array.from({ length: 16 }, () => {
			state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
			return 64 + ((state >> 16) & 127);
		});
	};
	const flat = new Uint8Array(16).fill(128);

	it.each([4, 20, 36])('comes back within the quantiser step at QP %i', (qp) => {
		// Qstep doubles every 6 QP and is 0.625 at QP 0.
		const step = 0.625 * 2 ** (qp / 6);
		for (let seed = 1; seed < 40; seed++) {
			const source = noise(seed);
			const coefs = new Int32Array(16);
			const levels = new Int16Array(16);
			forward4x4(source, 0, 4, flat, 0, 4, coefs, 0);
			const count = quantise4x4(coefs, 0, qp, 32, levels, 0, 0);
			expect(count).toBe(levels.filter((level) => level !== 0).length);
			const out = flat.slice();
			if (count > 0) addResidual4x4(levels, 0, count, 0, 0, qp, out, 0, 4);
			const error = out.reduce((sum, value, i) => sum + (value - source[i]) ** 2, 0) / 16;
			// Uniform rounding leaves step^2 / 12 on average; one block stays well under step^2 / 2.
			expect(error).toBeLessThan(step ** 2 / 2 + 1);
		}
	});

	it('carries flat luma and chroma levels through the DC transforms', () => {
		for (const qp of [10, 22, 30]) {
			const levels = new Int16Array(16);
			const out = new Int32Array(16);
			// A 4x4 block that differs by 10 everywhere has a DC of 160, and comes back as 10 * 64.
			expect(forwardLumaDc(new Int32Array(16).fill(160), qp, 32, levels, 0)).toBe(1);
			inverseLumaDc(levels, 0, qp, out);
			for (const dc of out) expect(Math.abs(dc / 64 - 10)).toBeLessThan(1);
			expect(forwardChromaDc(new Int32Array(4).fill(160), qp, 32, levels, 0)).toBe(1);
			inverseChromaDc(levels, 0, qp, out);
			for (const dc of out.subarray(0, 4)) expect(Math.abs(dc / 64 - 10)).toBeLessThan(1);
		}
	});

	it('maps luma to chroma QP as table 8-15 does', () => {
		expect([20, 29, 30, 39, 51].map((qp) => chromaQp(qp, 0))).toEqual([20, 29, 29, 35, 39]);
		expect(chromaQp(51, 12)).toBe(39);
		expect(chromaQp(3, -12)).toBe(0);
	});
});

describe('reference pictures', () => {
	const header = (frameNum: number, more: Partial<SliceHeader> = {}): SliceHeader => ({
		nalType: 1,
		nalRefIdc: 2,
		firstMb: 0,
		type: 0,
		ppsId: 0,
		frameNum,
		idrPicId: 0,
		pocLsb: 0,
		deltaPocBottom: 0,
		deltaPoc0: 0,
		deltaPoc1: 0,
		redundantPicCnt: 0,
		numRefIdx: 1,
		refListModifications: [],
		noOutputOfPriorPics: false,
		longTermReference: false,
		cabacInitIdc: 0,
		qp: 26,
		disableDeblocking: 0,
		alphaOffset: 0,
		betaOffset: 0,
		dataBit: 0,
		...more
	});
	const idr = header(0, { nalType: 5, type: 2, numRefIdx: 0 });
	const tracker = (maxRefFrames: number, gapsInFrameNumAllowed = false) => {
		const references = new ReferencePictures<string>({
			log2MaxFrameNum: 4,
			maxRefFrames,
			gapsInFrameNumAllowed
		});
		const decodePicture = (name: string, slice: SliceHeader) => {
			references.start(slice);
			const list = references.list(slice);
			references.finish(slice, name);
			return list.join(' ');
		};
		decodePicture('idr', idr);
		return { references, decodePicture };
	};

	it('slides past the frame number wrap, newest first', () => {
		const { decodePicture } = tracker(3);
		for (let n = 1; n < 17; n++) decodePicture(`p${n}`, header(n % 16));
		expect(decodePicture('p17', header(1, { numRefIdx: 3 }))).toBe('p16 p15 p14');
	});

	it('follows a stream that drops its only reference with a command on every picture', () => {
		const { references, decodePicture } = tracker(1);
		for (let n = 1; n < 40; n++) {
			const previous = n === 1 ? 'idr' : `p${n - 1}`;
			const slice = header(n % 16, { marking: [[1, 0, 0]] });
			expect(decodePicture(`p${n}`, slice)).toBe(previous);
			expect(references.uses(previous)).toBe(false);
			expect(references.uses(`p${n}`)).toBe(true);
		}
	});

	it('does not keep pictures that are not references', () => {
		const { decodePicture } = tracker(2);
		decodePicture('p1', header(1));
		decodePicture('dropped', header(2, { nalRefIdc: 0 }));
		expect(decodePicture('p2', header(2, { numRefIdx: 2 }))).toBe('p1 idr');
	});

	it('reorders a list and shifts the rest', () => {
		const { decodePicture } = tracker(4);
		for (let n = 1; n < 4; n++) decodePicture(`p${n}`, header(n));
		const slice = header(4, {
			numRefIdx: 4,
			// 4 - 3 is picture 1, then 1 + 2 is picture 3.
			refListModifications: [
				[0, 2],
				[1, 1]
			]
		});
		expect(decodePicture('p4', slice)).toBe('p1 p3 p2 idr');
	});

	it('keeps long-term pictures behind the short-term ones until they are dropped', () => {
		const { references, decodePicture } = tracker(3);
		decodePicture('p1', header(1, { marking: [[3, 0, 0]] }));
		expect(decodePicture('p2', header(2, { numRefIdx: 2 }))).toBe('p1 idr');
		for (let n = 3; n < 9; n++) decodePicture(`p${n}`, header(n));
		const slice = header(9, {
			numRefIdx: 3,
			refListModifications: [[2, 0]],
			marking: [[2, 0, 0]]
		});
		expect(decodePicture('p9', slice)).toBe('idr p8 p7');
		expect(references.uses('idr')).toBe(false);
	});

	it('refuses a slice whose reference was never sent', () => {
		const { references } = tracker(4, true);
		const slice = header(3, { numRefIdx: 1 });
		references.start(slice);
		expect(() => references.list(slice)).toThrow('not there');
	});
});
