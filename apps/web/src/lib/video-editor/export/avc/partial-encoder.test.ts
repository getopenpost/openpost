import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { annexBNals, joinNals, nalType, packetNals, unescapeNal } from './bits.ts';
import type { FrameHints } from './frame-hints.ts';
import { buildAvcC } from './parameter-sets.ts';
import { PartialAvcEncoder, partialEncoderDescription } from './partial-encoder.ts';
import { createPlanes, PictureSyntax, releasePlanes, type Planes } from './picture.ts';
import { reconstructPicture } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { parseSliceHeader, slicePpsId } from './slice-header.ts';
import { parseSliceData } from './slice-parser.ts';
import { createJoinState, StreamJoiner } from './stream-joiner.ts';
import type { SliceHeader } from './stream-types.ts';

/** Detailed static I420 scene with edges, gradients and chroma variation. */
function makeBackground(width: number, height: number): Uint8Array {
	const ySize = width * height;
	const cw = width >> 1;
	const ch = height >> 1;
	const out = new Uint8Array(ySize + cw * ch * 2);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const checker = ((x >> 3) + (y >> 3)) & 1 ? 24 : 0;
			const grad = Math.round(40 + (x / width) * 120 + (y / height) * 40);
			out[y * width + x] = Math.min(235, Math.max(16, grad + checker));
		}
	}
	for (let y = 0; y < ch; y++) {
		for (let x = 0; x < cw; x++) {
			out[ySize + y * cw + x] = Math.round(100 + 40 * Math.sin((x / cw) * Math.PI * 2));
			out[ySize + cw * ch + y * cw + x] = Math.round(110 + 35 * Math.cos((y / ch) * Math.PI * 2));
		}
	}
	return out;
}

/** Paint a moving textured box onto a copy of `bg` and mark its changed macroblocks. */
function paintMovingBox(
	bg: Uint8Array,
	width: number,
	height: number,
	box: { x: number; y: number; w: number; h: number },
	phase: number,
	prevBox: { x: number; y: number; w: number; h: number } | null
) {
	const frame = bg.slice();
	const ySize = width * height;
	const cw = width >> 1;
	const ch = height >> 1;
	for (let y = box.y; y < Math.min(height, box.y + box.h); y++) {
		for (let x = box.x; x < Math.min(width, box.x + box.w); x++) {
			const dx = x - box.x;
			const dy = y - box.y;
			const val = 50 + ((dx * 5 + dy * 3 + phase * 11) % 160);
			frame[y * width + x] = val;
		}
	}
	for (let y = box.y >> 1; y < Math.min(ch, (box.y + box.h + 1) >> 1); y++) {
		for (let x = box.x >> 1; x < Math.min(cw, (box.x + box.w + 1) >> 1); x++) {
			frame[ySize + y * cw + x] = 80 + ((phase * 7 + x * 2) % 90);
			frame[ySize + cw * ch + y * cw + x] = 170 - ((phase * 5 + y * 2) % 80);
		}
	}
	const mbW = Math.ceil(width / 16);
	const mbH = Math.ceil(height / 16);
	const unchanged = new Uint8Array(mbW * mbH).fill(1);
	const mark = (r: { x: number; y: number; w: number; h: number } | null) => {
		if (!r) return;
		const x0 = Math.max(0, r.x >> 4);
		const y0 = Math.max(0, r.y >> 4);
		const x1 = Math.min(mbW - 1, (r.x + r.w - 1) >> 4);
		const y1 = Math.min(mbH - 1, (r.y + r.h - 1) >> 4);
		for (let my = y0; my <= y1; my++) {
			for (let mx = x0; mx <= x1; mx++) unchanged[my * mbW + mx] = 0;
		}
	};
	mark(box);
	mark(prevBox);
	return { frame, hints: { unchanged } };
}

/** Decode joined CABAC packets from scratch with the exact H.264 decoder. */
function decodeAll(joiner: StreamJoiner, packets: readonly Uint8Array[]): Planes[] {
	const { sps } = joiner;
	const tracker = new ReferencePictures<Planes>(sps);
	const outputs: Planes[] = [];
	for (const packet of packets) {
		const picture = new PictureSyntax(sps.mbWidth, sps.mbHeight);
		const headers: SliceHeader[] = [];
		const lists: Planes[][] = [];
		let pps = joiner.pps[0]!;
		let end = 0;
		for (const nal of packetNals(packet)) {
			const rbsp = unescapeNal(nal);
			pps = joiner.pps[slicePpsId(rbsp)]!;
			const header = parseSliceHeader(rbsp, sps, pps);
			if (!header) throw new Error('Failed to parse emitted slice header.');
			if (headers.length === 0) tracker.start(header);
			expect(header.firstMb).toBe(end);
			headers.push(header);
			lists.push(tracker.list(header));
			end = parseSliceData(rbsp, header, sps, pps, picture, headers.length - 1);
		}
		expect(end).toBe(picture.mbCount);
		const out = createPlanes(sps.mbWidth, sps.mbHeight);
		reconstructPicture(picture, headers, pps, lists, out);
		picture.release();
		if (headers[0]!.nalRefIdc !== 0) tracker.finish(headers[0]!, out);
		outputs.push(out);
	}
	return outputs;
}

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array, label: string): void {
	if (actual.length !== expected.length) {
		throw new Error(`${label}: length ${actual.length} !== ${expected.length}`);
	}
	for (let i = 0; i < actual.length; i++) {
		if (actual[i] !== expected[i]) {
			throw new Error(`${label}: first diff at ${i} (${actual[i]} !== ${expected[i]})`);
		}
	}
}

function lumaPsnr(decoded: Planes, target: Uint8Array, width: number, height: number): number {
	let sse = 0;
	for (let y = 0; y < height; y++) {
		const dRow = y * decoded.width;
		const tRow = y * width;
		for (let x = 0; x < width; x++) {
			const diff = decoded.y[dRow + x]! - target[tRow + x]!;
			sse += diff * diff;
		}
	}
	return sse === 0 ? Infinity : 10 * Math.log10((255 * 255 * width * height) / sse);
}

describe('PartialAvcEncoder', () => {
	it('stays bit-exact with full H.264 decode and drift-free over a 350-frame run without key frames', () => {
		const width = 192;
		const height = 128;
		const bg = makeBackground(width, height);
		const joiner = new StreamJoiner([partialEncoderDescription(width, height)]);
		const encoder = new PartialAvcEncoder(joiner, 0, width, height, {
			bitrate: 2_000_000,
			fps: 30,
			quality: 'high',
			keyFrameIntervalFrames: 400
		});
		const state = createJoinState(0);
		const packets: Uint8Array[] = [];
		const targets: Uint8Array[] = [];
		const refSnapshots: Array<{ y: Uint8Array; u: Uint8Array; v: Uint8Array }> = [];

		let prevBox: { x: number; y: number; w: number; h: number } | null = null;
		const totalFrames = 350;
		let totalCodedMbs = 0;

		try {
			for (let f = 0; f < totalFrames; f++) {
				// Box oscillates smoothly in the lower-right region, leaving most of the frame static.
				const box = {
					x: 96 + Math.round(24 * Math.sin(f * 0.15)),
					y: 48 + Math.round(16 * Math.cos(f * 0.11)),
					w: 40,
					h: 36
				};
				const { frame, hints } = paintMovingBox(bg, width, height, box, f, prevBox);
				prevBox = box;
				targets.push(frame);

				const res =
					f === 0
						? encoder.encodeKeyFrame(frame, state)
						: encoder.encodeDeltaFrame(frame, hints, state);
				packets.push(res.packet);
				if (f > 0) totalCodedMbs += res.codedMacroblocks;
				const ref = encoder.referencePlanes;
				refSnapshots.push({ y: ref.y.slice(), u: ref.u.slice(), v: ref.v.slice() });
			}
		} finally {
			encoder.release();
		}

		// Most macroblocks stayed skipped across the 349 delta frames.
		const mbCount = (width / 16) * (height / 16);
		expect(totalCodedMbs / (totalFrames - 1)).toBeLessThan(mbCount * 0.35);

		// Decode all 350 frames from scratch and verify bit-exact agreement with encoder DPB.
		const decoded = decodeAll(joiner, packets);
		try {
			expect(decoded).toHaveLength(totalFrames);
			let minPsnr = Infinity;
			for (let f = 0; f < totalFrames; f++) {
				const d = decoded[f]!;
				const r = refSnapshots[f]!;
				expectBytesEqual(d.y, r.y, `frame ${f} Y`);
				expectBytesEqual(d.u, r.u, `frame ${f} U`);
				expectBytesEqual(d.v, r.v, `frame ${f} V`);
				const p = lumaPsnr(d, targets[f]!, width, height);
				if (p < minPsnr) minPsnr = p;
			}
			// High quality throughout the entire 350-frame run with zero drift.
			expect(minPsnr).toBeGreaterThan(38);
		} finally {
			for (const p of decoded) releasePlanes(p);
		}
	});

	it('emits all-P_SKIP frames and reuses cached IDR on long static holds with non-16-aligned height', () => {
		const width = 192;
		const height = 108; // 108 % 16 === 12, like 1080p (1080 % 16 === 8)
		const bg = makeBackground(width, height);
		const joiner = new StreamJoiner([partialEncoderDescription(width, height)]);
		const encoder = new PartialAvcEncoder(joiner, 0, width, height, {
			bitrate: 2_000_000,
			fps: 30,
			quality: 'high',
			keyFrameIntervalFrames: 120
		});
		const state = createJoinState(1);
		const packets: Uint8Array[] = [];
		let skipBytes = 0;

		try {
			const first = encoder.encodeKeyFrame(bg, state);
			expect(first.type).toBe('key');
			packets.push(first.packet);
			for (let f = 1; f < 310; f++) {
				const res = encoder.encodeSkipFrame(state);
				packets.push(res.packet);
				if (f === 120 || f === 240) {
					expect(res.type).toBe('key');
					expect(res.codedMacroblocks).toBe(0);
				} else {
					expect(res.type).toBe('delta');
					expect(res.codedMacroblocks).toBe(0);
					skipBytes += res.packet.byteLength;
				}
			}
		} finally {
			encoder.release();
		}

		// Every all-P_SKIP packet is tiny (< 80 bytes at this resolution).
		expect(skipBytes / 307).toBeLessThan(80);

		const decoded = decodeAll(joiner, packets);
		try {
			expect(decoded).toHaveLength(310);
			const firstY = decoded[0]!.y;
			const firstU = decoded[0]!.u;
			const firstV = decoded[0]!.v;
			for (let f = 1; f < 310; f++) {
				expectBytesEqual(decoded[f]!.y, firstY, `static frame ${f} Y`);
				expectBytesEqual(decoded[f]!.u, firstU, `static frame ${f} U`);
				expectBytesEqual(decoded[f]!.v, firstV, `static frame ${f} V`);
			}
			expect(lumaPsnr(decoded[0]!, bg, width, height)).toBeGreaterThan(39);
		} finally {
			for (const p of decoded) releasePlanes(p);
		}
	});

	it('joins cleanly with a CAVLC stream in StreamJoiner', () => {
		const url = new URL('../fixtures/avc-cavlc.264', import.meta.url);
		const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
		const spsNal = nals.find((n) => nalType(n) === 7)!;
		const ppsNal = nals.find((n) => nalType(n) === 8)!;
		const cavlcAvcC = buildAvcC(spsNal, [ppsNal]);

		const cavlcJoin = new StreamJoiner([cavlcAvcC]);
		const width = cavlcJoin.sps.mbWidth * 16 - cavlcJoin.sps.crop.left - cavlcJoin.sps.crop.right;
		const height = cavlcJoin.sps.mbHeight * 16 - cavlcJoin.sps.crop.top - cavlcJoin.sps.crop.bottom;

		// Join input 0 (CAVLC, like Chrome OpenH264) + input 1 (CABAC PartialAvcEncoder).
		const joiner = new StreamJoiner([cavlcAvcC, partialEncoderDescription(width, height)]);
		expect(joiner.sps.pocType).toBe(0);

		const cavlcIdr = nals.find((n) => nalType(n) === 5)!;
		const state0 = createJoinState(0);
		const rewrittenCavlc = joiner.rewritePacket(joinNals([cavlcIdr]), 0, state0);
		expect(rewrittenCavlc.byteLength).toBeGreaterThan(0);

		const encoder = new PartialAvcEncoder(joiner, 1, width, height, {
			bitrate: 1_000_000,
			fps: 30,
			quality: 'standard'
		});
		const bg = makeBackground(width, height);
		const state1 = createJoinState(1);
		try {
			const k = encoder.encodeKeyFrame(bg, state1);
			const s1 = encoder.encodeSkipFrame(state1);
			const s2 = encoder.encodeSkipFrame(state1);
			const decoded = decodeAll(joiner, [k.packet, s1.packet, s2.packet]);
			try {
				expectBytesEqual(decoded[1]!.y, decoded[0]!.y, 'join skip 1');
				expectBytesEqual(decoded[2]!.y, decoded[0]!.y, 'join skip 2');
			} finally {
				for (const p of decoded) releasePlanes(p);
			}
		} finally {
			encoder.release();
		}
	});

	it('joins normal WebCodecs, copied source, and partial-damage pieces in one stream', () => {
		const cavlcUrl = new URL('../fixtures/avc-cavlc.264', import.meta.url);
		const cavlcNals = [...annexBNals(new Uint8Array(readFileSync(cavlcUrl)))];
		const cavlcAvcC = buildAvcC(
			cavlcNals.find((n) => nalType(n) === 7)!,
			[cavlcNals.find((n) => nalType(n) === 8)!]
		);

		const mainUrl = new URL('../fixtures/avc-cabac.264', import.meta.url);
		const mainNals = [...annexBNals(new Uint8Array(readFileSync(mainUrl)))];
		const mainAvcC = buildAvcC(
			mainNals.find((n) => nalType(n) === 7)!,
			[mainNals.find((n) => nalType(n) === 8)!]
		);

		const baseJoin = new StreamJoiner([cavlcAvcC]);
		const width = baseJoin.sps.mbWidth * 16 - baseJoin.sps.crop.left - baseJoin.sps.crop.right;
		const height = baseJoin.sps.mbHeight * 16 - baseJoin.sps.crop.top - baseJoin.sps.crop.bottom;

		// Input 0: normal WebCodecs (CAVLC); input 1: copied source (CABAC); input 2: PartialAvcEncoder.
		const joiner = new StreamJoiner([
			cavlcAvcC,
			mainAvcC,
			partialEncoderDescription(width, height)
		]);

		const cavlcIdr = cavlcNals.find((n) => nalType(n) === 5)!;
		const copiedVcl = mainNals.filter((n) => {
			const t = nalType(n);
			return t === 5 || t === 1;
		});
		const copiedStart = copiedVcl.findIndex((n) => nalType(n) === 5);
		const copiedGop = copiedVcl.slice(copiedStart, copiedStart + 4);

		const packets: Uint8Array[] = [];
		// Segment 0: normal encoder piece (input 0).
		const s0 = createJoinState(0);
		packets.push(joiner.rewritePacket(joinNals([cavlcIdr]), 0, s0));

		// Segment 1: copied source piece (input 1).
		const s1 = createJoinState(1);
		for (const nal of copiedGop) packets.push(joiner.rewritePacket(joinNals([nal]), 1, s1));

		// Segment 2: PartialAvcEncoder piece (input 2) with IDR + delta + all-P_SKIP.
		const s2 = createJoinState(2);
		const bg = makeBackground(width, height);
		const encoder = new PartialAvcEncoder(joiner, 2, width, height, {
			bitrate: 1_500_000,
			fps: 30,
			quality: 'high'
		});
		const refSnaps: Uint8Array[] = [];
		try {
			const k = encoder.encodeKeyFrame(bg, s2);
			packets.push(k.packet);
			refSnaps.push(encoder.referencePlanes.y.slice());
			const { frame, hints } = paintMovingBox(
				bg,
				width,
				height,
				{ x: 16, y: 16, w: 32, h: 16 },
				1,
				null
			);
			const d = encoder.encodeDeltaFrame(frame, hints, s2);
			packets.push(d.packet);
			refSnaps.push(encoder.referencePlanes.y.slice());
			const sk = encoder.encodeSkipFrame(s2);
			packets.push(sk.packet);
			refSnaps.push(encoder.referencePlanes.y.slice());
		} finally {
			encoder.release();
		}

		// Segment 3: back to normal encoder piece (input 0).
		const s3 = createJoinState(3);
		packets.push(joiner.rewritePacket(joinNals([cavlcIdr]), 0, s3));

		const decoded = decodeAll(joiner, packets);
		try {
			expect(decoded).toHaveLength(1 + copiedGop.length + 3 + 1);
			const partialBase = 1 + copiedGop.length;
			for (let i = 0; i < 3; i++) {
				expectBytesEqual(decoded[partialBase + i]!.y, refSnaps[i]!, `mixed partial frame ${i}`);
			}
			expectBytesEqual(decoded[partialBase + 2]!.y, decoded[partialBase + 1]!.y, 'mixed skip');
		} finally {
			for (const p of decoded) releasePlanes(p);
		}
	});
});
