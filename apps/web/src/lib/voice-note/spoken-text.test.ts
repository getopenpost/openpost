import { describe, expect, it } from 'vitest';
import { spokenText } from './spoken-text.ts';

/** Words of a third of a second each. A number is a silence, in seconds. */
function said(...parts: (string | number)[]) {
	let at = 0;
	const words: { text: string; start: number; end: number }[] = [];
	for (const part of parts) {
		const silence = Number(part);
		if (!Number.isNaN(silence)) {
			at += silence;
			continue;
		}
		for (const text of String(part).split(' ')) {
			words.push({ text, start: at, end: at + 0.3 });
			at += 0.35;
		}
	}
	return words;
}

describe('spokenText', () => {
	it('takes hesitations out of English and keeps the sentence whole', () => {
		expect(spokenText(said('Um, we shipped the, uh, new kiln, erm. It is, like, hot.'), 'en')).toBe(
			'We shipped the, new kiln. It is, like, hot.'
		);
	});

	it('keeps Portuguese words that are hesitations elsewhere', () => {
		expect(spokenText(said('Hum, tenho um forno em casa, ahn, e um torno.'), 'pt')).toBe(
			'Tenho um forno em casa, e um torno.'
		);
	});

	it('keeps German words that are hesitations elsewhere', () => {
		expect(spokenText(said('Ähm, er kommt um acht, äh, vielleicht.'), 'de')).toBe(
			'Er kommt um acht, vielleicht.'
		);
	});

	it('joins languages without spaces and drops their hesitations', () => {
		expect(spokenText(said('えーと 新しい 窯 です'), 'ja')).toBe('新しい窯です');
	});

	it('starts a paragraph after a long pause and not after a breath', () => {
		expect(spokenText(said('First idea.', 0.8, 'Still first.', 2, 'Second idea.'), 'en')).toBe(
			'First idea. Still first.\n\nSecond idea.'
		);
	});

	it('still hears the pause when someone hesitates inside it', () => {
		expect(spokenText(said('First idea.', 0.9, 'Um,', 0.9, 'second idea.'), 'en')).toBe(
			'First idea.\n\nSecond idea.'
		);
	});

	it('finds the pause in the sound when a word is stretched over it', () => {
		// Timings Whisper gave for a recording that is silent from 3.48 to 6.34.
		const words = [
			{ text: 'the', start: 2.92, end: 3.28 },
			{ text: 'workshop', start: 3.28, end: 5.98 },
			{ text: 'Um,', start: 6.54, end: 6.84 },
			{ text: 'tomorrow', start: 7.14, end: 7.44 }
		];
		const quiet = [{ start: 3.48, end: 6.34 }];
		expect(spokenText(words, 'en', quiet)).toBe('the workshop\n\ntomorrow');
		const last = [
			{ text: 'the', start: 3.1, end: 3.4 },
			{ text: 'plates', start: 5.6, end: 6.1 }
		];
		expect(spokenText(last, 'en', quiet)).toBe('the plates');
		const pastTheEnd = [last[0], { text: 'plates', start: 5.6, end: 9 }];
		expect(spokenText(pastTheEnd, 'en', [{ start: 3.48, end: Infinity }])).toBe('the plates');
		// A gap the sound knows nothing about is a wrong timing.
		expect(spokenText(last, 'en', [])).toBe('the plates');
		const late = [
			{ text: 'workshop.', start: 3, end: 3.5 },
			{ text: 'Tomorrow', start: 3.5, end: 7 }
		];
		expect(spokenText(late, 'en', quiet)).toBe('workshop.\n\nTomorrow');
	});

	it('takes humming out in a language it has no list for, and nothing else', () => {
		expect(spokenText(said('Hmm, um dois três'), 'gl')).toBe('Um dois três');
	});

	it('drops notes about sounds and finds nothing in silence', () => {
		expect(spokenText(said('[BLANK_AUDIO]'), 'en')).toBe('');
		expect(spokenText(said('(upbeat music) Good morning.'), 'en')).toBe('Good morning.');
	});
});
