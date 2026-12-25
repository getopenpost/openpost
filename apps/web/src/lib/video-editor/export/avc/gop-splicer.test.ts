import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPicturePatch, type PicturePatch } from '../../media/planar-picture';
import {
	annexBNals,
	BitWriter,
	escapeNal,
	joinNals,
	nalType,
	packetNals,
	unescapeNal
} from './bits.ts';
import { GopSplicer, type SplicePicture } from './gop-splicer.ts';
import { memory } from './kernel/memory.ts';
import { buildAvcC, parsePps, parseSps, writePps, writeSps } from './parameter-sets.ts';
import { createPlanes, PictureSyntax, type Planes } from './picture.ts';
import { reconstructPicture } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { parseSliceHeader, slicePpsId, writeSliceHeader } from './slice-header.ts';
import { parseSliceData } from './slice-parser.ts';
import { createJoinState, StreamJoiner, StreamJoinError } from './stream-joiner.ts';
import type { SliceHeader } from './stream-types.ts';
import { ToneTranscoder } from './tone-transcoder.ts';

// Rotated testsrc2 at 128x96. `main` has one reference picture. `high` has three, two slices and the
// 8x8 transform. See reconstruct.test.ts. `dense` is 150x38 at QP 3 with noise at the top right, which
// is I_PCM there: a run of those carries a changed QP far from the cover that changed it. `wide` is
// 1024x128, enough macroblocks to keep only the levels near the covers, and it stands still before it
// pans, so that the first guess of which levels to keep falls short.
type Fixture = 'reconstruct-main' | 'reconstruct-high' | 'dense' | 'wide' | 'cavlc';

function load(name: Fixture) {
	const url = new URL(`../fixtures/avc-${name}.264`, import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	const packets: Uint8Array[][] = [];
	for (const nal of nals) {
		if (nalType(nal) !== 1 && nalType(nal) !== 5) continue;
		// first_mb_in_slice is 0 when its first bit is set.
		if ((nal[1] & 0x80) !== 0) packets.push([]);
		packets.at(-1)?.push(nal);
	}
	const description = buildAvcC(
		nals.filter((nal) => nalType(nal) === 7)[0],
		nals.filter((nal) => nalType(nal) === 8).slice(0, 1)
	);
	const joiner = new StreamJoiner([description]);
	const groups: Uint8Array[][] = [];
	for (const packet of packets) {
		if (nalType(packet[0]) === 5) groups.push([]);
		groups.at(-1)?.push(joinNals(packet));
	}
	return { joiner, group: groups[0], groups };
}

/** Decode packets of the joined stream from scratch. */
function decode(joiner: StreamJoiner, packets: readonly Uint8Array[]): Planes[] {
	const { sps } = joiner;
	const tracker = new ReferencePictures<Planes>(sps);
	return packets.map((packet) => {
		const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
		const headers: SliceHeader[] = [];
		const lists: Planes[][] = [];
		let pps = joiner.pps[0];
		let end = 0;
		for (const nal of packetNals(packet)) {
			const rbsp = unescapeNal(nal);
			pps = joiner.pps[slicePpsId(rbsp)];
			const header = parseSliceHeader(rbsp, sps, pps);
			if (!header) throw new Error('Not a plain slice.');
			if (headers.length === 0) tracker.start(header);
			expect(header.firstMb).toBe(end);
			headers.push(header);
			lists.push(tracker.list(header));
			end = parseSliceData(rbsp, header, sps, pps, picture, headers.length - 1);
		}
		expect(end).toBe(picture.mbCount);
		const out = createPlanes(sps.mbWidth, sps.mbHeight);
		reconstructPicture(picture, headers, pps, lists, out);
		tracker.finish(headers[0], out);
		return out;
	});
}

const SEEDS = 20;

const kept = (packet: Uint8Array): SplicePicture => ({ packet, grayscale: false, patches: [] });

function splice(name: Fixture, edit: (packet: Uint8Array, index: number) => SplicePicture[]) {
	const { joiner, group } = load(name);
	const source = decode(
		joiner,
		new GopSplicer(joiner, 0).splice(group.map(kept), createJoinState())
	);
	const packets = new GopSplicer(joiner, 0).splice(group.flatMap(edit), createJoinState());
	return { source, output: decode(joiner, packets), packets };
}

/** A white square with a dark, half transparent border. It is 24 pixels wide. */
function square(x: number, y: number): PicturePatch {
	const pixels = new Uint8ClampedArray(24 * 24 * 4);
	for (let row = 0; row < 24; row++)
		for (let column = 0; column < 24; column++) {
			const inside = row > 3 && row < 20 && column > 3 && column < 20;
			pixels.set(inside ? [255, 255, 255, 255] : [0, 0, 0, 128], (row * 24 + column) * 4);
		}
	const patch = createPicturePatch(pixels, { x, y, width: 24, height: 24 });
	if (!patch) throw new Error('The square does not show.');
	return patch;
}

function psnr(a: Uint8Array, b: Uint8Array): number {
	const error = a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0) / a.length;
	return error === 0 ? Infinity : 10 * Math.log10((255 * 255) / error);
}

/** Luma of a rectangle. */
function crop({ y, width }: Planes, left: number, top: number, w: number, h: number): Uint8Array {
	const out = new Uint8Array(w * h);
	for (let row = 0; row < h; row++) {
		const at = (top + row) * width + left;
		out.set(y.subarray(at, at + w), row * w);
	}
	return out;
}

describe('changing coded pictures', () => {
	it.each(['reconstruct-main', 'reconstruct-high'] as const)(
		'draws a moving cover on the %s stream',
		(name) => {
			const place = (index: number) => ({ x: 34 + index * 2, y: 38 });
			const { source, output } = splice(name, (packet, index) => [
				{ packet, grayscale: false, patches: [square(place(index).x, place(index).y)] }
			]);
			expect(output).toHaveLength(source.length);
			for (const [index, picture] of output.entries()) {
				const { x, y } = place(index);
				const wanted = crop(source[index], x, y, 24, 24);
				for (let i = 0; i < wanted.length; i++) {
					const row = Math.floor(i / 24);
					const column = i % 24;
					const inside = row > 3 && row < 20 && column > 3 && column < 20;
					// Limited range: white is 235, and half of black (16) leaves half of the picture.
					wanted[i] = inside ? 235 : Math.round((wanted[i] * 127 + 16 * 128) / 255);
				}
				expect(psnr(crop(picture, x, y, 24, 24), wanted)).toBeGreaterThan(38);
				// Far from the cover nothing changes, next to it only what depends on it.
				expect(
					psnr(crop(picture, 0, 0, 128, 32), crop(source[index], 0, 0, 128, 32))
				).toBeGreaterThan(40);
			}
			expect(output[0].y.subarray(0, 128 * 16)).toEqual(source[0].y.subarray(0, 128 * 16));
		}
	);

	it.each(['reconstruct-main', 'reconstruct-high'] as const)(
		'predicts exactly what a decoder shows for the %s stream',
		(name) => {
			const { joiner, group } = load(name);
			const splicer = new GopSplicer(joiner, 0);
			const followed: Array<{ planes: Planes; unknown: Uint16Array | null }> = [];
			splicer.inspect = (index, output, unknown) => {
				const { width, height, y, u, v } = output;
				const planes = { width, height, y: y.slice(), u: u.slice(), v: v.slice() };
				followed[index] = { planes, unknown };
			};
			// The cover comes and goes, so that the area behind it has to recover.
			const packets = splicer.splice(
				group.map((packet, index) => ({
					packet,
					grayscale: false,
					patches: index % 5 < 2 ? [] : [square(60, 20 + index)]
				})),
				createJoinState()
			);
			let compared = 0;
			for (const [index, picture] of decode(joiner, packets).entries()) {
				const { planes, unknown } = followed[index];
				for (let at = 0; at < picture.y.length; at++) {
					const x = at % 128;
					const y = Math.floor(at / 128);
					const blocks = unknown?.[(y >> 4) * 8 + (x >> 4)] ?? 0;
					if (((blocks >> (((y >> 2) & 3) * 4 + ((x >> 2) & 3))) & 1) !== 0) continue;
					if (planes.y[at] !== picture.y[at])
						throw new Error(`Picture ${index} drifts at ${x}, ${y}`);
					compared++;
				}
			}
			expect(compared).toBeGreaterThan(group.length * 128 * 48);
		}
	);

	it.each(['reconstruct-main', 'reconstruct-high'] as const)(
		'removes the colour of the %s stream and nothing else',
		(name) => {
			const { source, output, packets } = splice(name, (packet) => [
				{ packet, grayscale: true, patches: [] }
			]);
			for (const [index, picture] of output.entries()) {
				expect(picture.y).toEqual(source[index].y);
				expect(picture.u.every((value) => value === 128)).toBe(true);
				expect(picture.v.every((value) => value === 128)).toBe(true);
			}
			const size = (list: readonly Uint8Array[]) =>
				list.reduce((sum, { length }) => sum + length, 0);
			expect(size(packets)).toBeLessThan(size(load(name).group));
		}
	);

	it('repeats pictures without disturbing the ones after them', () => {
		const { source, output, packets } = splice('reconstruct-main', (packet, index) =>
			index % 3 === 1 ? [kept(packet), repeat, repeat] : [kept(packet)]
		);
		const shown = source.flatMap((picture, index) =>
			index % 3 === 1 ? [picture, picture, picture] : [picture]
		);
		expect(output.map(({ y }) => y)).toEqual(shown.map(({ y }) => y));
		expect(packets[2].length).toBeLessThan(40);
	});

	it('repeats a picture of a stream with several references', () => {
		const { source, output } = splice('reconstruct-high', (packet, index) =>
			index === 4 ? [kept(packet), repeat] : [kept(packet)]
		);
		const shown = source.flatMap((picture, index) =>
			index === 4 ? [picture, picture] : [picture]
		);
		expect(output.map(({ y }) => y)).toEqual(shown.map(({ y }) => y));
	});

	it('draws a moving cover on repeated pictures', () => {
		const { source, output } = splice('reconstruct-main', (packet, index) => [
			{ packet, grayscale: false, patches: [square(20 + index, 40)] },
			{ packet: null, grayscale: false, patches: [square(80, 20 + index)] }
		]);
		for (const [index, picture] of source.entries()) {
			const repeated = output[index * 2 + 1];
			const white = crop(repeated, 86, 26 + index, 12, 12);
			expect(psnr(white, new Uint8Array(144).fill(235))).toBeGreaterThan(38);
			// The first cover is gone again.
			const behind = crop(picture, 20 + index, 40, 24, 24);
			expect(psnr(crop(repeated, 20 + index, 40, 24, 24), behind)).toBeGreaterThan(38);
		}
	});

	it('refuses what it cannot change and leaves the join as it was', () => {
		const cavlc = load('cavlc');
		const state = createJoinState();
		const gray = cavlc.group.map((packet) => ({ ...kept(packet), grayscale: true }));
		expect(() => new GopSplicer(cavlc.joiner, 0).splice(gray, state)).toThrow(StreamJoinError);
		expect(state).toEqual(createJoinState());

		const { joiner, group } = load('reconstruct-main');
		const splicer = new GopSplicer(joiner, 0);
		const start = [repeat, ...group.map(kept)];
		expect(() => splicer.splice(start, state)).toThrow(StreamJoinError);
		const damaged = group.map((packet, index) => ({
			...kept(index === 2 ? packet.subarray(0, packet.length >> 1) : packet),
			patches: [square(0, 0)]
		}));
		expect(() => splicer.splice(damaged, state)).toThrow(StreamJoinError);
		expect(state).toEqual(createJoinState());
		const cutShort = [kept(group[0]), kept(group[1].subarray(0, 10))];
		expect(() => splicer.splice(cutShort, state)).toThrow(StreamJoinError);
		expect(state).toEqual(createJoinState());
		// The same splicer still works afterwards.
		expect(splicer.splice(group.map(kept), state)).toHaveLength(group.length);
	});

	it('splices PPS weighted_pred_flag streams with identity slice weights and refuses active weights', () => {
		const url = new URL('../fixtures/avc-reconstruct-main.264', import.meta.url);
		const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
		const srcSps = parseSps(nals.find((nal) => nalType(nal) === 7)!);
		const srcPps = parsePps(nals.find((nal) => nalType(nal) === 8)!);
		const weightedPps = { ...srcPps, weightedPred: true };
		const weightedPpsNal = writePps(weightedPps);
		const spsNal = writeSps(srcSps);
		const avcC = buildAvcC(spsNal, [weightedPpsNal]);

		const rewriteGroup = (activeAt: number | null): Uint8Array[] => {
			const out: Uint8Array[] = [];
			let count = 0;
			for (const nal of nals) {
				const type = nalType(nal);
				if (type !== 1 && type !== 5) continue;
				if (type === 5 && count > 0) break;
				const raw = unescapeNal(nal);
				const header = parseSliceHeader(raw, srcSps, srcPps)!;
				const writer = new BitWriter(raw.length + 16);
				const activeLuma: [number, number] = [40, -2];
				const predWeightTable =
					header.type === 0
						? {
								lumaLog2WeightDenom: 5,
								chromaLog2WeightDenom: 0,
								l0: Array.from({ length: header.numRefIdx }, () =>
									activeAt === count ? { luma: activeLuma } : {}
								),
								l1: []
							}
						: undefined;
				writeSliceHeader(writer, { ...header, predWeightTable }, srcSps, weightedPps);
				writer.alignOne();
				writer.appendBits(raw, Math.ceil(header.dataBit / 8) * 8, raw.length * 8);
				out.push(joinNals([escapeNal(writer.bytes()).slice()]));
				count++;
			}
			return out;
		};

		const joiner = new StreamJoiner([avcC]);
		const identityPackets = rewriteGroup(null);
		const source = decode(
			joiner,
			new GopSplicer(joiner, 0).splice(identityPackets.map(kept), createJoinState())
		);
		const spliced = new GopSplicer(joiner, 0).splice(
			identityPackets.flatMap((packet, index) => [
				{ packet, grayscale: false, patches: [square(32 + index * 2, 36)] },
				...(index === 2 ? [{ packet: null, grayscale: false, patches: [square(64, 40)] }] : [])
			]),
			createJoinState()
		);
		const decoded = decode(joiner, spliced);
		expect(decoded).toHaveLength(identityPackets.length + 1);
		expect(psnr(crop(decoded[0]!, 38, 42, 12, 12), new Uint8Array(144).fill(235))).toBeGreaterThan(
			38
		);
		expect(psnr(crop(decoded[3]!, 70, 46, 12, 12), new Uint8Array(144).fill(235))).toBeGreaterThan(
			38
		);
		expect(decoded[0]!.y.subarray(0, 128 * 16)).toEqual(source[0]!.y.subarray(0, 128 * 16));

		// ToneTranscoder also accepts identity weights and refuses active weights.
		const toneOut = new ToneTranscoder(joiner, 0, INVERTED).splice(
			identityPackets.map((packet) => ({ packet, patches: [] })),
			createJoinState()
		);
		expect(decode(joiner, toneOut)).toHaveLength(identityPackets.length);

		const activePackets = rewriteGroup(2);
		const state = createJoinState();
		expect(() =>
			new GopSplicer(joiner, 0).splice(
				activePackets.map((packet) => ({ packet, grayscale: false, patches: [square(32, 36)] })),
				state
			)
		).toThrow('weighted prediction');
		expect(state).toEqual(createJoinState());
		expect(() =>
			new ToneTranscoder(joiner, 0, INVERTED).splice(
				activePackets.map((packet) => ({ packet, patches: [] })),
				state
			)
		).toThrow('weighted prediction');
		expect(state).toEqual(createJoinState());
	});

	it('gives its memory back', () => {
		const { joiner, group } = load('reconstruct-main');
		const pictures = group.map((packet) => ({ ...kept(packet), patches: [square(16, 16)] }));
		const run = () => {
			const splicer = new GopSplicer(joiner, 0);
			const packets = splicer.splice(pictures, createJoinState());
			splicer.release();
			return { packets, bytes: memory.buffer.byteLength };
		};
		const first = run();
		const next = [run(), run(), run()];
		expect(next).toEqual([first, first, first]);
	});
});

const repeat: SplicePicture = { packet: null, grayscale: false, patches: [] };

/** Numbers from 0 to `below`, always the same ones for a seed. */
function random(seed: number): (below: number) => number {
	let state = Math.imul(seed, 0x9e3779b1);
	return (below) => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
		return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
	};
}

/** A cover of any size, more often small, and of any place, colour and opacity. */
function anyCover(next: (below: number) => number, width: number, height: number): PicturePatch {
	const w = 2 + (next(1 + next(width - 2)) & ~1);
	const h = 2 + (next(1 + next(height - 2)) & ~1);
	const pixels = new Uint8ClampedArray(w * h * 4);
	const [red, green, blue, opacity] = [next(256), next(256), next(256), next(2) * 127 + 128];
	const noise = next(3) === 0 ? 256 : 1;
	for (let at = 0; at < pixels.length; at += 4)
		pixels.set([red + next(noise), green, blue - next(noise), opacity], at);
	const x = next(width - w + 1) & ~1;
	const y = next(height - h + 1) & ~1;
	const patch = createPicturePatch(pixels, { x, y, width: w, height: h });
	if (!patch) throw new Error('The cover does not show.');
	return patch;
}

const INVERTED = {
	cb: 51,
	cr: 98,
	luma: Uint8Array.from({ length: 256 }, (_, value) => Math.min(235, Math.max(16, 251 - value)))
};

interface Followed {
	planes: Planes;
	/** 4x4 blocks by macroblock that were left alone. */
	unknown: Uint16Array | null;
}

/** Several groups in a row through one splicer or transcoder, with edits that follow from `seed`. */
function editAtRandom(name: Fixture, seed: number) {
	const { joiner, groups } = load(name);
	const next = random(seed);
	const { mbWidth, mbHeight, crop: hidden } = joiner.sps;
	const width = mbWidth * 16 - hidden.right;
	const height = mbHeight * 16 - hidden.bottom;
	const tone = seed % 3 === 0;
	const editor = tone ? new ToneTranscoder(joiner, 0, INVERTED) : new GopSplicer(joiner, 0);
	const followed: Followed[] = [];
	const state = createJoinState();
	const packets: Uint8Array[] = [];
	const shown: Array<{ group: number; picture: number; grayscale: boolean }> = [];
	for (let round = 0; round < 4; round++) {
		const group = next(groups.length);
		const length = next(2) === 0 ? groups[group].length : 1 + next(groups[group].length);
		const grayscale = !tone && next(4) === 0;
		const still = Array.from({ length: next(3) }, () => anyCover(next, width, height));
		const pictures: SplicePicture[] = [];
		const base = packets.length;
		for (let picture = 0; picture < length; picture++) {
			const covers = () => {
				if (next(4) === 0) return [];
				return next(3) === 0 ? [...still, anyCover(next, width, height)] : still;
			};
			pictures.push({ packet: groups[group][picture], grayscale, patches: covers() });
			shown.push({ group, picture, grayscale });
			if (next(6) !== 0) continue;
			pictures.push({ packet: null, grayscale, patches: covers() });
			shown.push({ group, picture, grayscale });
		}
		editor.inspect = (index: number, output: Planes, unknown: Uint16Array | null = null) => {
			const planes = { ...output, y: output.y.slice(), u: output.u.slice(), v: output.v.slice() };
			followed[base + index] = { planes, unknown: unknown?.slice() ?? null };
		};
		packets.push(...editor.splice(pictures, state));
	}
	editor.release();
	return { joiner, groups, packets, shown, followed };
}

/** The first sample that is not what was followed, or not the source where nothing was followed. */
function firstDrift(output: Planes, source: Planes, follow?: Followed): string | null {
	for (const plane of ['y', 'u', 'v'] as const) {
		const stride = plane === 'y' ? output.width : output.width >> 1;
		const block = plane === 'y' ? 4 : 2;
		for (let at = 0; at < output[plane].length; at++) {
			const column = Math.floor((at % stride) / block);
			const row = Math.floor(at / stride / block);
			const blocks = follow?.unknown?.[(row >> 2) * (output.width >> 4) + (column >> 2)] ?? 0;
			const untouched = !follow || ((blocks >> ((row & 3) * 4 + (column & 3))) & 1) !== 0;
			const wanted = untouched ? source : follow.planes;
			if (output[plane][at] !== wanted[plane][at])
				return `${plane} at ${at % stride}, ${Math.floor(at / stride)}, ${untouched ? 'left alone' : 'followed'}`;
		}
	}
	return null;
}

describe('edits at random', () => {
	it.each([
		['reconstruct-main', SEEDS],
		['reconstruct-high', SEEDS],
		['dense', SEEDS],
		['wide', SEEDS / 5]
	] as const)('show what was followed and leave the rest of the %s stream alone', (name, seeds) => {
		const { joiner, groups } = load(name);
		const sources = groups.map((group) =>
			decode(joiner, new GopSplicer(joiner, 0).splice(group.map(kept), createJoinState()))
		);
		for (let seed = 1; seed <= seeds; seed++) {
			const { packets, shown, followed } = editAtRandom(name, seed);
			const output = decode(joiner, packets);
			expect(output).toHaveLength(shown.length);
			for (const [index, { group, picture, grayscale }] of shown.entries()) {
				const source = { ...sources[group][picture] };
				if (grayscale) source.u = source.v = new Uint8Array(source.u.length).fill(128);
				const drift = firstDrift(output[index], source, followed[index]);
				if (drift) throw new Error(`Seed ${seed}, picture ${index}: ${drift}`);
			}
		}
	});

	it('need no more memory the second time', () => {
		const run = () => {
			for (let seed = 1; seed <= SEEDS; seed++) editAtRandom('dense', seed);
			return memory.buffer.byteLength;
		};
		const first = run();
		expect(run()).toBe(first);
	});
});
