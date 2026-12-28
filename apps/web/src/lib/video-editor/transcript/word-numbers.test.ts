import { describe, expect, it } from 'vitest';
import type { TranscriptSourceWord } from './source-transcript-model';
import { transcriptJoins, transcriptLines, wordsByNumber } from './word-numbers';

const FPS = 10;

/** Words of one recording, half a second each, from their numbers and text. */
function words(text: string, mediaId = 'a', from = 0): TranscriptSourceWord[] {
	return text.split(' ').map((entry, index) => {
		const [number, word] = entry.split(':');
		const start = from + index * 5;
		return {
			id: `${mediaId}-${number}`,
			text: word!,
			number: Number(number),
			mediaId,
			sourceItemId: 'clip',
			start: start / FPS,
			end: (start + 5) / FPS,
			timelineStartFrame: start,
			timelineEndFrame: start + 5
		};
	});
}
const nameOf = (mediaId: string) => `footage/${mediaId}.mp4`;

describe('reading words by number', () => {
	it('starts a line after a sentence, a pause and fourteen words, with timeline seconds', () => {
		const spoken = [
			...words('1:Hello 2:there. 3:The 4:plan'),
			...words('5:costs 6:nine', 'a', 30),
			...words(Array.from({ length: 15 }, (_, index) => `${index + 7}:w`).join(' '), 'a', 40)
		];
		expect(transcriptLines(spoken, FPS, nameOf)).toEqual([
			'0.0-1.0 | 1:Hello 2:there.',
			'1.0-2.0 | 3:The 4:plan',
			'3.0-10.0 | 5:costs 6:nine 7:w 8:w 9:w 10:w 11:w 12:w 13:w 14:w 15:w 16:w 17:w 18:w',
			'10.0-11.5 | 19:w 20:w 21:w'
		]);
	});

	it('names the file when the timeline has several', () => {
		expect(transcriptLines([...words('1:One'), ...words('1:Two', 'b', 5)], FPS, nameOf)).toEqual([
			'0.0-0.5 | footage/a.mp4: 1:One',
			'0.5-1.0 | footage/b.mp4: 1:Two'
		]);
	});

	it('shows the words that meet where some are missing', () => {
		expect([...transcriptJoins(words('1:So 2:the 3:plan 9:costs 10:nine'), FPS).values()]).toEqual([
			'1.5 | 1:So 2:the 3:plan | 9:costs 10:nine'
		]);
	});
});

describe('naming words by number', () => {
	const chosen = (spoken: TranscriptSourceWord[], choice: string) => {
		const result = wordsByNumber(spoken, choice, nameOf);
		return result.ok ? result.words.map((word) => `${word.mediaId}${word.number}`) : result.message;
	};

	it('reads single numbers and ranges, also over words that are gone', () => {
		const spoken = words('1:a 2:b 3:c 7:d 8:e');
		expect(chosen(spoken, '1, 3-7')).toEqual(['a1', 'a3', 'a7']);
		expect(chosen(spoken, '2 – 3 8')).toEqual(['a2', 'a3', 'a8']);
	});

	it('takes the file name first when several recordings are on the timeline', () => {
		const spoken = [...words('1:a 2:b'), ...words('1:c 2:d', 'b', 10)];
		expect(chosen(spoken, 'b.mp4: 1-2')).toEqual(['b1', 'b2']);
		expect(chosen(spoken, 'footage/a.mp4: 2')).toEqual(['a2']);
		expect(chosen(spoken, '1')).toMatch(/Put the file first, like "footage\/a\.mp4: 1"/);
		expect(chosen(spoken, 'c.mp4: 1')).toMatch(/"c\.mp4" has no words/);
	});

	it('explains numbers it cannot use', () => {
		const spoken = words('1:a 2:b');
		expect(chosen(spoken, 'the plan')).toMatch(/not a list of word numbers/);
		expect(chosen(spoken, '2-1')).toMatch(/runs backwards/);
		expect(chosen(spoken, '1, 5-6')).toMatch(/has number 5-6\. It may be cut already/);
	});
});
