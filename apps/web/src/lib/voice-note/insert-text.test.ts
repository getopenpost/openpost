import { describe, expect, it } from 'vitest';
import { placeSpoken } from './insert-text.ts';

function placed(text: string, spoken: string, start: number, end = start) {
	const { inserted, spoken: range } = placeSpoken(text, spoken, { start, end });
	const next = text.slice(0, start) + inserted + text.slice(end);
	return { next, selected: next.slice(range.start, range.end) };
}

describe('placeSpoken', () => {
	it('keeps spoken words apart from the words around them', () => {
		expect(placed('Kilnis hot.', 'number two', 4)).toEqual({
			next: 'Kiln number two is hot.',
			selected: 'number two'
		});
	});

	it('adds no space at the start, after a line break or before punctuation', () => {
		expect(placed('', 'Hello', 0).next).toBe('Hello');
		expect(placed('One\n', 'Two', 4).next).toBe('One\nTwo');
		expect(placed('One.', 'two', 3).next).toBe('One two.');
	});

	it('replaces the selected words, so saying it again takes their place', () => {
		const first = placed('Note: end', 'first try', 6);
		const start = first.next.indexOf('first try');
		expect(placed(first.next, 'second try', start, start + 'first try'.length)).toEqual({
			next: 'Note: second try end',
			selected: 'second try'
		});
	});
});
