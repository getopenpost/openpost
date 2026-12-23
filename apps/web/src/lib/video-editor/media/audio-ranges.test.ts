import { describe, expect, it } from 'vitest';
import { audioPacketRanges, piecesInRange } from './audio-ranges';
import type { MixEntry } from './mix-types';

const entry = (overrides: Partial<MixEntry> = {}): MixEntry => ({
	itemId: 'a',
	mediaId: 'a',
	whenSeconds: 0,
	sourceOffsetSeconds: 0,
	playbackRate: 1,
	pitchShiftSemitones: 0,
	audioEqStages: [],
	audioEffects: [],
	reversed: false,
	durationSeconds: 600,
	gainPoints: [],
	previewGainPoints: [],
	mixerTrackGain: 1,
	transitionGainSpans: [],
	...overrides
});

describe('audioPacketRanges', () => {
	it('covers every packet once', () => {
		// 600 s at 48 kHz are 28125 blocks of 1024 samples, and the encoder adds one.
		const [first, second] = audioPacketRanges([entry()], 600, 2);
		expect(first).toEqual({ firstPacket: 0, endPacket: second!.firstPacket });
		expect(second!.endPacket).toBe(28_126);
		// Four packets earlier, 44.1 kHz sound is at a whole sample: 1024 samples are 940.8 of it.
		expect(((second!.firstPacket - 4) * 940.8) % 1).toBeCloseTo(0, 6);
		expect(Math.abs(second!.firstPacket - 14_063)).toBeLessThan(15);
	});

	it.each([
		['a short export', [entry({ durationSeconds: 100 })], 100],
		['a clip at another speed', [entry({ playbackRate: 1.5 })], 600],
		['a clip with ducking', [entry({ ducking: { duckOthersDb: -12 } })], 600],
		['a clip that starts between two samples', [entry({ whenSeconds: 1 / 90_001 })], 600]
	])('keeps one range for %s', (_, entries, seconds) => {
		expect(audioPacketRanges(entries, seconds, 2)).toHaveLength(1);
	});

	it('still cuts where such a clip does not sound', () => {
		const middle = entry({ playbackRate: 1.5, whenSeconds: 290, durationSeconds: 30 });
		const ranges = audioPacketRanges([entry(), middle], 600, 2);
		expect(ranges).toHaveLength(2);
		// 320 s and the margin after it.
		expect((ranges[1]!.firstPacket * 1024) / 48_000).toBeGreaterThan(325);
	});
});

describe('piecesInRange', () => {
	it('continues a copied stretch at the packet where the range starts', () => {
		const copy = {
			kind: 'copy',
			firstPacket: 10,
			endPacket: 110,
			entryIndex: 0,
			mediaId: 'a',
			sourceFirstPacket: 500,
			sourceFirstSample: 512_000
		} as const;
		expect(piecesInRange([copy], { firstPacket: 40, endPacket: 200 })).toEqual([
			{ ...copy, firstPacket: 40, sourceFirstPacket: 530, sourceFirstSample: 542_720 }
		]);
	});
});
