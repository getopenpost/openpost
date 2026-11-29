import { describe, expect, it } from 'vitest';
import { paletteScore } from './palette-score';

const rank = (search: string, rows: string[][]) =>
	rows
		.map((terms) => ({ label: terms[0], score: paletteScore(search, terms) }))
		.filter((row) => row.score > 0)
		.sort((a, b) => b.score - a.score)
		.map((row) => row.label);

describe('paletteScore', () => {
	it('ranks label prefix, then word start, then keyword matches, and drops stray letters', () => {
		expect(
			rank('split', [
				['Duplicate', 'Video Editor', 'clip.duplicate'],
				['Auto-split at scene changes'],
				['Split at playhead'],
				['Delete selected items', 'split view'],
				['Settings']
			])
		).toEqual(['Split at playhead', 'Auto-split at scene changes', 'Delete selected items']);
	});

	it('ignores case and accents and keeps every row for an empty search', () => {
		expect(paletteScore('regl', ['Réglages'])).toBe(1);
		expect(paletteScore('  ', ['Anything'])).toBe(1);
	});

	it('still finds a label by its letters when nothing else matches', () => {
		expect(paletteScore('stngs', ['Settings'])).toBeGreaterThan(0);
	});
});
