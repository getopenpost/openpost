import { expect, it } from 'vitest';
import { joinTranscriptWords } from '../transcript-text';
import { resolveWhisperWordTimings, type RawWhisperWord } from './whisper-word-timings';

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
