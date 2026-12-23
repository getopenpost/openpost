import { describe, expect, it } from 'vitest';
import { likeliestLanguage } from './spoken-language';

const TOKENS = { '<|en|>': 1, '<|pt|>': 2, '<|gl|>': 3 };

describe('likeliestLanguage', () => {
	it('takes the language the model is sure about, whatever the browser speaks', () => {
		expect(likeliestLanguage([99, 1, 9, 2], TOKENS, ['en-US'])).toBe('pt');
	});

	it('prefers a language the person reads when the model is guessing', () => {
		expect(likeliestLanguage([0, 1, 4, 4.1], TOKENS, ['pt-PT', 'en'])).toBe('pt');
	});

	it('keeps the best guess when none of them is the person’s', () => {
		expect(likeliestLanguage([0, 1, 4, 4.1], TOKENS, ['ja'])).toBe('gl');
	});
});
