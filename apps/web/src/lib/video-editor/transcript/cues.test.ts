import { expect, it } from 'vitest';
import { buildCuesFromWords } from './cues';

it('starts a new caption after a silence, so an answer does not show under the question', () => {
	const words = [
		{ text: 'Ready?', startSeconds: 0, endSeconds: 0.4 },
		{ text: 'Yes,', startSeconds: 1.4, endSeconds: 1.7 },
		{ text: 'always.', startSeconds: 1.9, endSeconds: 2.4 }
	];
	const cues = buildCuesFromWords(words, { fps: 30 });
	expect(cues.map(({ text, startFrame, endFrame }) => [text, startFrame, endFrame])).toEqual([
		['Ready?', 0, 12],
		['Yes, always.', 42, 72]
	]);
});
