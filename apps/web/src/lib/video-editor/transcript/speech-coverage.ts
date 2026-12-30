/**
 * Audio evidence for transcript-driven edits. A gap between transcribed words is only a pause
 * when the audio is quiet there too: a model that misses words would otherwise turn real speech
 * into a "silent section" that one click deletes. The same comparison measures how much
 * detected speech a transcript has no words for.
 */
import type { SourceRange } from '../timeline/source-range';
import {
	intersectSourceRanges,
	mergeSourceRanges,
	subtractSourceRanges,
	totalSeconds
} from './source-transcript-model';

/** Word timestamps are approximate; speech this close to a word counts as covered. */
export const WORD_COVERAGE_PADDING_SECONDS = 0.5;
/** Shorter stretches of uncovered speech are breaths, clicks or timestamp drift. */
const MIN_UNCOVERED_SPEECH_SECONDS = 1;
/** Coverage is incomplete when this share of the speech, and at least two seconds, has no words. */
const INCOMPLETE_SHARE = 0.1;
const INCOMPLETE_MIN_SECONDS = 2;

/** A word may reach this far past its sound before its timing is corrected. */
const WORD_TIMING_SLACK_SECONDS = 0.3;

export interface TranscriptCoverage {
	/** Seconds of detected speech in the transcribed window. */
	speechSeconds: number;
	/** Detected speech that the transcript has no words for, in source seconds. */
	missingRanges: SourceRange[];
	missingSeconds: number;
	/** False when enough speech has no text that the transcript must not be presented as done. */
	complete: boolean;
}

/** Speech in a window is everything the audio signal did not find quiet. */
export function speechInWindow(
	window: SourceRange,
	quietRanges: readonly SourceRange[]
): SourceRange[] {
	return subtractSourceRanges([window], quietRanges);
}

/**
 * Speech models often let the last word before a pause last until the next sentence, which hides
 * the pause and keeps its caption on screen. They also time the first word after a pause late, by
 * 0.2 s on average, so a cut there leaves the start of the word in the video. Such words get the
 * time their sound has. A word where the signal heard nothing keeps its timing, because it may
 * only be spoken softly.
 */
export function fitWordsToSpeech<T extends { startSeconds: number; endSeconds: number }>(
	words: readonly T[],
	speechRanges: readonly SourceRange[]
): T[] {
	const sounds = words.map((word) => longestOverlap(word, speechRanges));
	const isNear = (seconds: number) => seconds > 0 && seconds <= WORD_COVERAGE_PADDING_SECONDS;
	return words.map((word, index) => {
		const sound = sounds[index];
		if (!sound) return word;
		const opens = sounds[index - 1] !== sound && isNear(word.startSeconds - sound.start);
		const closes = sounds[index + 1] !== sound && isNear(sound.end - word.endSeconds);
		const early = sound.start - word.startSeconds > WORD_TIMING_SLACK_SECONDS;
		const late = word.endSeconds - sound.end > WORD_TIMING_SLACK_SECONDS;
		if (!opens && !closes && !early && !late) return word;
		return {
			...word,
			startSeconds: opens || early ? sound.start : word.startSeconds,
			endSeconds: closes || late ? sound.end : word.endSeconds
		};
	});
}

/** The stretch of speech most of the word falls in. */
function longestOverlap(
	word: { startSeconds: number; endSeconds: number },
	speechRanges: readonly SourceRange[]
): SourceRange | null {
	let best: SourceRange | null = null;
	let longest = 0;
	for (const range of speechRanges) {
		const overlap = Math.min(range.end, word.endSeconds) - Math.max(range.start, word.startSeconds);
		if (overlap <= longest) continue;
		longest = overlap;
		best = range;
	}
	return best;
}

/** Compare transcript words with the speech the audio signal detected. */
export function transcriptCoverage(input: {
	speechRanges: readonly SourceRange[];
	wordRanges: readonly SourceRange[];
}): TranscriptCoverage {
	const speech = mergeSourceRanges(input.speechRanges);
	const covered = input.wordRanges.map((range) => ({
		start: range.start - WORD_COVERAGE_PADDING_SECONDS,
		end: range.end + WORD_COVERAGE_PADDING_SECONDS
	}));
	const missingRanges = mergeSourceRanges(
		subtractSourceRanges(speech, covered),
		WORD_COVERAGE_PADDING_SECONDS
	).filter((range) => range.end - range.start >= MIN_UNCOVERED_SPEECH_SECONDS);
	const speechSeconds = totalSeconds(speech);
	const missingSeconds = totalSeconds(missingRanges);
	return {
		speechSeconds,
		missingRanges,
		missingSeconds,
		complete: !(
			missingSeconds >= INCOMPLETE_MIN_SECONDS && missingSeconds > speechSeconds * INCOMPLETE_SHARE
		)
	};
}

/**
 * Coverage of a stored transcript inside one source window, or null when the audio was never
 * analyzed. Only the transcribed parts of the window count.
 */
export function storedTranscriptCoverage(
	transcript: {
		words: readonly { startSeconds: number; endSeconds: number }[];
		coveredRanges?: readonly SourceRange[];
		speechRanges?: readonly SourceRange[];
	},
	window: SourceRange
): TranscriptCoverage | null {
	if (!transcript.speechRanges) return null;
	const transcribed = intersectSourceRanges([window], transcript.coveredRanges ?? [window]);
	return transcriptCoverage({
		speechRanges: intersectSourceRanges(transcript.speechRanges, transcribed),
		wordRanges: transcript.words.map((word) => ({ start: word.startSeconds, end: word.endSeconds }))
	});
}
