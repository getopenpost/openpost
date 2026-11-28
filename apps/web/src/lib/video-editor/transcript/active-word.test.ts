import { describe, expect, it } from 'vitest';
import { createActiveWordLookup } from './active-word';

function seeded(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) % 2147483648;
		return state / 2147483648;
	};
}

function linear(words: Array<{ startFrame: number; endFrame: number }>, frame: number) {
	return words.findIndex((word) => frame >= word.startFrame && frame < word.endFrame);
}

describe('createActiveWordLookup', () => {
	it('finds the same word as a linear scan for gaps, overlaps and unsorted documents', () => {
		const random = seeded(7);
		for (let trial = 0; trial < 50; trial++) {
			const words = [];
			let cursor = 0;
			for (let index = 0; index < 40; index++) {
				cursor += Math.floor(random() * 6) - 1;
				const startFrame = Math.max(0, cursor);
				words.push({ startFrame, endFrame: startFrame + Math.floor(random() * 8) });
			}
			if (trial % 5 === 0) words.reverse();
			const lookup = createActiveWordLookup(words);
			for (let frame = -2; frame < cursor + 12; frame++) {
				expect(lookup(frame)).toBe(linear(words, frame));
			}
		}
	});

	it('returns -1 for an empty transcript', () => {
		expect(createActiveWordLookup([])(10)).toBe(-1);
	});
});
