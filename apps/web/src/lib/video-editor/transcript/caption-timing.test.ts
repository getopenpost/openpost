import { describe, expect, it } from 'vitest';
import { createActiveWordLookup } from './active-word';
import { joinTranscriptWords } from './engine/transcript-text';
import { resolveWhisperWordTimings, type RawWhisperWord } from './engine/lib/whisper-word-timings';

describe('active transcript word', () => {
	it('highlights the first authored word at overlaps and clears gaps and end boundaries', () => {
		const early = { startFrame: 3, endFrame: 10 };
		const overlapping = { startFrame: 8, endFrame: 13 };
		const late = { startFrame: 16, endFrame: 20 };
		const frames = [2, 3, 7, 8, 10, 13, 16, 20];
		const sorted = createActiveWordLookup([early, overlapping, late]);
		const unsorted = createActiveWordLookup([overlapping, early, late]);
		expect(frames.map(sorted)).toEqual([-1, 0, 0, 0, 1, -1, 2, -1]);
		expect(frames.map(unsorted)).toEqual([-1, 1, 1, 0, 0, -1, 2, -1]);
		expect(createActiveWordLookup([])(10)).toBe(-1);
	});
});

describe('Whisper word timing', () => {
	// Recorded from the Whisper worker on talk-1080p.mp4 (transformers.js word timestamps).
	const RECORDED: RawWhisperWord[] = [
		{ text: ' Hi', timestamp: [0.34, 0.82] },
		{ text: ' everyone,', timestamp: [0.82, 1.24] },
		{ text: ' um,', timestamp: [1.46, 1.78] },
		{ text: ' you', timestamp: [26.42, 26.66] }
	];

	it('stores Whisper words without their leading space and in media time', () => {
		const words = resolveWhisperWordTimings(RECORDED, 120, 140);

		expect(words.map((word) => word.text)).toEqual(['Hi', 'everyone,', 'um,', 'you']);
		expect(words[0]).toMatchObject({ start: 120.34, end: 120.82 });
		expect(joinTranscriptWords(words.map((word) => word.text))).toBe('Hi everyone, um, you');
	});
});
