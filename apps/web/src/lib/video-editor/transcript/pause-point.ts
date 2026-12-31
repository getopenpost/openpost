/*
 * Where a pause goes between two words. People and agents name a moment roughly; a pause has to
 * land in the gap between words, and on an existing cut in that gap when there is one, because
 * that is where the recording can run on by itself. Pure.
 */
import type { TranscriptSourceWord } from './source-transcript-model';

/** A cut this close to a word still counts as beside it: word times drift by about this much. */
const DRIFT_SECONDS = 0.1;

export interface PausePoint {
	frame: number;
	/** The words on both sides, when the pause sits in speech. */
	after?: TranscriptSourceWord;
	before?: TranscriptSourceWord;
}

function isWord(at: number | TranscriptSourceWord): at is TranscriptSourceWord {
	return typeof at === 'object';
}

export function pausePoint(input: {
	/** Words in timeline order. */
	words: readonly TranscriptSourceWord[];
	/** Frames where one clip ends or starts. */
	cuts: readonly number[];
	/** The moment meant, or the word it follows. */
	at: number | TranscriptSourceWord;
	fps: number;
}): PausePoint {
	const { words, at, fps } = input;
	const middle = (word: TranscriptSourceWord) =>
		(word.timelineStartFrame + word.timelineEndFrame) / 2;
	const index = isWord(at)
		? words.findIndex((word) => word.id === at.id)
		: words.findLastIndex((word) => middle(word) < at);
	const after = words[index];
	const before = words[index + 1];
	if (!after && !before) return { frame: isWord(at) ? 0 : Math.max(0, Math.round(at)) };
	const start = after?.timelineEndFrame ?? 0;
	const stop = Math.max(start, before?.timelineStartFrame ?? start);
	const besideWord = before ? (start + stop) / 2 : start;
	const wanted = isWord(at) ? besideWord : Math.min(stop, Math.max(start, at));
	const drift = Math.round(DRIFT_SECONDS * fps);
	const cut = input.cuts
		.filter((frame) => frame >= start - drift && frame <= stop + drift && frame > 0)
		.toSorted((left, right) => Math.abs(left - wanted) - Math.abs(right - wanted))[0];
	return {
		frame: Math.round(cut ?? wanted),
		...(after && { after }),
		...(before && { before })
	};
}
