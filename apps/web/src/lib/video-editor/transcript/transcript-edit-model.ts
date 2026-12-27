import type { TranscriptSourceWord } from './speech-cleanup';
import type { SourceRange } from '../timeline/actions/range-removal';

/** Ranges of the source file to cut, by the clip that plays them. */
export interface TranscriptCuts {
	[sourceItemId: string]: SourceRange[];
}

/**
 * Source ranges to cut for the selected words, per clip. Neighbouring selected words go as one
 * range with the pause between them; a word that stays ends the range, so nothing said between
 * two separate selections is lost.
 *
 * @param words every word of the selected clips, in the order they are spoken
 */
export function buildTranscriptSelectionRanges(
	selected: readonly TranscriptSourceWord[],
	words: readonly TranscriptSourceWord[]
): TranscriptCuts {
	const chosen = new Set(selected.map((word) => word.id));
	const ranges: TranscriptCuts = {};
	const open = new Map<string, SourceRange>();
	for (const word of words) {
		if (!word.sourceItemId) continue;
		if (!chosen.has(word.id)) {
			open.delete(word.sourceItemId);
			continue;
		}
		const range = open.get(word.sourceItemId);
		if (range) {
			range.start = Math.min(range.start, word.start);
			range.end = Math.max(range.end, word.end);
			continue;
		}
		const started = { start: word.start, end: word.end };
		open.set(word.sourceItemId, started);
		(ranges[word.sourceItemId] ??= []).push(started);
	}
	return ranges;
}
