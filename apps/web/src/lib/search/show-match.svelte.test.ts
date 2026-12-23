import { expect, it } from 'vitest';
import { findText, matchedPhrase, showMatch } from './show-match.ts';

const excerpt = [
	{ text: '…a second ', match: false },
	{ text: 'glaze', match: true },
	{ text: ' for cups', match: false }
];

it('finds the mention that was searched for, not the first one', () => {
	const root = document.createElement('div');
	root.innerHTML = '<p>One glaze here. Then a second glaze for cups.</p>';
	document.body.append(root);
	const phrase = matchedPhrase({ excerpt });
	const range = findText(root, phrase!.words, phrase!.around);
	if (!(range instanceof Range)) throw new Error('the match is a range of text');
	expect(range.toString()).toBe('glaze');
	expect(range.startOffset).toBe('One glaze here. Then a second '.length);
	root.remove();
});

it('brings a match far down the page into view and marks it until the next key', async () => {
	const main = document.createElement('main');
	main.id = 'main-content';
	main.innerHTML = '<div style="height: 4000px"></div>';
	document.body.append(main);
	showMatch({ excerpt });
	// The page shows its text later than the search opened it.
	await new Promise((resolve) => setTimeout(resolve, 150));
	const line = document.createElement('p');
	line.textContent = 'a second glaze for cups';
	main.append(line);
	await expect.poll(() => CSS.highlights.has('search-match')).toBe(true);
	const { top } = line.getBoundingClientRect();
	expect(top).toBeGreaterThan(0);
	expect(top).toBeLessThan(innerHeight);
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
	expect(CSS.highlights.has('search-match')).toBe(false);
	main.remove();
});
