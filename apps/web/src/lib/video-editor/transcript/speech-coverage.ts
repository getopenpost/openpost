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

export interface PauseSettings {
	minSilenceMs: number;
	/** Kept after the last word before a pause. */
	paddingStartMs: number;
	/** Kept before the first word after a pause. */
	paddingEndMs: number;
}

export interface PauseCandidates {
	/** Quiet audio between words, safe to shorten or remove. */
	pauses: SourceRange[];
	/** Transcript gaps where the audio has speech: never a pause, offer transcribing again. */
	untranscribedSpeech: SourceRange[];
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

interface TranscriptGaps {
	/** Gaps shrunk by the padding kept next to speech, at least the minimum pause long. */
	padded: SourceRange[];
	/** Every gap between words inside the spans. */
	raw: SourceRange[];
}

/** Gaps between words inside the clip spans, keeping the requested padding next to speech. */
function transcriptGaps(
	wordRanges: readonly SourceRange[],
	spans: readonly SourceRange[],
	settings: PauseSettings
): TranscriptGaps {
	const speech = mergeSourceRanges(wordRanges, 0.04);
	const minSilence = Math.max(0, settings.minSilenceMs) / 1000;
	const keepAfter = Math.max(0, settings.paddingStartMs) / 1000;
	const keepBefore = Math.max(0, settings.paddingEndMs) / 1000;
	const raw = subtractSourceRanges(spans, speech);
	const padded = raw
		.map((gap) => ({
			start: gap.start + (speech.some((word) => word.end === gap.start) ? keepAfter : 0),
			end: gap.end - (speech.some((word) => word.start === gap.end) ? keepBefore : 0)
		}))
		.filter((gap) => gap.end - gap.start >= minSilence);
	return { padded, raw };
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

/**
 * Pause candidates for one media file: quiet audio intersected with transcript gaps. Without a
 * transcript the audio evidence alone decides. A transcript gap is never a pause on its own.
 */
export function detectPauseCandidates(input: {
	/** Quiet ranges from the audio signal or speech model, already padded and thresholded. */
	quietRanges: readonly SourceRange[];
	/** Transcript words of this media, in source seconds. Empty when there is no transcript. */
	wordRanges: readonly SourceRange[];
	/** Source spans of the clips under review. */
	spans: readonly SourceRange[];
	settings: PauseSettings;
}): PauseCandidates {
	const quiet = intersectSourceRanges(input.quietRanges, input.spans);
	if (input.wordRanges.length === 0) return { pauses: quiet, untranscribedSpeech: [] };
	const gaps = transcriptGaps(input.wordRanges, input.spans, input.settings);
	const minSilence = Math.max(0, input.settings.minSilenceMs) / 1000;
	return {
		pauses: intersectSourceRanges(quiet, gaps.padded).filter(
			(range) => range.end - range.start >= minSilence
		),
		untranscribedSpeech: subtractSourceRanges(gaps.raw, input.quietRanges).filter(
			(range) => range.end - range.start >= MIN_UNCOVERED_SPEECH_SECONDS
		)
	};
}
