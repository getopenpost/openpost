import type { TranscriptSourceWord } from './speech-cleanup';
import type { SourceRange } from '../timeline/actions/range-removal';
import { WORD_COVERAGE_PADDING_SECONDS } from './speech-coverage';

/** Ranges of the source file to cut, by the clip that plays them. */
export interface TranscriptCuts {
	[sourceItemId: string]: SourceRange[];
}

/**
 * Source ranges to cut for the selected words, per clip. Neighbouring selected words go as one
 * range with the pause between them; a word that stays ends the range, so nothing said between
 * two separate selections is lost. A short gap without words goes too only where the selection
 * meets an earlier cut. The original lead-in and tail stay.
 *
 * @param words every word of the selected clips, in the order they are spoken
 * @param edges source times of clip edges that touch an earlier cut
 */
export function buildTranscriptSelectionRanges(
	selected: readonly TranscriptSourceWord[],
	words: readonly TranscriptSourceWord[],
	edges: ReadonlyMap<string, Partial<SourceRange>>
): TranscriptCuts {
	const chosen = new Set(selected.map((word) => word.id));
	const ranges: TranscriptCuts = {};
	const open = new Map<string, SourceRange>();
	const kept: TranscriptSourceWord[] = [];
	for (const word of words) {
		if (!word.sourceItemId) continue;
		if (!chosen.has(word.id)) {
			kept.push(word);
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
	for (const [clip, cuts] of Object.entries(ranges)) {
		const span = edges.get(clip);
		if (!span) continue;
		const staysIn = (start: number, end: number) =>
			end - start > WORD_COVERAGE_PADDING_SECONDS ||
			kept.some((word) => word.sourceItemId === clip && word.end > start && word.start < end);
		for (const cut of cuts) {
			if (span.start !== undefined && !staysIn(span.start, cut.start)) {
				cut.start = Math.min(cut.start, span.start);
			}
			if (span.end !== undefined && !staysIn(cut.end, span.end)) {
				cut.end = Math.max(cut.end, span.end);
			}
		}
	}
	return ranges;
}
