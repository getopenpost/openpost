import { describe, expect, it } from 'vitest';
import { pausePoint } from './pause-point';
import type { TranscriptSourceWord } from './source-transcript-model';

const word = (number: number, from: number, to: number): TranscriptSourceWord => ({
	id: `w${number}`,
	mediaId: 'talk',
	number,
	sourceItemId: 'clip',
	text: `word${number}`,
	start: from / 30,
	end: to / 30,
	timelineStartFrame: from,
	timelineEndFrame: to
});
const words = [word(1, 0, 10), word(2, 10, 30), word(3, 60, 80)];
const point = (at: number | TranscriptSourceWord, cuts: number[] = []) => {
	const { frame, after, before } = pausePoint({ words, cuts, at, fps: 30 });
	return [after?.number, frame, before?.number];
};

describe('pausePoint', () => {
	it('uses the cut between two words, or the middle of their gap', () => {
		expect(point(words[1]!)).toEqual([2, 45, 3]);
		expect(point(words[1]!, [0, 32, 80])).toEqual([2, 32, 3]);
	});

	it('moves a time inside a word to its nearer side', () => {
		expect(point(14)).toEqual([1, 10, 2]);
		expect(point(26)).toEqual([2, 30, 3]);
	});

	it('keeps a time in a gap, unless a cut is there', () => {
		expect(point(55)).toEqual([2, 55, 3]);
		expect(point(55, [40])).toEqual([2, 40, 3]);
	});

	it('goes after the last word and works without any', () => {
		expect(point(words[2]!, [82])).toEqual([3, 82, undefined]);
		expect(pausePoint({ words: [], cuts: [], at: 12.4, fps: 30 })).toEqual({ frame: 12 });
	});
});
