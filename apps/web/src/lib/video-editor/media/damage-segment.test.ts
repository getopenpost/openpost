/**
 * Tests `DamageSegmentEncoder` static-hold skipping, partial-frame encoding, runtime probe pass
 * and fail fallback, and zero-drift decode agreement against the exact H.264 decoder.
 */
import { describe, expect, it } from 'vitest';
import { packetNals, unescapeNal } from '../export/avc/bits.ts';
import { loadAvcKernel } from '../export/avc/kernel/kernel.ts';
import { partialEncoderDescription } from '../export/avc/partial-encoder.ts';
import { createPlanes, PictureSyntax, releasePlanes, type Planes } from '../export/avc/picture.ts';
import { reconstructPicture } from '../export/avc/reconstruct.ts';
import { ReferencePictures } from '../export/avc/reference-pictures.ts';
import { parseSliceHeader, slicePpsId } from '../export/avc/slice-header.ts';
import { parseSliceData } from '../export/avc/slice-parser.ts';
import { StreamJoiner } from '../export/avc/stream-joiner.ts';
import type { SliceHeader } from '../export/avc/stream-types.ts';
import type { Project } from '../project/types.ts';
import { DamageSegmentEncoder, type DamageFrameSource } from './damage-segment.ts';
import type { VideoSegmentSettings } from './render-segments.ts';

const WIDTH = 192;
const HEIGHT = 108;
const MB_W = Math.ceil(WIDTH / 16);
const MB_H = Math.ceil(HEIGHT / 16);
const MB_COUNT = MB_W * MB_H;

function makeI420(seed: number): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array((WIDTH * HEIGHT * 3) / 2);
	for (let y = 0; y < HEIGHT; y++) {
		for (let x = 0; x < WIDTH; x++) {
			out[y * WIDTH + x] = 40 + ((x * 3 + y * 5 + seed * 17) & 127);
		}
	}
	out.fill(128, WIDTH * HEIGHT);
	return out;
}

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

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
	expect(actual.length).toBe(expected.length);
	for (let i = 0; i < actual.length; i++) {
		if (actual[i] !== expected[i]) {
			throw new Error(`Mismatch at byte ${i}: ${actual[i]} !== ${expected[i]}`);
		}
	}
}

function makeProject(totalFrames: number): Project {
	return {
		id: 'dmg-test',
		name: 'dmg-test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: totalFrames / 30,
		metadata: { width: WIDTH, height: HEIGHT, fps: 30, backgroundColor: '#1b2838' },
		timeline: {
			tracks: [
				{
					id: 'v1',
					name: 'Video',
					kind: 'video',
					order: 0,
					height: 64,
					visible: true,
					muted: false,
					locked: false,
					solo: false
				}
			],
			items: [
				{
					id: 'bg-0',
					type: 'background',
					trackId: 'v1',
					label: 'Card 1',
					from: 0,
					durationInFrames: Math.floor(totalFrames / 2),
					background: {
						kind: 'mesh-gradient',
						colors: ['#1b2838', '#263a52', '#172230', '#2c4159'],
						smoothness: 0.7,
						rotation: 0,
						scale: 1,
						offsetX: 0,
						offsetY: 0
					},
					transform: { x: 0, y: 0, width: WIDTH, height: HEIGHT, rotation: 0, opacity: 1 }
				},
				{
					id: 'bg-1',
					type: 'background',
					trackId: 'v1',
					label: 'Card 2',
					from: Math.floor(totalFrames / 2),
					durationInFrames: totalFrames - Math.floor(totalFrames / 2),
					background: {
						kind: 'mesh-gradient',
						colors: ['#2a1f3d', '#3e2d5a', '#211830', '#48346a'],
						smoothness: 0.7,
						rotation: 0,
						scale: 1,
						offsetX: 0,
						offsetY: 0
					},
					transform: { x: 0, y: 0, width: WIDTH, height: HEIGHT, rotation: 0, opacity: 1 }
				}
			],
			transitions: []
		}
	};
}

describe('DamageSegmentEncoder', () => {
	it('encodes static holds by rendering only cut frames and emitting all-P_SKIP repeats', async () => {
		await loadAvcKernel();
		const totalFrames = 150;
		const project = makeProject(totalFrames);
		const partialDesc = partialEncoderDescription(WIDTH, HEIGHT);
		const joiner = new StreamJoiner([partialDesc, partialDesc]);
		const settings: VideoSegmentSettings = {
			format: 'mp4',
			codec: 'avc',
			bitrate: 1_500_000,
			width: WIDTH,
			height: HEIGHT,
			startFrame: 0,
			burnSubtitles: true,
			quality: 'high',
			join: [partialDesc, partialDesc],
			partialInput: 1
		};

		const card0 = makeI420(1);
		const card1 = makeI420(9);
		const renderedFrames: number[] = [];
		const source: DamageFrameSource = {
			expectUntil() {},
			resetIncremental() {},
			async render() {
				throw new Error('not used');
			},
			async renderPicture() {
				throw new Error('not used');
			},
			async renderIncremental() {
				return null;
			},
			async renderStaticPlanes(frame) {
				renderedFrames.push(frame);
				return frame < 75 ? card0 : card1;
			},
			async renderIfChanged() {
				throw new Error('not used');
			}
		};

		const encoder = new DamageSegmentEncoder(project, settings, joiner, source, 30);
		let progress = 0;
		const seg = await encoder.encode(
			{ index: 0, firstFrame: 0, frameCount: totalFrames, damage: 'static', warmUpFrames: 0 },
			'static',
			true,
			() => progress++
		);
		encoder.release();

		expect(seg).not.toBeNull();
		expect(progress).toBe(totalFrames);
		expect(renderedFrames).toEqual([0, 75]);
		expect(seg!.encodedFrames).toBe(2);
		expect(seg!.packets.length).toBe(totalFrames);

		const decoded = decodeAll(
			joiner,
			seg!.packets.map((p) => p.data)
		);
		try {
			expect(decoded.length).toBe(totalFrames);
			expectBytesEqual(decoded[74]!.y, decoded[0]!.y);
			expectBytesEqual(decoded[149]!.y, decoded[75]!.y);
		} finally {
			for (const p of decoded) releasePlanes(p);
		}
	}, 20_000);

	it('bails out of probe mode after 2 frames when >45% of macroblocks change', async () => {
		await loadAvcKernel();
		const project = makeProject(60);
		const partialDesc = partialEncoderDescription(WIDTH, HEIGHT);
		const joiner = new StreamJoiner([partialDesc, partialDesc]);
		const settings: VideoSegmentSettings = {
			format: 'mp4',
			codec: 'avc',
			bitrate: 1_500_000,
			width: WIDTH,
			height: HEIGHT,
			startFrame: 0,
			burnSubtitles: true,
			quality: 'high',
			join: [partialDesc, partialDesc],
			partialInput: 1
		};

		const calls: number[] = [];
		const planes = makeI420(2);
		const source: DamageFrameSource = {
			expectUntil() {},
			resetIncremental() {},
			async render() {
				throw new Error('not used');
			},
			async renderPicture() {
				throw new Error('not used');
			},
			async renderIncremental(frame) {
				calls.push(frame);
				return {
					planes,
					unchanged: new Uint8Array(MB_COUNT),
					changedCount: MB_COUNT,
					mbCount: MB_COUNT,
					fullRedraw: true
				};
			},
			async renderStaticPlanes() {
				return planes;
			},
			async renderIfChanged() {
				throw new Error('not used');
			}
		};

		const encoder = new DamageSegmentEncoder(project, settings, joiner, source, 30);
		let progress = 0;
		const seg = await encoder.encode(
			{ index: 0, firstFrame: 0, frameCount: 60, damage: 'probe', warmUpFrames: 0 },
			'probe',
			true,
			() => progress++
		);
		encoder.release();

		expect(seg).toBeNull();
		expect(calls).toEqual([0, 1]);
		expect(progress).toBe(0);
	});

	it('stays on partial encoder when probe sees low damage and decodes cleanly', async () => {
		await loadAvcKernel();
		const project = makeProject(30);
		const partialDesc = partialEncoderDescription(WIDTH, HEIGHT);
		const joiner = new StreamJoiner([partialDesc, partialDesc]);
		const settings: VideoSegmentSettings = {
			format: 'mp4',
			codec: 'avc',
			bitrate: 1_500_000,
			width: WIDTH,
			height: HEIGHT,
			startFrame: 0,
			burnSubtitles: true,
			quality: 'high',
			join: [partialDesc, partialDesc],
			partialInput: 1
		};

		const planes = makeI420(3);
		const source: DamageFrameSource = {
			expectUntil() {},
			resetIncremental() {},
			async render() {
				throw new Error('not used');
			},
			async renderPicture() {
				throw new Error('not used');
			},
			async renderIncremental(frame) {
				const unchanged = new Uint8Array(MB_COUNT).fill(1);
				if (frame === 0) {
					unchanged.fill(0);
					return { planes, unchanged, changedCount: MB_COUNT, mbCount: MB_COUNT, fullRedraw: true };
				}
				if (frame % 3 === 0) {
					return { planes, unchanged, changedCount: 0, mbCount: MB_COUNT, fullRedraw: false };
				}
				for (let y = 0; y < 16; y++) {
					for (let x = 0; x < 16; x++) planes[y * WIDTH + x] = (50 + frame * 7) & 255;
				}
				unchanged[0] = 0;
				return { planes, unchanged, changedCount: 1, mbCount: MB_COUNT, fullRedraw: false };
			},
			async renderStaticPlanes() {
				return planes;
			},
			async renderIfChanged() {
				throw new Error('not used');
			}
		};

		const encoder = new DamageSegmentEncoder(project, settings, joiner, source, 30);
		let progress = 0;
		const seg = await encoder.encode(
			{ index: 0, firstFrame: 0, frameCount: 30, damage: 'probe', warmUpFrames: 0 },
			'probe',
			true,
			() => progress++
		);
		encoder.release();

		expect(seg).not.toBeNull();
		expect(progress).toBe(30);
		expect(seg!.packets.length).toBe(30);
		expect(seg!.encodedFrames).toBeLessThanOrEqual(22);

		const decoded = decodeAll(
			joiner,
			seg!.packets.map((p) => p.data)
		);
		try {
			expect(decoded.length).toBe(30);
			// Every skip frame (multiple of 3) must match its predecessor bit-for-bit.
			expectBytesEqual(decoded[3]!.y, decoded[2]!.y);
			expectBytesEqual(decoded[9]!.y, decoded[8]!.y);
		} finally {
			for (const p of decoded) releasePlanes(p);
		}
	});

	it('bails out of probe mode when sustained heavy motion appears mid-segment', async () => {
		await loadAvcKernel();
		const project = makeProject(60);
		const partialDesc = partialEncoderDescription(WIDTH, HEIGHT);
		const joiner = new StreamJoiner([partialDesc, partialDesc]);
		const settings: VideoSegmentSettings = {
			format: 'mp4',
			codec: 'avc',
			bitrate: 1_500_000,
			width: WIDTH,
			height: HEIGHT,
			startFrame: 0,
			burnSubtitles: true,
			quality: 'high',
			join: [partialDesc, partialDesc],
			partialInput: 1
		};

		const planes = makeI420(4);
		let calls = 0;
		const source: DamageFrameSource = {
			expectUntil() {},
			resetIncremental() {},
			async render() {
				throw new Error('not used');
			},
			async renderPicture() {
				throw new Error('not used');
			},
			async renderIncremental(frame) {
				calls++;
				if (frame < 5) {
					const unchanged = new Uint8Array(MB_COUNT).fill(frame === 0 ? 0 : 1);
					return {
						planes,
						unchanged,
						changedCount: frame === 0 ? MB_COUNT : 0,
						mbCount: MB_COUNT,
						fullRedraw: frame === 0
					};
				}
				return {
					planes,
					unchanged: new Uint8Array(MB_COUNT),
					changedCount: MB_COUNT,
					mbCount: MB_COUNT,
					fullRedraw: false
				};
			},
			async renderStaticPlanes() {
				return planes;
			},
			async renderIfChanged() {
				throw new Error('not used');
			}
		};

		const encoder = new DamageSegmentEncoder(project, settings, joiner, source, 30);
		const seg = await encoder.encode(
			{ index: 0, firstFrame: 0, frameCount: 60, damage: 'probe', warmUpFrames: 0 },
			'probe',
			true,
			() => {}
		);
		encoder.release();

		// Bails out right after 8 consecutive heavy frames (frames 5..12 = 13 total calls), not 60.
		expect(seg).toBeNull();
		expect(calls).toBe(13);
	});
});
