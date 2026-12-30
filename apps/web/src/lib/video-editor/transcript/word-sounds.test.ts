import { describe, expect, it } from 'vitest';
import { wordsOnSounds } from './word-sounds';

const word = (text: string, startSeconds: number, endSeconds: number) => ({
	text,
	startSeconds,
	endSeconds
});
const times = (words: ReturnType<typeof word>[]) =>
	words.map(({ text, startSeconds, endSeconds }) => [
		text,
		Math.round(startSeconds * 100) / 100,
		Math.round(endSeconds * 100) / 100
	]);

describe('words on the sounds of a recording', () => {
	it('moves a word out of the silence it was written into, before or after its sound', () => {
		// From a real recording: "mundo." is said before 71.76 and "Se" after 74.02.
		const words = [
			word('do', 71.4, 71.6),
			word('mundo.', 71.9, 72.22),
			word('Se', 73.5, 73.82),
			word('tentássemos', 74.3, 74.8)
		];
		const sounds = [
			{ start: 71.4, end: 71.76 },
			{ start: 74.02, end: 74.8 }
		];
		expect(times(wordsOnSounds(words, sounds))).toEqual([
			['do', 71.4, 71.6],
			['mundo.', 71.6, 71.76],
			['Se', 74.02, 74.3],
			['tentássemos', 74.3, 74.8]
		]);
	});

	it('gives a word a fair part of a sound its neighbour was written over', () => {
		const words = [word('O', 49.44, 49.6), word('objetivo', 49.6, 50)];
		expect(times(wordsOnSounds(words, [{ start: 49.76, end: 50 }]))).toEqual([
			['O', 49.76, 49.84],
			['objetivo', 49.84, 50]
		]);
	});

	it('takes the silence off both ends, and gives a word all of its own sound', () => {
		const words = [word('isto', 1, 1.6), word('tudo.', 1.6, 2.4), word('Para', 3.1, 3.5)];
		const sounds = [
			{ start: 1.1, end: 1.9 },
			{ start: 2.95, end: 3.5 }
		];
		expect(times(wordsOnSounds(words, sounds))).toEqual([
			['isto', 1.1, 1.6],
			['tudo.', 1.6, 1.9],
			['Para', 2.95, 3.5]
		]);
	});

	it('leaves a word alone when nothing is heard near it, and keeps every word in order', () => {
		const words = [word('softly', 5, 5.4), word('said', 9, 9.2), word('here', 9.2, 9.5)];
		const placed = wordsOnSounds(words, [{ start: 9.3, end: 9.6 }]);
		expect(placed[0]).toBe(words[0]);
		expect(placed.map(({ text }) => text)).toEqual(['softly', 'said', 'here']);
		for (const [index, { startSeconds, endSeconds }] of placed.entries()) {
			expect(endSeconds).toBeGreaterThan(startSeconds);
			if (index > 0) expect(startSeconds).toBeGreaterThanOrEqual(placed[index - 1]!.endSeconds);
		}
	});
});
