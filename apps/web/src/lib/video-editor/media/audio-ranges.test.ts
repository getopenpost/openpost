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

	it('splits enhanced-voice timelines once recordingLufs is resolved, preferring clean cut borders', () => {
		const cuts: MixEntry[] = [];
		for (let i = 0; i < 120; i++) {
			cuts.push(
				entry({
					itemId: `c${i}`,
					whenSeconds: i * 3,
					durationSeconds: 3,
					noiseReduction: { enabled: true, amount: 44 },
					loudness: {
						targetLufs: -14,
						ceilingDb: -1,
						key: `k${i}`,
						recording: 'rec',
						recordingLufs: -22
					}
				})
			);
		}
		const resolvedRanges = audioPacketRanges(cuts, 360, 8, { minRangeSeconds: 30 });
		expect(resolvedRanges).toHaveLength(8);
		expect(resolvedRanges[0]!.firstPacket).toBe(0);
		expect(resolvedRanges.at(-1)!.endPacket).toBe(Math.ceil((360 * 48_000) / 1024) + 1);

		// Without recordingLufs, stateful clips crossing a border block splitting inside clips.
		const unresolved = cuts.map((c) => ({
			...c,
			loudness: { ...c.loudness!, recordingLufs: undefined }
		}));
		// A single long 360 s clip with unresolved recordingLufs stays in 1 range.
		const singleUnresolved = [{ ...unresolved[0]!, durationSeconds: 360 }];
		expect(audioPacketRanges(singleUnresolved, 360, 8, { minRangeSeconds: 30 })).toHaveLength(1);

		// A long Enhance voice v2 clip splits across workers once recordingLufs is resolved.
		const longVoiceV2 = [
			entry({
				durationSeconds: 360,
				voice: { strength: 0.7 },
				loudness: {
					targetLufs: -14,
					ceilingDb: -1,
					key: 'v2',
					recording: 'rec',
					recordingLufs: -22
				}
			})
		];
		expect(audioPacketRanges(longVoiceV2, 360, 8, { minRangeSeconds: 30 })).toHaveLength(8);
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
