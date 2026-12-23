/**
 * Ranks a palette row against the search text. The label counts most: a label
 * that starts with the search, then one with a word that does, then one that
 * contains it. Keywords and context only count as whole-text or word-start
 * matches, and a loose letter-by-letter match on the label ranks last, so
 * "split" lists "Split at playhead" before anything that merely contains
 * its letters.
 */
import { computeCommandScore } from 'bits-ui';

export function normalize(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase()
		.trim();
}

function startsAWord(text: string, search: string): boolean {
	return text.split(/[\s\-_/.,:·–—()]+/u).some((word) => word.startsWith(search));
}

/** `terms[0]` is the label; the rest are keywords and context. 0 hides the row. */
export function paletteScore(search: string, terms: readonly string[]): number {
	const query = normalize(search);
	if (!query) return 1;
	const [label = '', ...others] = terms.map(normalize);
	if (label.startsWith(query)) return 1;
	if (startsAWord(label, query)) return 0.9;
	if (label.includes(query)) return 0.8;
	if (others.some((term) => term.startsWith(query) || startsAWord(term, query))) return 0.6;
	if (query.length >= 3 && others.some((term) => term.includes(query))) return 0.5;
	const loose = computeCommandScore(label, query);
	return loose * 0.4;
}
