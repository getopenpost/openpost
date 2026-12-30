import type { SourceRange } from '../timeline/actions/range-removal';
import type { TranscriptSourceWord } from './source-transcript-model';

export type { TranscriptSourceWord } from './source-transcript-model';

/** Hesitations that are a word in none of the languages people transcribe. */
const HESITATIONS = ['ah', 'eh', 'hm', 'hmm', 'mhm', 'mm', 'mmm', 'uh', 'uhm', 'umm'] as const;

/**
 * Hesitations as each language writes them. `um`, `em` and `er` are fillers in English and
 * ordinary words elsewhere: Portuguese `um` is "a", `em` is "in", and German `er` is "he".
 */
const LANGUAGE_FILLERS = new Map(
	Object.entries({
		en: ['em', 'er', 'erm', 'um'],
		de: ['äh', 'ähm', 'öh', 'öhm'],
		es: ['em', 'ehm'],
		fr: ['euh', 'heu'],
		it: ['ehm', 'uhm'],
		nl: ['ehm', 'euh'],
		pt: ['ahn', 'hã', 'hum', 'ãh'],
		sv: ['äh', 'öh', 'öhm']
	})
);

const SIMPLE_FILLERS = [...HESITATIONS, ...LANGUAGE_FILLERS.get('en')!];

/** Everyday English words that are not words in the other languages we transcribe. */
const ENGLISH_WORDS = new Set(
	'the and that this you your with are they what have from it would there'.split(' ')
);
const ENGLISH_SHARE = 0.04;

/** The transcript's language, or English when an unlabelled one reads like it. */
function spokenLanguage(
	language: string | undefined,
	words: readonly TranscriptSourceWord[]
): string | undefined {
	const code = language?.trim().toLowerCase().split('-')[0];
	if (code && code !== 'auto') return code;
	const english = words.filter((word) => ENGLISH_WORDS.has(normalizeWord(word.text))).length;
	return words.length > 0 && english / words.length >= ENGLISH_SHARE ? 'en' : undefined;
}

/** `settings` hold the English lists; other languages keep only sounds that are not words. */
export function fillerSettingsFor(
	settings: FillerRemovalSettings,
	language: string | undefined,
	words: readonly TranscriptSourceWord[]
): FillerRemovalSettings {
	const spoken = spokenLanguage(language, words);
	if (spoken === 'en') return settings;
	return {
		...settings,
		fillerWords: [...HESITATIONS, ...(LANGUAGE_FILLERS.get(spoken ?? '') ?? [])],
		fillerPhrases: []
	};
}

const PHRASE_FILLERS = ['you know', 'i mean', 'kind of', 'sort of', 'you see'] as const;

const SUGGESTED_FILLER_WORDS = [
	'actually',
	'basically',
	'like',
	'literally',
	'ok',
	'okay',
	'right',
	'so',
	'well'
] as const;

export interface FillerRemovalSettings {
	fillerWords: string[];
	fillerPhrases: string[];
	paddingMs: number;
	maxSimpleFillerMs: number;
	maxPhraseFillerMs: number;
}

/** One sensitivity drives fillers and pauses: Conservative suggests least. */
export const CLEANUP_SENSITIVITIES = ['conservative', 'balanced', 'aggressive'] as const;
export type CleanupSensitivity = (typeof CLEANUP_SENSITIVITIES)[number];
export type FillerRemovalPresetId = CleanupSensitivity;
/** Pauses come from audio levels or from the local speech model. */
export type CleanupPauseMethod = 'signal' | 'speech';

const DEFAULT_FILLER_REMOVAL_SETTINGS: FillerRemovalSettings = {
	fillerWords: [...SIMPLE_FILLERS],
	fillerPhrases: [...PHRASE_FILLERS],
	paddingMs: 35,
	maxSimpleFillerMs: 1400,
	maxPhraseFillerMs: 1800
};

export const FILLER_REMOVAL_PRESETS: Array<{
	id: FillerRemovalPresetId;
	settings: FillerRemovalSettings;
}> = [
	{
		id: 'conservative',
		settings: {
			fillerWords: [...SIMPLE_FILLERS],
			fillerPhrases: ['you know', 'i mean'],
			paddingMs: 20,
			maxSimpleFillerMs: 900,
			maxPhraseFillerMs: 1300
		}
	},
	{ id: 'balanced', settings: DEFAULT_FILLER_REMOVAL_SETTINGS },
	{
		id: 'aggressive',
		settings: {
			fillerWords: [...SIMPLE_FILLERS, ...SUGGESTED_FILLER_WORDS],
			fillerPhrases: [...PHRASE_FILLERS, 'you know what i mean', 'i guess', 'or whatever'],
			paddingMs: 70,
			maxSimpleFillerMs: 1600,
			maxPhraseFillerMs: 2400
		}
	}
];

interface FillerRange extends SourceRange {
	id: string;
	mediaId: string;
	text: string;
	words: TranscriptSourceWord[];
}

type FillerRangesByMediaId = Record<string, FillerRange[]>;

function normalizeWord(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function canonicalFillerWord(text: string): string {
	const normalized = normalizeWord(text);
	if (/^u+h+$/.test(normalized)) return 'uh';
	// A stretched "umm" is a hesitation everywhere, a plain "um" only in English.
	if (/^u+m+$/.test(normalized)) return normalized === 'um' ? 'um' : 'umm';
	if (/^u+h+m+$/.test(normalized)) return 'uhm';
	if (/^a+h+$/.test(normalized)) return 'ah';
	if (/^h+m+$/.test(normalized)) return 'hmm';
	if (/^m+$/.test(normalized)) return normalized.length > 1 ? 'mm' : 'm';
	return normalized;
}

function normalizePhrase(text: string): string[] {
	return text.split(/\s+/).map(normalizeWord).filter(Boolean);
}

function phraseMatchLength(
	words: readonly TranscriptSourceWord[],
	index: number,
	normalizedWords: readonly string[],
	phrases: readonly string[][],
	maxDurationMs: number
): number {
	for (const phrase of phrases) {
		if (index + phrase.length > words.length) continue;
		if (!phrase.every((part, offset) => normalizedWords[index + offset] === part)) continue;
		const first = words[index];
		const last = words[index + phrase.length - 1];
		if (!first || !last || first.mediaId !== last.mediaId) continue;
		if ((last.end - first.start) * 1000 <= maxDurationMs) return phrase.length;
	}
	return 0;
}

function mergeCloseRanges(ranges: readonly FillerRange[]): FillerRange[] {
	const merged: FillerRange[] = [];
	for (const range of ranges.toSorted((left, right) => left.start - right.start)) {
		const previous = merged.at(-1);
		if (previous && previous.mediaId === range.mediaId && range.start - previous.end <= 0.08) {
			previous.end = Math.max(previous.end, range.end);
			previous.text = `${previous.text} ${range.text}`.trim();
			previous.words.push(...range.words);
			continue;
		}
		merged.push({ ...range, words: [...range.words] });
	}
	return merged;
}

export function detectFillerRanges(
	words: readonly TranscriptSourceWord[],
	settings: FillerRemovalSettings = DEFAULT_FILLER_REMOVAL_SETTINGS
) {
	const fillerWords = new Set(settings.fillerWords.map(canonicalFillerWord).filter(Boolean));
	const fillerPhrases = settings.fillerPhrases
		.map(normalizePhrase)
		.filter((phrase) => phrase.length > 0)
		.toSorted((left, right) => right.length - left.length);
	const padding = Math.max(0, settings.paddingMs) / 1000;
	const byMedia = new Map<string, TranscriptSourceWord[]>();
	for (const word of words) {
		const current = byMedia.get(word.mediaId) ?? [];
		current.push(word);
		byMedia.set(word.mediaId, current);
	}
	const result: FillerRangesByMediaId = {};

	for (const [mediaId, mediaWords] of byMedia) {
		const normalized = mediaWords.map((word) => canonicalFillerWord(word.text));
		const ranges: FillerRange[] = [];
		for (let index = 0; index < mediaWords.length; index += 1) {
			const word = mediaWords[index];
			if (!word) continue;
			if (
				fillerWords.has(normalized[index] ?? '') &&
				(word.end - word.start) * 1000 <= Math.max(0, settings.maxSimpleFillerMs)
			) {
				ranges.push({
					id: word.id,
					mediaId,
					start: Math.max(0, word.start - padding),
					end: word.end + padding,
					text: word.text.trim(),
					words: [word]
				});
				continue;
			}
			const length = phraseMatchLength(
				mediaWords,
				index,
				normalized,
				fillerPhrases,
				Math.max(0, settings.maxPhraseFillerMs)
			);
			if (length === 0) continue;
			const matched = mediaWords.slice(index, index + length);
			const first = matched[0];
			const last = matched.at(-1);
			if (!first || !last) continue;
			ranges.push({
				id: matched.map((candidate) => candidate.id).join('+'),
				mediaId,
				start: Math.max(0, first.start - padding),
				end: last.end + padding,
				text: matched.map((candidate) => candidate.text.trim()).join(' '),
				words: matched
			});
			index += length - 1;
		}
		const merged = mergeCloseRanges(ranges);
		if (merged.length > 0) result[mediaId] = merged;
	}
	return result;
}
