import { expect, it, describe } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { protectRecordingRanges, recordingAnalysisItemIds } from './recording-review';
import {
	detectPauseCandidates,
	fitWordsToSpeech,
	speechInWindow,
	transcriptCoverage
} from './speech-coverage';

describe('linked recording review', () => {
	const tracks: TimelineTrack[] = ['screen-track', 'camera-track'].map((id, order) => ({
		id,
		name: id,
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		syncLock: false,
		order
	}));
	function clip(id: string, patch: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id,
			type: 'video',
			mediaId: id,
			trackId: `${id}-track`,
			from: 0,
			durationInFrames: 100,
			sourceStart: 0,
			sourceEnd: 100,
			sourceFps: 10,
			linkedGroupId: 'recording',
			label: id,
			...patch
		};
	}
	function pause(sourceItemId: string, start: number, end: number) {
		return { sourceItemId, start, end, kind: 'pause' as const };
	}

	it('preserves camera speech when the linked screen is silent or the camera analysis failed', () => {
		const items = [clip('screen'), clip('camera')];
		const range = pause('screen', 1, 8);
		expect(protectRecordingRanges(items, tracks, ['screen', 'camera'], 10, [range])).toEqual([]);
		const reviewed = protectRecordingRanges(items, tracks, ['screen', 'camera'], 10, [
			range,
			pause('camera', 3, 4),
			pause('camera', 6, 7)
		]);
		expect(
			protectRecordingRanges(items, tracks, ['screen'], 10, [range, pause('camera', 3, 4)])
		).toEqual([pause('screen', 3, 4)]);
		expect(reviewed.filter((entry) => entry.sourceItemId === 'screen')).toEqual([
			pause('screen', 3, 4),
			pause('screen', 6, 7)
		]);
	});

	it('analyzes distinct linked sources once and shares aligned detached companion evidence', () => {
		const items = [
			clip('screen', { audioDetached: true }),
			clip('camera', { type: 'audio', mediaId: 'screen' })
		];
		expect(recordingAnalysisItemIds(items, ['screen'])).toEqual(['screen']);
		expect(protectRecordingRanges(items, tracks, ['screen'], 10, [pause('screen', 1, 2)])).toEqual([
			pause('screen', 1, 2)
		]);
		items[1]!.mediaId = 'camera';
		expect(recordingAnalysisItemIds(items, ['screen'])).toEqual(['screen', 'camera']);
		items[1]!.linkedGroupId = undefined;
		expect(recordingAnalysisItemIds(items, ['screen'])).toEqual(['screen']);
	});

	it('intersects source ranges after mapping shifted, retimed and reversed clips to the timeline', () => {
		const items = [
			clip('screen'),
			clip('camera', {
				from: 20,
				durationInFrames: 40,
				sourceStart: 100,
				sourceEnd: 180,
				speed: 2,
				isReversed: true
			})
		];
		const result = protectRecordingRanges(items, tracks, ['screen', 'camera'], 10, [
			pause('screen', 2, 6),
			pause('camera', 12, 14)
		]);
		expect(result).toEqual([pause('screen', 4, 5), pause('camera', 12, 14)]);
	});

	it('omits lexical cuts across audible sources and protects locked linked participants', () => {
		const items = [clip('screen'), clip('camera')];
		for (const kind of ['filler', 'retake'] as const) {
			expect(
				protectRecordingRanges(items, tracks, ['screen', 'camera'], 10, [
					{ sourceItemId: 'screen', start: 1, end: 2, kind }
				])
			).toEqual([]);
		}
		const lockedTracks = tracks.map((track) => ({
			...track,
			locked: track.id === 'camera-track'
		}));
		expect(
			protectRecordingRanges(items, lockedTracks, ['screen'], 10, [
				pause('screen', 1, 2),
				pause('camera', 1, 2)
			])
		).toEqual([]);
	});
});

describe('speech evidence', () => {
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

	describe('word timings', () => {
		it('ends a word where its sound ends, so the pause after it can be cut', () => {
			// Whisper on a 45 s recording: "plans." lasted until the next sentence, 1.7 s after the
			// voice stopped, and "Pro" began in the silence before it.
			const speech = [
				{ start: 8.86, end: 11.08 },
				{ start: 12.88, end: 15.1 }
			];
			const words = fitWordsToSpeech(
				[
					{ text: 'three', startSeconds: 10.6, endSeconds: 10.92 },
					{ text: 'plans.', startSeconds: 10.92, endSeconds: 12.8 },
					{ text: 'Pro', startSeconds: 12.2, endSeconds: 13.3 },
					{ text: 'is', startSeconds: 13.3, endSeconds: 13.4 }
				],
				speech
			);
			expect(words).toEqual([
				{ text: 'three', startSeconds: 10.6, endSeconds: 10.92 },
				{ text: 'plans.', startSeconds: 10.92, endSeconds: 11.08 },
				{ text: 'Pro', startSeconds: 12.88, endSeconds: 13.3 },
				{ text: 'is', startSeconds: 13.3, endSeconds: 13.4 }
			]);

			const { pauses } = detectPauseCandidates({
				quietRanges: [{ start: 11.08, end: 12.88 }],
				wordRanges: words.map((word) => ({ start: word.startSeconds, end: word.endSeconds })),
				spans: [{ start: 8, end: 15 }],
				settings: { minSilenceMs: 500, paddingStartMs: 0, paddingEndMs: 0 }
			});
			expect(pauses).toEqual([{ start: 11.08, end: 12.88 }]);
		});

		it('gives the words beside a pause all of their sound, so a cut leaves none of it behind', () => {
			// Whisper on a 203 s recording: the voice starts again at 12.36 s and at 16.52 s, and the
			// first word is timed 0.24 s and 0.18 s later. Cutting from there left "S…" in the video.
			const words = fitWordsToSpeech(
				[
					{ text: 'you.', startSeconds: 10.3, endSeconds: 10.5 },
					{ text: 'So', startSeconds: 12.6, endSeconds: 12.9 },
					{ text: 'plans.', startSeconds: 14.2, endSeconds: 14.6 },
					{ text: "Let's", startSeconds: 16.7, endSeconds: 17 }
				],
				[
					{ start: 3.7, end: 10.54 },
					{ start: 12.36, end: 14.72 },
					{ start: 16.52, end: 24.38 }
				]
			);
			expect(words).toEqual([
				{ text: 'you.', startSeconds: 10.3, endSeconds: 10.54 },
				{ text: 'So', startSeconds: 12.36, endSeconds: 12.9 },
				{ text: 'plans.', startSeconds: 14.2, endSeconds: 14.72 },
				{ text: "Let's", startSeconds: 16.52, endSeconds: 17 }
			]);
		});

		it('leaves words alone where the signal heard nothing, or speech they are too far from', () => {
			const words = [
				{ text: 'softly', startSeconds: 1, endSeconds: 2.5 },
				{ text: 'later', startSeconds: 5, endSeconds: 5.2 }
			];
			expect(fitWordsToSpeech(words, [{ start: 3.8, end: 6 }])).toEqual(words);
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
});
