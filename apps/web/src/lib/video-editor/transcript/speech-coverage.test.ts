import { describe, expect, it } from 'vitest';
import { detectPauseCandidates, speechInWindow, transcriptCoverage } from './speech-coverage';

// talk-1080p.mp4: a small model returned words only for 0.3-1.8 s and 26.4-36 s, while
// ffmpeg silencedetect (-35 dB, 0.4 s) finds speech between these quiet stretches.
const QUIET = [
	{ start: 2.93, end: 4.96 },
	{ start: 9.68, end: 11.1 },
	{ start: 14.65, end: 16.87 },
	{ start: 22.12, end: 23.91 },
	{ start: 29.15, end: 30.46 }
];
const WORDS = [
	{ start: 0.3, end: 0.76 },
	{ start: 0.76, end: 1.26 },
	{ start: 1.42, end: 1.8 },
	{ start: 26.4, end: 28.42 },
	{ start: 28.6, end: 29.15 },
	{ start: 30.96, end: 36 }
];
const SETTINGS = { minSilenceMs: 900, paddingStartMs: 200, paddingEndMs: 200 };

describe('pause candidates', () => {
	it('never proposes a transcript gap full of speech as one silent section', () => {
		const { pauses, untranscribedSpeech } = detectPauseCandidates({
			quietRanges: QUIET,
			wordRanges: WORDS,
			spans: [{ start: 0, end: 36 }],
			settings: SETTINGS
		});

		// The quiet stretches inside the gap, plus the real pause between two transcribed words.
		expect(
			pauses.map((range) => [range.start, range.end].map((value) => value.toFixed(2)))
		).toEqual([
			['2.93', '4.96'],
			['9.68', '11.10'],
			['14.65', '16.87'],
			['22.12', '23.91'],
			['29.35', '30.46']
		]);
		expect(untranscribedSpeech).toEqual([
			{ start: 1.8, end: 2.93 },
			{ start: 4.96, end: 9.68 },
			{ start: 11.1, end: 14.65 },
			{ start: 16.87, end: 22.12 },
			{ start: 23.91, end: 26.4 }
		]);
	});

	it('keeps the speech next to words and drops pauses shorter than the minimum', () => {
		const { pauses } = detectPauseCandidates({
			quietRanges: [
				{ start: 1, end: 3 },
				{ start: 5, end: 5.5 }
			],
			wordRanges: [
				{ start: 0, end: 1.5 },
				{ start: 2.5, end: 5 },
				{ start: 5.6, end: 6 }
			],
			spans: [{ start: 0, end: 6 }],
			settings: { minSilenceMs: 500, paddingStartMs: 100, paddingEndMs: 100 }
		});

		expect(pauses).toHaveLength(1);
		expect(pauses[0]!.start).toBeCloseTo(1.6);
		expect(pauses[0]!.end).toBeCloseTo(2.4);
	});

	it('uses the audio evidence alone when there is no transcript', () => {
		expect(
			detectPauseCandidates({
				quietRanges: QUIET,
				wordRanges: [],
				spans: [{ start: 10, end: 20 }],
				settings: SETTINGS
			})
		).toEqual({
			pauses: [
				{ start: 10, end: 11.1 },
				{ start: 14.65, end: 16.87 }
			],
			untranscribedSpeech: []
		});
	});
});

describe('transcript coverage', () => {
	it('reports the speech a transcript has no words for', () => {
		const coverage = transcriptCoverage({
			speechRanges: speechInWindow({ start: 0, end: 36 }, QUIET),
			wordRanges: WORDS
		});

		expect(coverage.complete).toBe(false);
		expect(coverage.speechSeconds).toBeCloseTo(27.23, 2);
		// Speech more than half a second from any word, in stretches of at least one second.
		expect(coverage.missingRanges.map((range) => [range.start, range.end])).toEqual([
			[4.96, 9.68],
			[11.1, 14.65],
			[16.87, 22.12],
			[23.91, 25.9]
		]);
		expect(coverage.missingSeconds).toBeCloseTo(15.51, 2);
	});

	it('accepts a transcript whose only misses are short', () => {
		const coverage = transcriptCoverage({
			speechRanges: speechInWindow({ start: 0, end: 10 }, [{ start: 4, end: 5 }]),
			wordRanges: [
				{ start: 0, end: 3.8 },
				{ start: 5.2, end: 8.6 }
			]
		});

		expect(coverage).toMatchObject({ complete: true, missingRanges: [] });
	});
});
