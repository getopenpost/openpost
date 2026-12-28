/*
 * How an agent reads and names spoken words: every word carries its number in the recording's
 * transcript. A cut takes words away and never renumbers the rest, so numbers read before a cut
 * still mean the same words after it. Pure: callers pass the words that are on the timeline.
 */
import type { TranscriptSourceWord } from './source-transcript-model';

const LINE_WORDS = 14;
/** A rest this long starts a new line, so the times beside it show the pause. */
const LINE_PAUSE_SECONDS = 0.6;
const JOIN_WORDS = 3;
const SENTENCE_END = /[.!?…。！？]["'”’»)\]]*$/u;
const WORD_NUMBERS = /^(?:(.+?)\s*:\s*)?(\d+(?:\s*[-–]\s*\d+)?(?:[\s,]+\d+(?:\s*[-–]\s*\d+)?)*)$/u;

export type RecordingName = (mediaId: string) => string;

function numbered(words: readonly TranscriptSourceWord[]): string {
	return words.map((word) => `${word.number}:${word.text}`).join(' ');
}

function severalRecordings(words: readonly TranscriptSourceWord[]): boolean {
	return words.some((word) => word.mediaId !== words[0]?.mediaId);
}

/**
 * The words as lines such as `15.4-20.6 | 36:The 37:pro 38:plan`, with timeline seconds. With
 * several recordings on the timeline each line also names its file.
 */
export function transcriptLines(
	words: readonly TranscriptSourceWord[],
	fps: number,
	nameOf: RecordingName,
	named = severalRecordings(words)
): string[] {
	const lines: string[] = [];
	let line: TranscriptSourceWord[] = [];
	const close = () => {
		const [first] = line;
		const last = line.at(-1);
		if (!first || !last) return;
		const time = [first.timelineStartFrame, last.timelineEndFrame]
			.map((frame) => (frame / fps).toFixed(1))
			.join('-');
		lines.push(`${time} | ${named ? `${nameOf(first.mediaId)}: ` : ''}${numbered(line)}`);
		line = [];
	};
	for (const word of words) {
		const last = line.at(-1);
		if (
			last &&
			(last.mediaId !== word.mediaId ||
				line.length >= LINE_WORDS ||
				SENTENCE_END.test(last.text) ||
				word.timelineStartFrame - last.timelineEndFrame >= LINE_PAUSE_SECONDS * fps)
		)
			close();
		line.push(word);
	}
	close();
	return lines;
}

/** Where words are missing between neighbours, as the words on each side of the cut. */
export function transcriptJoins(
	words: readonly TranscriptSourceWord[],
	fps: number
): Map<string, string> {
	const joins = new Map<string, string>();
	for (let index = 1; index < words.length; index += 1) {
		const left = words[index - 1]!;
		const right = words[index]!;
		if (left.mediaId !== right.mediaId || right.number === left.number + 1) continue;
		joins.set(
			`${left.mediaId}:${left.number}:${right.number}`,
			`${(right.timelineStartFrame / fps).toFixed(1)} | ${numbered(words.slice(Math.max(0, index - JOIN_WORDS), index))} | ${numbered(words.slice(index, index + JOIN_WORDS))}`
		);
	}
	return joins;
}

/** Words of a recording that a correction replaced: a new word count moves the numbers after it. */
export interface Renumbering {
	mediaId: string;
	/** Number of the last corrected word, before and after the correction. */
	from: number;
	to: number;
}

/** Whether a word is in a range of numbers from before the corrections. */
function inRange(
	word: TranscriptSourceWord,
	range: { from: number; to: number },
	corrections: readonly Renumbering[]
): boolean {
	let { from, to } = range;
	for (const correction of corrections) {
		if (correction.mediaId !== word.mediaId) continue;
		const moved = correction.to - correction.from;
		from = from > correction.from ? from + moved : Math.min(from, correction.to);
		// The last corrected word stands for everything that replaced it.
		to = to >= correction.from ? to + moved : Math.min(to, correction.to);
	}
	return word.number >= from && word.number <= to;
}

export type NumberedWords =
	| { ok: true; words: TranscriptSourceWord[] }
	| { ok: false; message: string };

/**
 * The timeline words a choice such as `20-24, 31` names, or `take2.mp4: 20-24` when several
 * recordings are on the timeline. The numbers are those from before `corrections`.
 */
export function wordsByNumber(
	words: readonly TranscriptSourceWord[],
	choice: string,
	nameOf: RecordingName,
	corrections: readonly Renumbering[] = []
): NumberedWords {
	const match = WORD_NUMBERS.exec(choice.trim());
	if (!match)
		return {
			ok: false,
			message: `"${choice}" is not a list of word numbers. Write them like "20-24, 31".`
		};
	const [, file, list] = match;
	const ranges = [...list!.matchAll(/(\d+)(?:\s*[-–]\s*(\d+))?/gu)].map(([, from, to]) => ({
		from: Number(from),
		to: Number(to ?? from)
	}));
	const backwards = ranges.find(({ from, to }) => to < from);
	if (backwards) return { ok: false, message: `${backwards.from}-${backwards.to} runs backwards.` };
	const recordings = [...new Set(words.map((word) => word.mediaId))];
	const chosen = file
		? recordings.filter((id) => [id, nameOf(id), nameOf(id).split('/').at(-1)].includes(file))
		: recordings;
	const names = recordings.map(nameOf).join(', ');
	if (file && chosen.length === 0)
		return { ok: false, message: `"${file}" has no words on the timeline. These have: ${names}.` };
	if (chosen.length > 1)
		return {
			ok: false,
			message: `Several recordings have these numbers. Put the file first, like "${nameOf(chosen[0]!)}: ${list}". On the timeline: ${names}.`
		};
	const named = words.filter(
		(word) =>
			word.mediaId === chosen[0] && ranges.some((range) => inRange(word, range, corrections))
	);
	const missing = ranges.filter(
		(range) => !named.some((word) => inRange(word, range, corrections))
	);
	if (missing.length > 0)
		return {
			ok: false,
			message: `No word on the timeline has number ${missing.map(({ from, to }) => (from === to ? from : `${from}-${to}`)).join(', ')}. It may be cut already.`
		};
	return { ok: true, words: named };
}
