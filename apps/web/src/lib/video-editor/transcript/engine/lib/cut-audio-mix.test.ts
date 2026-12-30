import { describe, expect, it } from 'vitest';
import type { MixEntry } from '../../../media/mix-types';
import {
	CUT_SPEECH_SAMPLE_RATE,
	mixSliceIntoWindow,
	planCutWindowExtraction,
	softClipMix
} from './cut-audio-mix';

function makeEntry(
	partial: Partial<MixEntry> &
		Pick<MixEntry, 'whenSeconds' | 'durationSeconds' | 'sourceOffsetSeconds'>
): MixEntry {
	return {
		itemId: 'clip',
		mediaId: 'm1',
		playbackRate: 1,
		pitchShiftSemitones: 0,
		audioEqStages: [],
		audioEffects: [],
		reversed: false,
		gainPoints: [{ whenSeconds: partial.whenSeconds, value: 1 }],
		previewGainPoints: [],
		mixerTrackGain: 1,
		transitionGainSpans: [],
		...partial
	};
}

describe('planCutWindowExtraction', () => {
	it('plans exact 16 kHz source slices for normal 1x cuts and routes reversed/sped clips to fallback', () => {
		const entries = [
			makeEntry({ itemId: 'c1', whenSeconds: 0, durationSeconds: 5, sourceOffsetSeconds: 10 }),
			makeEntry({ itemId: 'c2', whenSeconds: 5, durationSeconds: 5, sourceOffsetSeconds: 40 }),
			makeEntry({
				itemId: 'c3',
				whenSeconds: 20,
				durationSeconds: 4,
				sourceOffsetSeconds: 80,
				playbackRate: 1.5
			})
		];
		const windows = [
			{ start: 2, end: 8, cutIndices: [0] },
			{ start: 18, end: 24, cutIndices: [1] }
		];

		const { fast, fallback } = planCutWindowExtraction(windows, entries);
		expect(fallback).toEqual([windows[1]]);
		expect(fast).toHaveLength(1);
		expect(fast[0]!.totalSamples).toBe(6 * CUT_SPEECH_SAMPLE_RATE);
		expect(fast[0]!.slices).toHaveLength(2);
		expect(fast[0]!.slices[0]).toMatchObject({
			sourceStart: 12,
			sourceEnd: 15,
			targetSampleOffset: 0,
			targetSampleCount: 3 * CUT_SPEECH_SAMPLE_RATE
		});
		expect(fast[0]!.slices[1]).toMatchObject({
			sourceStart: 40,
			sourceEnd: 43,
			targetSampleOffset: 3 * CUT_SPEECH_SAMPLE_RATE,
			targetSampleCount: 3 * CUT_SPEECH_SAMPLE_RATE
		});
	});
});

describe('mixSliceIntoWindow', () => {
	it('applies steady gain, gain ramps, and soft clipping accurately', () => {
		const mix = new Float32Array(160);
		const src = new Float32Array(160).fill(0.8);
		mixSliceIntoWindow(mix, src, {
			mediaId: 'm1',
			sourceStart: 0,
			sourceEnd: 0.01,
			targetSampleOffset: 0,
			targetSampleCount: 160,
			timelineStartSeconds: 0,
			gainPoints: [
				{ whenSeconds: 0, value: 0 },
				{ whenSeconds: 0.01, value: 2 }
			],
			transitionGainSpans: []
		});
		expect(mix[0]).toBeCloseTo(0, 4);
		expect(mix[80]).toBeCloseTo(0.8, 2);
		expect(mix[159]).toBeGreaterThan(1.5);
		softClipMix(mix);
		expect(mix[159]).toBeLessThan(1);
		expect(mix[159]).toBeGreaterThan(0.9);
	});
});
