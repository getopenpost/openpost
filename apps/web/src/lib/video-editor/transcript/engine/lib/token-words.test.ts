import { expect, it } from 'vitest';
import { tokenWords } from './token-words';

it('ends a word with its last sound, not with the full stop after a pause', () => {
	expect(
		tokenWords([
			{ text: ' com', start: 1, end: 1.24 },
			{ text: ' is', start: 1.28, end: 1.44 },
			{ text: 'so', start: 1.44, end: 1.6 },
			{ text: '.', start: 4.4, end: 4.48 },
			{ text: ' Por', start: 4.6, end: 4.8 }
		])
	).toEqual([
		{ text: 'com', start: 1, end: 1.24 },
		{ text: 'isso.', start: 1.28, end: 1.6 },
		{ text: 'Por', start: 4.6, end: 4.8 }
	]);
});

it('never lets a word run into the next one, and drops empty pieces', () => {
	expect(
		tokenWords([
			{ text: ' a', start: 0, end: 0.32 },
			{ text: ' rede', start: 0.24, end: 0.5 },
			{ text: ' ', start: 0.6, end: 0.7 }
		])
	).toEqual([
		{ text: 'a', start: 0, end: 0.24 },
		{ text: 'rede', start: 0.24, end: 0.5 }
	]);
});
