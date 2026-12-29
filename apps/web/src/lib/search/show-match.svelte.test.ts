import { expect, it } from 'vitest';
import { findText, matchedPhrase, showMatch } from './show-match.ts';

const excerpt = [
	{ text: '…a second ', match: false },
	{ text: 'glaze', match: true },
	{ text: ' for cups', match: false }
];

it('ignores hidden fields and uses the surrounding words to choose a textarea', () => {
	const root = document.createElement('div');
	root.innerHTML =
		'<div inert><textarea>a second glaze for cups</textarea></div><textarea>one glaze</textarea><textarea>a second glaze for cups</textarea>';
	document.body.append(root);
	try {
		expect(findText(root, 'glaze', 'a second glaze for cups')).toBe(root.lastElementChild);
	} finally {
		root.remove();
	}
});

it('resolves repeated mentions when a line wraps inside the surrounding phrase', () => {
	const root = document.createElement('div');
	root.textContent = 'One glaze here. Then a\n  second glaze for cups.';
	document.body.append(root);
	try {
		const match = findText(root, 'glaze', 'a second glaze for cups');
		expect(match instanceof Range && match.startOffset).toBe(root.textContent.lastIndexOf('glaze'));
	} finally {
		root.remove();
	}
});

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
