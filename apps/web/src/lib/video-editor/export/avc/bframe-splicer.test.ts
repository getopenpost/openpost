import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createPicturePatch, type PicturePatch } from '../../media/planar-picture.ts';
import { annexBNals, joinNals, nalType, packetNals, unescapeNal } from './bits.ts';
import { GopSplicer, type SplicePicture } from './gop-splicer.ts';
import { buildAvcC, parseAvcC } from './parameter-sets.ts';
import { createPlanes, PictureSyntax, type Planes } from './picture.ts';
import { reconstructPicture, setSliceBipredContext } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { parseSliceHeader, slicePpsId } from './slice-header.ts';
import { computeColZero, parseSliceData } from './slice-parser.ts';
import {
	encodeSmartBoundaryFrames,
	rewriteSmartHeadGroup,
	type CodedPacket
} from './smart-head.ts';
import { createJoinState, StreamJoiner } from './stream-joiner.ts';
import type { SliceHeader } from './stream-types.ts';

interface EncodedFixture {
	description: Uint8Array;
	packets: CodedPacket[];
}

/** Encode a small moving H.264 stream with controlled B-frames, weighted bipred, and slice count. */
function encodeStream({
	bframes = 2,
	refs = 2,
	frames = 24,
	weightb = true,
	slices = 1,
	pyramid = 'none'
}: {
	bframes?: number;
	refs?: number;
	frames?: number;
	weightb?: boolean;
	slices?: number;
	pyramid?: 'none' | 'normal';
} = {}): EncodedFixture {
	const duration = (frames / 30).toFixed(4);
	const x264Params = [
		'b-adapt=0',
		`b-pyramid=${pyramid}`,
		`ref=${refs}`,
		`keyint=${frames * 2}`,
		`min-keyint=${frames * 2}`,
		'scenecut=0',
		`weightb=${weightb ? 1 : 0}`,
		'weightp=0',
		`slices=${slices}`
	].join(':');
	const res = spawnSync(
		'ffmpeg',
		[
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'testsrc2=size=160x128:rate=30',
			'-frames:v',
			String(frames),
			'-pix_fmt',
			'yuv420p',
			'-color_range',
			'tv',
			'-colorspace',
			'bt709',
			'-c:v',
			'libx264',
			'-preset',
			'fast',
			'-crf',
			'22',
			'-bf',
			String(bframes),
			'-x264-params',
			x264Params,
			'-f',
			'h264',
			'pipe:1'
		],
		{ maxBuffer: 8 * 1024 * 1024 }
	);
	if (res.error || res.status !== 0) {
		throw new Error(`ffmpeg encode failed: ${res.stderr?.toString('utf8') ?? res.error}`);
	}
	const nals = [...annexBNals(new Uint8Array(res.stdout))];
	const spsNal = nals.find((nal) => nalType(nal) === 7)!;
	const ppsNal = nals.find((nal) => nalType(nal) === 8)!;
	const description = buildAvcC(spsNal, [ppsNal]);
	const parsed = parseAvcC(description);
	const sps = parsed.sps[0]!;
	const pps = parsed.pps[0]!;
	const accessUnits: Uint8Array[][] = [];
	for (const nal of nals) {
		const type = nalType(nal);
		if (type !== 1 && type !== 5) continue;
		// first_mb_in_slice == 0 starts with a leading 1 bit in ue(v).
		if ((nal[1]! & 0x80) !== 0) accessUnits.push([]);
		accessUnits.at(-1)!.push(nal);
	}
	let prevPocMsb = 0;
	let prevPocLsb = 0;
	const maxPoc = 1 << sps.log2MaxPocLsb;
	const packets: CodedPacket[] = accessUnits.map((unit, idx) => {
		const rbsp = unescapeNal(unit[0]!);
		const header = parseSliceHeader(rbsp, sps, pps);
		let disp = idx;
		if (header && sps.pocType === 0) {
			if (header.nalType === 5) {
				prevPocMsb = 0;
				prevPocLsb = header.pocLsb;
				disp = Math.round(header.pocLsb / 2);
			} else {
				const diff = header.pocLsb - prevPocLsb;
				let curPocMsb = prevPocMsb;
				if (diff <= -maxPoc / 2) curPocMsb = prevPocMsb + maxPoc;
				else if (diff > maxPoc / 2) curPocMsb = prevPocMsb - maxPoc;
				disp = Math.round((curPocMsb + header.pocLsb) / 2);
				if (header.nalRefIdc !== 0) {
					prevPocMsb = curPocMsb;
					prevPocLsb = header.pocLsb;
				}
			}
		}
		return { data: joinNals(unit), timestamp: disp / 30 };
	});
	return { description, packets };
}

function toAnnexB(description: Uint8Array, packets: readonly Uint8Array[]): Uint8Array {
	const cfg = parseAvcC(description);
	const chunks: Uint8Array[] = [];
	const startCode = new Uint8Array([0, 0, 0, 1]);
	let at = 5;
	const numSps = description[at++]! & 31;
	for (let i = 0; i < numSps; i++) {
		const len = (description[at]! << 8) | description[at + 1]!;
		at += 2;
		chunks.push(startCode, description.subarray(at, at + len));
		at += len;
	}
	const numPps = description[at++]!;
	for (let i = 0; i < numPps; i++) {
		const len = (description[at]! << 8) | description[at + 1]!;
		at += 2;
		chunks.push(startCode, description.subarray(at, at + len));
		at += len;
	}
	for (const packet of packets) {
		for (const nal of packetNals(packet, cfg.lengthSize)) {
			chunks.push(startCode, nal);
		}
	}
	const total = chunks.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of chunks) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

interface DecodedYuv {
	frames: Planes[];
	warnings: string;
}

/** Decode an H.264 Annex-B stream through ffmpeg at -v warning and return frames + warnings. */
function decodeWithFfmpeg(
	description: Uint8Array,
	packets: readonly Uint8Array[],
	width: number,
	height: number
): DecodedYuv {
	const annexB = toAnnexB(description, packets);
	const res = spawnSync(
		'ffmpeg',
		[
			'-v',
			'warning',
			'-f',
			'h264',
			'-i',
			'pipe:0',
			'-f',
			'rawvideo',
			'-pix_fmt',
			'yuv420p',
			'pipe:1'
		],
		{ input: annexB, maxBuffer: 32 * 1024 * 1024 }
	);
	if (res.error || res.status !== 0) {
		throw new Error(`ffmpeg decode failed: ${res.stderr?.toString('utf8') ?? res.error}`);
	}
	const raw = new Uint8Array(res.stdout);
	const ySize = width * height;
	const cSize = (width >> 1) * (height >> 1);
	const frameBytes = ySize + cSize * 2;
	const count = Math.floor(raw.length / frameBytes);
	const frames: Planes[] = [];
	for (let i = 0; i < count; i++) {
		const base = i * frameBytes;
		frames.push({
			width,
			height,
			y: raw.slice(base, base + ySize),
			u: raw.slice(base + ySize, base + ySize + cSize),
			v: raw.slice(base + ySize + cSize, base + frameBytes)
		});
	}
	return { frames, warnings: res.stderr.toString('utf8').trim() };
}

/** Decode through our in-house WASM parser + reconstructor in display (POC) order. */
function decodeWithWasm(description: Uint8Array, packets: readonly Uint8Array[]): Planes[] {
	const parsed = parseAvcC(description);
	const sps = parsed.sps[0]!;
	const ppsById = new Map(parsed.pps.map((p) => [p.id, p]));
	const tracker = new ReferencePictures<{ planes: Planes; colZero: Uint8Array }>(sps);
	const byPoc: Array<{ poc: number; planes: Planes }> = [];
	let prevPocMsb = 0;
	let prevPocLsb = 0;
	const maxPoc = 1 << sps.log2MaxPocLsb;
	for (const packet of packets) {
		const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
		const headers: SliceHeader[] = [];
		const listsL0: Planes[][] = [];
		const listsL1: Planes[][] = [];
		const pocsL0: number[][] = [];
		const pocsL1: number[][] = [];
		let pps = parsed.pps[0]!;
		let end = 0;
		let poc = 0;
		let curPocMsb = prevPocMsb;
		for (const nal of packetNals(packet, parsed.lengthSize)) {
			const rbsp = unescapeNal(nal);
			pps = ppsById.get(slicePpsId(rbsp))!;
			const header = parseSliceHeader(rbsp, sps, pps);
			if (!header) throw new Error('Not a plain slice.');
			if (headers.length === 0) {
				tracker.start(header);
				if (header.nalType === 5) {
					curPocMsb = 0;
					prevPocMsb = 0;
					prevPocLsb = header.pocLsb;
					poc = header.pocLsb;
				} else {
					const diff = header.pocLsb - prevPocLsb;
					if (diff <= -maxPoc / 2) curPocMsb = prevPocMsb + maxPoc;
					else if (diff > maxPoc / 2) curPocMsb = prevPocMsb - maxPoc;
					else curPocMsb = prevPocMsb;
					poc = curPocMsb + header.pocLsb;
				}
			}
			expect(header.firstMb).toBe(end);
			headers.push(header);
			const [l0Entries, l1Entries] = tracker.lists(header, poc);
			listsL0.push(l0Entries.map((entry) => entry.planes));
			listsL1.push(l1Entries.map((entry) => entry.planes));
			pocsL0.push(l0Entries.map((entry) => tracker.find(entry)?.poc ?? 0));
			pocsL1.push(l1Entries.map((entry) => tracker.find(entry)?.poc ?? 0));
			const colZero = header.type === 1 ? l1Entries[0]?.colZero : undefined;
			end = parseSliceData(
				rbsp,
				header,
				sps,
				pps,
				picture,
				headers.length - 1,
				undefined,
				undefined,
				undefined,
				colZero
			);
		}
		expect(end).toBe(picture.mbCount);
		const out = createPlanes(sps.mbWidth, sps.mbHeight);
		setSliceBipredContext(headers, pps, poc, pocsL0, pocsL1);
		reconstructPicture(picture, headers, pps, listsL0, out, undefined, listsL1);
		const colZero = computeColZero(picture);
		if (headers[0]!.nalRefIdc !== 0) {
			prevPocMsb = curPocMsb;
			prevPocLsb = headers[0]!.pocLsb;
		}
		tracker.finish(headers[0]!, { planes: out, colZero }, poc);
		byPoc.push({ poc, planes: out });
	}
	byPoc.sort((a, b) => a.poc - b.poc);
	return byPoc.map((entry) => entry.planes);
}

/** A bright white badge with a semi-transparent dark border, 24x24 pixels. */
function squarePatch(x: number, y: number): PicturePatch {
	const pixels = new Uint8ClampedArray(24 * 24 * 4);
	for (let row = 0; row < 24; row++) {
		for (let col = 0; col < 24; col++) {
			const inside = row > 3 && row < 20 && col > 3 && col < 20;
			pixels.set(inside ? [255, 255, 255, 255] : [0, 0, 0, 128], (row * 24 + col) * 4);
		}
	}
	const patch = createPicturePatch(pixels, { x, y, width: 24, height: 24 });
	if (!patch) throw new Error('Failed to create test patch.');
	return patch;
}

function psnr(a: Uint8Array, b: Uint8Array): number {
	let mse = 0;
	for (let i = 0; i < a.length; i++) {
		const diff = a[i]! - b[i]!;
		mse += diff * diff;
	}
	mse /= a.length;
	return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}

function crop({ y, width }: Planes, left: number, top: number, w: number, h: number): Uint8Array {
	const out = new Uint8Array(w * h);
	for (let row = 0; row < h; row++) {
		const at = (top + row) * width + left;
		out.set(y.subarray(at, at + w), row * w);
	}
	return out;
}

describe('B-frame and multi-slice H.264 splicing', () => {
	it.each([
		{ label: 'default bipred (weightb=0)', weightb: false, slices: 1 },
		{ label: 'implicit weighted bipred (weightb=1)', weightb: true, slices: 1 },
		{ label: 'multi-slice B-frames (slices=4, weightb=1)', weightb: true, slices: 4 }
	])(
		'reconstructs $label bit-exactly against ffmpeg',
		({ weightb, slices }) => {
			const fixture = encodeStream({ bframes: 2, refs: 2, frames: 18, weightb, slices });
			const rawPackets = fixture.packets.map((p) => p.data);
			const wasmFrames = decodeWithWasm(fixture.description, rawPackets);
			const ref = decodeWithFfmpeg(fixture.description, rawPackets, 160, 128);
			expect(ref.warnings).toBe('');
			expect(wasmFrames).toHaveLength(ref.frames.length);
			for (let i = 0; i < ref.frames.length; i++) {
				expect(wasmFrames[i]!.y).toEqual(ref.frames[i]!.y);
				expect(wasmFrames[i]!.u).toEqual(ref.frames[i]!.u);
				expect(wasmFrames[i]!.v).toEqual(ref.frames[i]!.v);
			}
		},
		30_000
	);

	it.each([
		{ label: 'weightb=0', weightb: false, slices: 1 },
		{ label: 'weightb=1', weightb: true, slices: 1 },
		{ label: 'weightb=1 slices=4', weightb: true, slices: 4 }
	])(
		'splices moving and disappearing covers onto B-frames ($label) with zero ffmpeg warnings',
		({ weightb, slices }) => {
			const fixture = encodeStream({ bframes: 2, refs: 2, frames: 19, weightb, slices });
			const joiner = new StreamJoiner([fixture.description]);
			const ref = decodeWithFfmpeg(
				fixture.description,
				fixture.packets.map((p) => p.data),
				160,
				128
			);
			expect(ref.warnings).toBe('');

			// Cover appears for display frames 0..10 (ending between a P-anchor and its B-frames so
			// colZeroFlag / direct-mode de-directing is exercised), moving horizontally every frame.
			const splicePictures: SplicePicture[] = fixture.packets.map((pkt) => {
				const disp = Math.round(pkt.timestamp * 30);
				const patches = disp <= 10 ? [squarePatch(36 + disp * 2, 84)] : [];
				return { packet: pkt.data, grayscale: false, patches };
			});
			const splicer = new GopSplicer(joiner, 0);
			const splicedPackets = splicer.splice(splicePictures, createJoinState());
			splicer.release();

			const out = decodeWithFfmpeg(joiner.description, splicedPackets, 160, 128);
			expect(out.warnings).toBe('');
			expect(out.frames).toHaveLength(ref.frames.length);

			for (let disp = 0; disp < out.frames.length; disp++) {
				// Top strip far from the cover stays untouched.
				expect(crop(out.frames[disp]!, 0, 0, 160, 16)).toEqual(
					crop(ref.frames[disp]!, 0, 0, 160, 16)
				);
				if (disp <= 10) {
					const x = 36 + disp * 2;
					const y = 84;
					const inner = crop(out.frames[disp]!, x + 4, y + 4, 16, 16);
					const white = new Uint8Array(16 * 16).fill(235);
					expect(psnr(inner, white)).toBeGreaterThan(38);
				} else {
					// After the cover disappears, the whole frame recovers cleanly.
					expect(psnr(out.frames[disp]!.y, ref.frames[disp]!.y)).toBeGreaterThan(42);
				}
			}
		},
		30_000
	);

	it('encodes leading and trailing B-frame boundaries cleanly with covers and zero warnings', () => {
		const fixture = encodeStream({ bframes: 2, refs: 2, frames: 19, weightb: true });
		const joiner = new StreamJoiner([fixture.description]);
		const ref = decodeWithFfmpeg(
			fixture.description,
			fixture.packets.map((p) => p.data),
			160,
			128
		);
		expect(ref.warnings).toBe('');

		// Display frames 1 and 2 are leading B-frames before P-anchor at display frame 3.
		const targetTimes = [1 / 30, 2 / 30];
		const state = createJoinState();
		const boundaryPackets = encodeSmartBoundaryFrames(
			joiner,
			0,
			fixture.packets,
			targetTimes,
			[[squarePatch(40, 40)], []],
			state
		);
		expect(boundaryPackets).toHaveLength(2);

		const decoded = decodeWithFfmpeg(joiner.description, boundaryPackets, 160, 128);
		expect(decoded.warnings).toBe('');
		expect(decoded.frames).toHaveLength(2);
		// Frame 0 has the white square at (40, 40); frame 1 has no cover and matches ref[2] closely.
		expect(
			psnr(crop(decoded.frames[0]!, 44, 44, 16, 16), new Uint8Array(256).fill(235))
		).toBeGreaterThan(38);
		expect(psnr(decoded.frames[1]!.y, ref.frames[2]!.y)).toBeGreaterThan(45);
		expect(psnr(decoded.frames[1]!.u, ref.frames[2]!.u)).toBeGreaterThan(45);
		expect(psnr(decoded.frames[1]!.v, ref.frames[2]!.v)).toBeGreaterThan(45);
	}, 30_000);

	it('runs Smart Head cleanly on multi-slice IPPP streams with zero ffmpeg warnings', () => {
		const fixture = encodeStream({ bframes: 0, refs: 1, frames: 20, slices: 4 });
		const joiner = new StreamJoiner([fixture.description]);
		const ref = decodeWithFfmpeg(
			fixture.description,
			fixture.packets.map((p) => p.data),
			160,
			128
		);
		expect(ref.warnings).toBe('');

		const cutTime = 8 / 30;
		const synthetic = rewriteSmartHeadGroup(joiner, 0, fixture.packets, cutTime);
		expect(synthetic).toHaveLength(12);
		const splicer = new GopSplicer(joiner, 0);
		let spliced: Uint8Array[];
		try {
			spliced = splicer.splice(
				synthetic.map((p) => ({ packet: p.data, grayscale: false, patches: [] })),
				createJoinState()
			);
		} finally {
			splicer.release();
		}
		const out = decodeWithFfmpeg(joiner.description, spliced, 160, 128);
		expect(out.warnings).toBe('');
		expect(out.frames).toHaveLength(12);
		for (let i = 0; i < out.frames.length; i++) {
			expect(psnr(out.frames[i]!.y, ref.frames[8 + i]!.y)).toBeGreaterThan(44);
		}
	}, 30_000);
});
