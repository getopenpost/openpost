import type { EngineTranscriptWord } from '@openpost/editor-shared/transcript';
import { joinTranscriptWords } from '#lib/video-editor/transcript/engine/transcript-text.ts';

/** A silence this long between two words starts a new paragraph. */
const PARAGRAPH_PAUSE_SECONDS = 1.6;

/** Sounds that carry no meaning in any language. */
const HUMMING = /^(?:h+m+|m{2,})$/u;

/**
 * Hesitations per language. They cannot share one list: "um" is a hesitation in English, "a" in
 * Portuguese and "around" in German, and "er" is "he" in German.
 */
const HESITATIONS = new Map(
	Object.entries({
		en: /^(?:u+m+|u+h+m*|e+r+m+|e+r)$/u,
		pt: /^(?:h+u+m+|u+h+m*|h?[ãâ]+h*|a+h+[nm]+|e+h+m+)$/u,
		es: /^(?:e+h+m*|e+m+|u+h+m*)$/u,
		fr: /^(?:e+u+h+|h+e+u+|h+u+m+)$/u,
		de: /^(?:[äö]+h+m*|[äö]+m+|e+h+m+)$/u,
		it: /^(?:e+h+m+|u+h+m*)$/u,
		nl: /^(?:e+u*h+m*|u+h+m*)$/u,
		pl: /^(?:y{2,}|e{2,}|y+h+m*|e+k*h+m+)$/u,
		cs: /^(?:e{2,}|e+h+m+)$/u,
		sk: /^(?:e{2,}|e+h+m+)$/u,
		sv: /^(?:[äö]+h+m*|e+h+m*)$/u,
		da: /^(?:[æø]+h+m*|e+h+m*)$/u,
		tr: /^(?:ı{2,}|e{2,})$/u,
		ru: /^(?:э+|э+м+|м{2,}|х+м+)$/u,
		uk: /^(?:е+м+|м{2,}|х+м+)$/u,
		ja: /^(?:えー+と?|えっ?と|あの[ーう]+)$/u,
		ko: /^(?:으?음+|어{2,})$/u,
		zh: /^(?:呃+|嗯+)$/u
	})
);

const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const SENTENCE_END = /[.!?…。！？]["'”’»)]*$/u;
/** What the model writes for sounds that are not speech, such as [Music] or (coughs). */
const NOT_SPEECH_OPENS = /^[[(♪*]/u;
const NOT_SPEECH_CLOSES = /[\])♪*][.,!?]*$/u;

function isHesitation(text: string, language: string): boolean {
	const word = text.toLowerCase().replace(EDGES, '');
	return Boolean(word) && (HUMMING.test(word) || Boolean(HESITATIONS.get(language)?.test(word)));
}

function withoutSounds(words: readonly EngineTranscriptWord[]): EngineTranscriptWord[] {
	const kept: EngineTranscriptWord[] = [];
	for (let index = 0; index < words.length; index += 1) {
		if (NOT_SPEECH_OPENS.test(words[index].text.trim())) {
			// The note can span words. One that never closes was speech after all.
			const close = words
				.slice(index, index + 6)
				.findIndex((word) => NOT_SPEECH_CLOSES.test(word.text.trim()));
			if (close >= 0) {
				index += close;
				continue;
			}
		}
		kept.push(words[index]);
	}
	return kept;
}

export interface QuietRange {
	start: number;
	end: number;
}

/**
 * Whisper lets the word beside a pause run on through it. The sound knows better: a word ends
 * where the quiet starts, or starts where it ends, on the side where more of it was heard.
 */
function withoutQuiet(
	words: readonly EngineTranscriptWord[],
	quiet: readonly QuietRange[]
): EngineTranscriptWord[] {
	return words.map((word) => {
		let { start, end } = word;
		for (const range of quiet) {
			if (range.end <= start || range.start >= end) continue;
			const before = range.start - start;
			const after = end - range.end;
			if (before <= 0 && after <= 0) {
				// Nobody speaks in silence, so the word belongs to the speech beside it.
				const goesOn = words.some((other) => other.end > range.end);
				start = end = goesOn && after > before ? range.end : range.start;
			} else if (before >= after) end = range.start;
			else start = range.end;
		}
		return { ...word, start, end };
	});
}

/** How long nobody spoke. A gap between words only counts where the sound was quiet too. */
function silence(from: number, to: number, quiet: readonly QuietRange[] | undefined): number {
	if (!quiet) return to - from;
	return quiet.reduce(
		(total, range) => total + Math.max(0, Math.min(to, range.end) - Math.max(from, range.start)),
		0
	);
}

/**
 * The text of what someone said: hesitations go, long pauses become paragraphs, and every other
 * word stays as it was spoken.
 */
export function spokenText(
	words: readonly EngineTranscriptWord[],
	language = '',
	quiet?: readonly QuietRange[]
): string {
	const spoken = language.toLowerCase().split(/[-_]/u)[0] ?? '';
	const paragraphs: string[][] = [];
	let lastEnd: number | undefined;
	let raiseNext = false;
	for (const { text: raw, start, end } of withoutSounds(withoutQuiet(words, quiet ?? []))) {
		let text = raw.trim();
		if (!text) continue;
		const pause = lastEnd === undefined ? 0 : silence(lastEnd, start, quiet);
		let paragraph = paragraphs.at(-1);
		if (isHesitation(text, spoken)) {
			// A pause around a hesitation is still a pause, so `lastEnd` stays at the last real word.
			const previous = paragraph?.at(-1);
			const stop = text.match(/[.!?…。！？]+$/u)?.[0];
			if (paragraph && previous && stop && !SENTENCE_END.test(previous))
				paragraph[paragraph.length - 1] = previous.replace(/[,;:]+$/u, '') + stop;
			const opened = !previous || SENTENCE_END.test(previous);
			if (opened && /^\p{Lu}/u.test(text)) raiseNext = true;
			continue;
		}
		if (!paragraph || pause >= PARAGRAPH_PAUSE_SECONDS) paragraphs.push((paragraph = []));
		if (raiseNext) text = text.replace(/^\P{L}*\p{Ll}/u, (letters) => letters.toUpperCase());
		raiseNext = false;
		paragraph.push(text);
		lastEnd = Math.max(lastEnd ?? 0, end);
	}
	return paragraphs.map(joinTranscriptWords).join('\n\n');
}
