import { describe, expect, it } from 'vitest';
import type { EncodedPacket } from 'mediabunny';
import type { FrameFeatures } from './adaptive-scene-detector';
import {
	flagCandidateGops,
	type DeltaPacketMetadata,
	type GopMetadata
} from './scene-cut-detection';

function solidFeatures(hue: number, sat: number, luma: number): FrameFeatures {
	const width = 4;
	const height = 4;
	const values = new Float32Array(width * height * 3);
	for (let i = 0; i < width * height; i++) {
		values[i * 3] = hue;
		values[i * 3 + 1] = sat;
		values[i * 3 + 2] = luma;
	}
	return { width, height, values };
}

function fakeGops(starts: number[], packetsPerGop = 150): GopMetadata[] {
	// SAFETY: flagCandidateGops only reads numeric metadata fields on GopMetadata; keyPacket is not dereferenced.
	const dummyKey = {} as EncodedPacket;
	return starts.map((startTime, index) => ({
		startTime,
		endTime: starts[index + 1] ?? startTime + 5,
		decodeIndex: index * packetsPerGop,
		packetCount: packetsPerGop,
		keyPacket: dummyKey
	}));
}

describe('flagCandidateGops', () => {
	it('skips unchanged static GOPs with steady packet sizes', () => {
		const gops = fakeGops([0, 5, 10, 15]);
		const same = solidFeatures(120, 200, 140);
		const keyFeatures = [same, same, same, same];
		const deltas: DeltaPacketMetadata[] = [];
		for (let g = 0; g < 3; g++) {
			for (let f = 1; f < 60; f++) {
				deltas.push({ timestamp: g * 5 + f / 30, byteLength: 500, gopIndex: g, offsetInGop: f });
			}
		}
		// Duration ends right at last keyframe so no trailing tail needs scanning.
		expect(flagCandidateGops(gops, keyFeatures, deltas, 15.1)).toEqual([]);
	});

	it('flags an A-B-A cutaway GOP via delta packet size spike even when keyframes match', () => {
		const gops = fakeGops([0, 5, 10]);
		const same = solidFeatures(120, 200, 140);
		const keyFeatures = [same, same, same];
		const deltas: DeltaPacketMetadata[] = [];
		for (let f = 1; f < 90; f++) {
			// Cutaway spike at frame 45 inside GOP 0 (well past opening 6 frames).
			const byteLength = f === 45 ? 4_500 : f % 4 === 0 ? 1_000 : 300;
			deltas.push({ timestamp: f / 30, byteLength, gopIndex: 0, offsetInGop: f });
		}
		expect(flagCandidateGops(gops, keyFeatures, deltas, 10.1)).toEqual([
			{ startGop: 0, endGop: 0 }
		]);
	});

	it('includes prior GOP for context when a packet spike happens in the opening frames of a GOP', () => {
		const gops = fakeGops([0, 5, 10]);
		const same = solidFeatures(120, 200, 140);
		const keyFeatures = [same, same, same];
		const deltas: DeltaPacketMetadata[] = [];
		for (let g = 0; g < 2; g++) {
			for (let f = 1; f < 60; f++) {
				const isOpeningSpike = g === 1 && f === 2;
				deltas.push({
					timestamp: g * 5 + f / 30,
					byteLength: isOpeningSpike ? 5_000 : 400,
					gopIndex: g,
					offsetInGop: f
				});
			}
		}
		expect(flagCandidateGops(gops, keyFeatures, deltas, 10.1)).toEqual([
			{ startGop: 0, endGop: 1 }
		]);
	});

	it('merges neighboring flagged GOPs into a single contiguous range', () => {
		const gops = fakeGops([0, 5, 10, 15, 20]);
		const a = solidFeatures(10, 220, 80);
		const b = solidFeatures(140, 220, 180);
		const c = solidFeatures(210, 220, 40);
		// GOP 0 (a->b) and GOP 1 (b->c) both change; GOP 2 and 3 are static c->c.
		expect(flagCandidateGops(gops, [a, b, c, c, c], [], 20.1)).toEqual([
			{ startGop: 0, endGop: 1 }
		]);
	});
});
