import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCurvesLut } from '#lib/editor-color-grade/curves.ts';
import {
	blendPicturePatch,
	createPicturePatch,
	type PicturePatch
} from '../../media/planar-picture';
import { annexBNals, escapeNal, joinNals, nalType, packetNals, unescapeNal } from './bits.ts';
import { memory } from './kernel/memory.ts';
import { buildAvcC } from './parameter-sets.ts';
import {
	createPlanes,
	I_4X4,
	P_16X16,
	PictureSyntax,
	releasePlanes,
	type Planes
} from './picture.ts';
import { reconstructPicture } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { parseSliceHeader, slicePpsId } from './slice-header.ts';
import { parseSliceData } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import { createJoinState, StreamJoiner, StreamJoinError } from './stream-joiner.ts';
import type { SliceHeader } from './stream-types.ts';
import {
	buildToneTables,
	mapToneLuma,
	TONE_CHROMA_SHIFT,
	toneMapOf,
	type ToneEffect,
	type ToneMap
} from './tone-map.ts';
import { ToneTranscoder, type TonePicture } from './tone-transcoder.ts';

type Fixture = 'reconstruct-main' | 'reconstruct-high' | 'cavlc';

const GRAYSCALE_LIFT = {
	masterShadowX: 0.2,
	masterShadowY: 0.29,
	masterHighlightX: 0.7,
	masterHighlightY: 0.86
};

const LIFT_EFFECTS: readonly ToneEffect[] = [
	{ enabled: true, effectId: 'gpu-grayscale', params: { amount: 1 } },
	{ enabled: true, effectId: 'gpu-curves', params: GRAYSCALE_LIFT }
];

function load(name: Fixture) {
	const url = new URL(`../fixtures/avc-${name}.264`, import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	const packets: Uint8Array[][] = [];
	for (const nal of nals) {
		if (nalType(nal) !== 1 && nalType(nal) !== 5) continue;
		if ((nal[1]! & 0x80) !== 0) packets.push([]);
		packets.at(-1)?.push(nal);
	}
	const description = buildAvcC(
		nals.filter((nal) => nalType(nal) === 7)[0]!,
		nals.filter((nal) => nalType(nal) === 8).slice(0, 1)
	);
	const joiner = new StreamJoiner([description]);
	const second = packets.findIndex((packet, index) => index > 0 && nalType(packet[0]!) === 5);
	const group = packets
		.slice(0, second < 0 ? packets.length : second)
		.map((nals) => joinNals(nals));
	return { joiner, group };
}

/** Decode packets of the joined output stream (or raw input 0 when `isSource` is true). */
function decode(joiner: StreamJoiner, packets: readonly Uint8Array[], isSource = false): Planes[] {
	const input0 = joiner.inputs[0]!;
	const sps = isSource ? input0.pps.values().next().value!.sourceSps : joiner.sps;
	const tracker = new ReferencePictures<Planes>(sps);
	const allocated: Planes[] = [];
	const copies: Planes[] = [];
	const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
	try {
		for (const packet of packets) {
			picture.reset();
			const headers: SliceHeader[] = [];
			const lists: Planes[][] = [];
			let pps = isSource ? input0.pps.values().next().value!.source : joiner.pps[0]!;
			let end = 0;
			for (const nal of packetNals(packet)) {
				const rbsp = unescapeNal(nal);
				const id = slicePpsId(rbsp);
				pps = isSource ? input0.pps.get(id)!.source : joiner.pps[id]!;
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
			allocated.push(out);
			reconstructPicture(picture, headers, pps, lists, out);
			tracker.finish(headers[0]!, out);
			copies.push({
				width: out.width,
				height: out.height,
				y: out.y.slice(),
				u: out.u.slice(),
				v: out.v.slice()
			});
		}
	} finally {
		picture.release();
		for (const planes of allocated) releasePlanes(planes);
	}
	return copies;
}

/** A coloured 24x24 square with a half-transparent dark border. */
function colourSquare(x: number, y: number, r: number, g: number, b: number): PicturePatch {
	const pixels = new Uint8ClampedArray(24 * 24 * 4);
	for (let row = 0; row < 24; row++) {
		for (let column = 0; column < 24; column++) {
			const inside = row > 3 && row < 20 && column > 3 && column < 20;
			pixels.set(inside ? [r, g, b, 255] : [0, 0, 0, 128], (row * 24 + column) * 4);
		}
	}
	const patch = createPicturePatch(pixels, { x, y, width: 24, height: 24 });
	if (!patch) throw new Error('The square does not show.');
	return patch;
}

function psnr(a: Uint8Array, b: Uint8Array): number {
	let sse = 0;
	for (let i = 0; i < a.length; i++) {
		const diff = a[i]! - b[i]!;
		sse += diff * diff;
	}
	return sse === 0 ? Infinity : 10 * Math.log10((255 * 255 * a.length) / sse);
}

function crop(
	plane: Uint8Array,
	stride: number,
	left: number,
	top: number,
	w: number,
	h: number
): Uint8Array {
	const out = new Uint8Array(w * h);
	for (let row = 0; row < h; row++) {
		const at = (top + row) * stride + left;
		out.set(plane.subarray(at, at + w), row * w);
	}
	return out;
}

function targetFor(source: Planes, tone: ToneMap, patches: readonly PicturePatch[]): Planes {
	const lumaBytes = source.width * source.height;
	const data = new Uint8Array((lumaBytes * 3) >> 1);
	mapToneLuma(
		source.y,
		source.u,
		source.v,
		source.width,
		source.height,
		data.subarray(0, lumaBytes),
		buildToneTables(tone)
	);
	data.fill(128, lumaBytes);
	const planar = { format: 'I420' as const, width: source.width, height: source.height, data };
	for (const patch of patches) blendPicturePatch(planar, patch);
	return {
		width: source.width,
		height: source.height,
		y: data.subarray(0, lumaBytes),
		u: data.subarray(lumaBytes, lumaBytes + (lumaBytes >> 2)),
		v: data.subarray(lumaBytes + (lumaBytes >> 2))
	};
}

describe('toneMapOf', () => {
	it('matches the real RGB grayscale and curves math within 2 levels across the RGB cube', () => {
		const plain = toneMapOf([{ effectId: 'gpu-grayscale', params: { amount: 1 } }]);
		const lifted = toneMapOf(LIFT_EFFECTS);
		expect(plain).not.toBeNull();
		expect(lifted).not.toBeNull();

		const curveLut = buildCurvesLut(GRAYSCALE_LIFT);
		const half = 1 << (TONE_CHROMA_SHIFT - 1);
		let maxErrPlain = 0;
		let maxErrLifted = 0;

		for (let r = 0; r <= 255; r += 15) {
			for (let g = 0; g <= 255; g += 15) {
				for (let b = 0; b <= 255; b += 15) {
					const rf = r / 255;
					const gf = g / 255;
					const bf = b / 255;

					// Limited-range BT.709 YUV from RGB.
					const y709 = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf;
					const cb709 = (bf - y709) / 1.8556;
					const cr709 = (rf - y709) / 1.5748;
					const y = Math.round(16 + 219 * y709);
					const cb = Math.round(128 + 224 * cb709);
					const cr = Math.round(128 + 224 * cr709);

					// Ground-truth gpu-grayscale (Rec. 601) + gpu-curves (master LUT) -> limited-range Y.
					const grayF = 0.299 * rf + 0.587 * gf + 0.114 * bf;
					const expectedPlain = Math.round(16 + 219 * grayF);
					const lutIdx = Math.min(255, Math.max(0, Math.round(grayF * 255)));
					const expectedLifted = Math.round(16 + (219 * curveLut[lutIdx * 4]!) / 255);

					// Fast YUV tone map formula.
					const gPlain = Math.min(
						255,
						Math.max(
							0,
							y + ((plain!.cb * (cb - 128) + plain!.cr * (cr - 128) + half) >> TONE_CHROMA_SHIFT)
						)
					);
					const gLifted = Math.min(
						255,
						Math.max(
							0,
							y + ((lifted!.cb * (cb - 128) + lifted!.cr * (cr - 128) + half) >> TONE_CHROMA_SHIFT)
						)
					);
					maxErrPlain = Math.max(maxErrPlain, Math.abs(plain!.luma[gPlain]! - expectedPlain));
					maxErrLifted = Math.max(maxErrLifted, Math.abs(lifted!.luma[gLifted]! - expectedLifted));
				}
			}
		}

		expect(maxErrPlain).toBeLessThanOrEqual(1);
		expect(maxErrLifted).toBeLessThanOrEqual(2);
	});

	it('accepts disabled effects and rejects anything outside grayscale 100% plus optional master curve', () => {
		expect(toneMapOf(undefined)).toBeNull();
		expect(toneMapOf([])).toBeNull();
		expect(
			toneMapOf([{ enabled: false, effectId: 'gpu-grayscale', params: { amount: 1 } }])
		).toBeNull();
		expect(toneMapOf([{ effectId: 'gpu-grayscale', params: { amount: 0.5 } }])).toBeNull();
		expect(toneMapOf([{ effectId: 'gpu-curves', params: GRAYSCALE_LIFT }])).toBeNull();
		expect(
			toneMapOf([
				{ effectId: 'gpu-curves', params: GRAYSCALE_LIFT },
				{ effectId: 'gpu-grayscale', params: { amount: 1 } }
			])
		).toBeNull();
		expect(
			toneMapOf([
				{ effectId: 'gpu-grayscale', params: { amount: 1 } },
				{ effectId: 'gpu-curves', params: { ...GRAYSCALE_LIFT, redShadowY: 0.35 } }
			])
		).toBeNull();
		expect(
			toneMapOf([...LIFT_EFFECTS, { effectId: 'gpu-brightness', params: { brightness: 0.1 } }])
		).toBeNull();
		// Disabled unrelated effects are ignored.
		expect(
			toneMapOf([
				{ enabled: false, effectId: 'gpu-brightness', params: { brightness: 0.5 } },
				{ effectId: 'gpu-grayscale', params: {} },
				{ enabled: true, effectId: 'gpu-curves', params: GRAYSCALE_LIFT }
			])
		).not.toBeNull();
	});
});

describe('ToneTranscoder', () => {
	const tone = toneMapOf(LIFT_EFFECTS)!;

	it.each(['reconstruct-main', 'reconstruct-high'] as const)(
		'transcodes %s bit-identically to its internal loop with constant 128 chroma',
		(name) => {
			const { joiner, group } = load(name);
			const source = decode(joiner, group, true);
			const transcoder = new ToneTranscoder(joiner, 0, tone);
			const inspected: Planes[] = [];
			transcoder.inspect = (index, out) => {
				inspected[index] = {
					width: out.width,
					height: out.height,
					y: out.y.slice(),
					u: out.u.slice(),
					v: out.v.slice()
				};
			};
			const packets = transcoder.splice(
				group.map((packet) => ({ packet, patches: [] })),
				createJoinState()
			);
			transcoder.release();

			const decoded = decode(joiner, packets);
			expect(decoded).toHaveLength(source.length);
			let sumPsnr = 0;
			for (let i = 0; i < decoded.length; i++) {
				const out = decoded[i]!;
				expect(out.y).toEqual(inspected[i]!.y);
				expect(out.u).toEqual(inspected[i]!.u);
				expect(out.v).toEqual(inspected[i]!.v);
				expect(out.u.every((v) => v === 128)).toBe(true);
				expect(out.v.every((v) => v === 128)).toBe(true);

				const target = targetFor(source[i]!, tone, []);
				const framePsnr = psnr(out.y, target.y);
				expect(framePsnr).toBeGreaterThan(37);
				sumPsnr += framePsnr;
			}
			expect(sumPsnr / decoded.length).toBeGreaterThan(39);
		}
	);

	it.each(['reconstruct-main', 'reconstruct-high'] as const)(
		'blends moving coloured patches onto %s and restores chroma outside them',
		(name) => {
			const { joiner, group } = load(name);
			const source = decode(joiner, group, true);
			const transcoder = new ToneTranscoder(joiner, 0, tone);
			const inspected: Planes[] = [];
			transcoder.inspect = (index, out) => {
				inspected[index] = {
					width: out.width,
					height: out.height,
					y: out.y.slice(),
					u: out.u.slice(),
					v: out.v.slice()
				};
			};
			const entries: TonePicture[] = group.map((packet, index) => ({
				packet,
				patches: index < 4 ? [colourSquare(16 + index * 4, 16, 230, 50, 70)] : []
			}));
			const packets = transcoder.splice(entries, createJoinState());
			transcoder.release();

			const decoded = decode(joiner, packets);
			for (let i = 0; i < decoded.length; i++) {
				const out = decoded[i]!;
				expect(out.y).toEqual(inspected[i]!.y);
				expect(out.u).toEqual(inspected[i]!.u);
				expect(out.v).toEqual(inspected[i]!.v);

				const target = targetFor(source[i]!, tone, entries[i]!.patches);
				expect(psnr(out.y, target.y)).toBeGreaterThan(37);
				if (entries[i]!.patches.length > 0) {
					const patch = entries[i]!.patches[0]!;
					expect(
						psnr(
							crop(
								out.u,
								out.width >> 1,
								patch.x >> 1,
								patch.y >> 1,
								patch.width >> 1,
								patch.height >> 1
							),
							crop(
								target.u,
								target.width >> 1,
								patch.x >> 1,
								patch.y >> 1,
								patch.width >> 1,
								patch.height >> 1
							)
						)
					).toBeGreaterThan(36);
					// Far bottom-right corner stays strictly neutral 128.
					const farU = crop(out.u, out.width >> 1, 48, 32, 16, 16);
					const farV = crop(out.v, out.width >> 1, 48, 32, 16, 16);
					expect(farU.every((v) => v === 128)).toBe(true);
					expect(farV.every((v) => v === 128)).toBe(true);
				}
			}
		}
	);

	it('repeats pictures with and without changing patches', () => {
		const { joiner, group } = load('reconstruct-main');
		const source = decode(joiner, group, true);
		const blue = colourSquare(16, 16, 30, 100, 240);
		const white = colourSquare(64, 32, 250, 250, 250);
		const entries: TonePicture[] = [
			{ packet: group[0]!, patches: [] },
			{ packet: null, patches: [] },
			{ packet: null, patches: [blue] },
			{ packet: null, patches: [] },
			{ packet: group[1]!, patches: [white] },
			{ packet: null, patches: [] },
			{ packet: group[2]!, patches: [] }
		];
		const transcoder = new ToneTranscoder(joiner, 0, tone);
		const packets = transcoder.splice(entries, createJoinState());
		transcoder.release();

		// Unpatched repeat emits a tiny all-skip slice.
		expect(packets[1]!.length).toBeLessThan(40);
		const decoded = decode(joiner, packets);
		expect(decoded[1]!.y).toEqual(decoded[0]!.y);
		expect(decoded[1]!.u.every((v) => v === 128)).toBe(true);

		const tBlue = targetFor(source[0]!, tone, [blue]);
		expect(psnr(decoded[2]!.y, tBlue.y)).toBeGreaterThan(40);
		// Disappearing colour patch restores clean background.
		const tClean0 = targetFor(source[0]!, tone, []);
		expect(psnr(decoded[3]!.y, tClean0.y)).toBeGreaterThan(40);
		// Disappearing pure-white patch (chroma == 128) also restores clean background.
		const tClean1 = targetFor(source[1]!, tone, []);
		expect(psnr(decoded[5]!.y, tClean1.y)).toBeGreaterThan(40);
	});

	it('refuses invalid streams and groups without mutating JoinState', () => {
		const cavlc = load('cavlc');
		const state = createJoinState();
		expect(() =>
			new ToneTranscoder(cavlc.joiner, 0, tone).splice(
				cavlc.group.map((packet) => ({ packet, patches: [] })),
				state
			)
		).toThrow(StreamJoinError);
		expect(state).toEqual(createJoinState());

		const { joiner, group } = load('reconstruct-main');
		const transcoder = new ToneTranscoder(joiner, 0, tone);
		expect(() => transcoder.splice([], state)).toThrow(StreamJoinError);
		expect(() =>
			transcoder.splice(
				[
					{ packet: null, patches: [] },
					{ packet: group[0]!, patches: [] }
				],
				state
			)
		).toThrow(StreamJoinError);
		expect(() => transcoder.splice([{ packet: group[1]!, patches: [] }], state)).toThrow(
			StreamJoinError
		);
		expect(state).toEqual(createJoinState());
		// Still usable after errors.
		expect(
			transcoder.splice(
				group.map((packet) => ({ packet, patches: [] })),
				state
			)
		).toHaveLength(group.length);
		transcoder.release();
	});

	it('tracks coloured edge patches when motion vectors point completely outside the picture', () => {
		const { joiner, group } = load('reconstruct-main');
		const input0 = joiner.inputs[0]!;
		const { source: pps, sourceSps: sps } = input0.pps.values().next().value!;
		const { mbWidth, mbHeight } = sps;
		const width = mbWidth * 16;
		const height = mbHeight * 16;

		// Rewrite frame 1 so corner MBs point completely off each edge and adjacent MBs use Intra4x4.
		const nal1 = [...packetNals(group[1]!)][0]!;
		const rbsp1 = unescapeNal(nal1);
		const header1 = parseSliceHeader(rbsp1, sps, pps)!;
		const pic = new PictureSyntax(mbWidth, mbHeight);
		let rewrittenPacket: Uint8Array;
		try {
			parseSliceData(rbsp1, header1, sps, pps, pic, 0);
			const setOutOfBounds = (mb: number, mvx: number, mvy: number) => {
				pic.kind[mb] = P_16X16;
				pic.ref.fill(0, mb * 4, mb * 4 + 4);
				pic.cbp[mb] = 0;
				pic.transform8x8[mb] = 0;
				pic.nonZero.fill(0, mb * 27, mb * 27 + 27);
				pic.coefStart[mb] = -1;
				for (let b = 0; b < 16; b++) {
					pic.mv[mb * 32 + b * 2] = mvx;
					pic.mv[mb * 32 + b * 2 + 1] = mvy;
				}
			};
			const setIntraDc = (mb: number) => {
				pic.kind[mb] = I_4X4;
				pic.ref.fill(-1, mb * 4, mb * 4 + 4);
				pic.mv.fill(0, mb * 32, mb * 32 + 32);
				pic.cbp[mb] = 0;
				pic.transform8x8[mb] = 0;
				pic.intraChromaMode[mb] = 0;
				pic.intraMode.fill(2, mb * 16, mb * 16 + 16);
				pic.nonZero.fill(0, mb * 27, mb * 27 + 27);
				pic.coefStart[mb] = -1;
			};
			// Top-left, top-right, bottom-left, bottom-right pointing well outside the picture.
			const tl = 0;
			const tr = mbWidth - 1;
			const bl = (mbHeight - 1) * mbWidth;
			const br = mbHeight * mbWidth - 1;
			setOutOfBounds(tl, -200, -200);
			setOutOfBounds(tr, 200, -200);
			setOutOfBounds(bl, -200, 200);
			setOutOfBounds(br, 200, 200);
			// Adjacent intra MBs depend on the edge-clamped chroma of tl and bl.
			setIntraDc(tl + 1);
			setIntraDc(bl + 1);
			const prevQp = header1.qp;
			for (let mb = 0; mb < pic.mbCount; mb++) {
				if (pic.cbp[mb] === 0 && pic.kind[mb] !== 6)
					pic.qp[mb] = mb === 0 ? prevQp : pic.qp[mb - 1]!;
			}
			const data = writeSliceData(pic, header1, sps, pps, 0, 0, pic.mbCount);
			const headerBytes = (header1.dataBit + 7) >> 3;
			const outRbsp = new Uint8Array(headerBytes + data.length);
			outRbsp.set(rbsp1.subarray(0, headerBytes), 0);
			outRbsp.set(data, headerBytes);
			rewrittenPacket = joinNals([escapeNal(outRbsp)]);
		} finally {
			pic.release();
		}

		// Frame 0 places vivid coloured patches on all four edges; frame 1 has no patches.
		const edgePatches = [
			colourSquare(0, 0, 240, 30, 40),
			colourSquare(width - 24, 0, 30, 230, 50),
			colourSquare(0, height - 24, 40, 60, 240),
			colourSquare(width - 24, height - 24, 240, 220, 20)
		];
		const transcoder = new ToneTranscoder(joiner, 0, tone);
		const inspected: Planes[] = [];
		transcoder.inspect = (index, out) => {
			inspected[index] = {
				width: out.width,
				height: out.height,
				y: out.y.slice(),
				u: out.u.slice(),
				v: out.v.slice()
			};
		};
		const packets = transcoder.splice(
			[
				{ packet: group[0]!, patches: edgePatches },
				{ packet: rewrittenPacket, patches: [] }
			],
			createJoinState()
		);
		transcoder.release();

		const decoded = decode(joiner, packets);
		for (let i = 0; i < decoded.length; i++) {
			expect(decoded[i]!.y).toEqual(inspected[i]!.y);
			expect(decoded[i]!.u).toEqual(inspected[i]!.u);
			expect(decoded[i]!.v).toEqual(inspected[i]!.v);
		}
		// Frame 1's corner MBs and their intra neighbours must be coded back close to neutral 128.
		const neutral = new Uint8Array(decoded[1]!.u.length).fill(128);
		expect(psnr(decoded[1]!.u, neutral)).toBeGreaterThan(38);
		expect(psnr(decoded[1]!.v, neutral)).toBeGreaterThan(38);
	});

	it('releases WebAssembly kernel memory and can be reused cleanly', () => {
		const { joiner, group } = load('reconstruct-main');
		const entries: TonePicture[] = group.map((packet) => ({
			packet,
			patches: [colourSquare(16, 16, 220, 40, 60)]
		}));
		const run = () => {
			const transcoder = new ToneTranscoder(joiner, 0, tone);
			const packets = transcoder.splice(entries, createJoinState());
			transcoder.release();
			return { packets, bytes: memory.buffer.byteLength };
		};
		const first = run();
		const next = [run(), run(), run()];
		expect(next).toEqual([first, first, first]);
	});
});
