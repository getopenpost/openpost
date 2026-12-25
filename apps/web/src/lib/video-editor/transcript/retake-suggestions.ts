import type { TranscriptSourceWord } from './speech-cleanup';

const MIN_REPEATED_WORDS = 4;
const MIN_DISTINCT_WORDS = 3;
const MAX_REPEATED_WORDS = 12;
const MAX_RESTART_WORDS = 24;
const MAX_INTERRUPTION_WORDS = 8;
const MAX_RESTART_SECONDS = 12;
const MIN_RESTART_PAUSE_SECONDS = 0.3;
const MAX_WORD_GAP_SECONDS = 4;
/** Whisper word timings can overlap by a few hundredths; that is still one run of speech. */
const WORD_OVERLAP_TOLERANCE_SECONDS = 0.1;
const RESTART_PADDING_SECONDS = 0.08;
const CONTEXT_WORDS = 16;
const SENTENCE_END = /[.!?。！？]["'”’)]*$/u;
const CLAUSE_END = /[,;:.!?、，。！？]["'”’)]*$/u;

export interface RetakeSuggestion {
	id: string;
	mediaId: string;
	sourceItemId: string;
	start: number;
	end: number;
	repeatedText: string;
	beforeText: string;
	afterText: string;
}

function normalizedWord(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function sourceRuns(words: readonly TranscriptSourceWord[]): TranscriptSourceWord[][] {
	const instances = new Map<string, TranscriptSourceWord[]>();
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i]!;
		if (!word.sourceItemId) continue;
		const key = `${word.mediaId}\0${word.sourceItemId}`;
		let instance = instances.get(key);
		if (!instance) {
			instance = [];
			instances.set(key, instance);
		}
		instance.push(word);
	}
	const runs: TranscriptSourceWord[][] = [];
	for (const instance of instances.values()) {
		let run: TranscriptSourceWord[] = [];
		for (const word of instance) {
			const previous = run.at(-1);
			if (
				!Number.isFinite(word.start) ||
				!Number.isFinite(word.end) ||
				word.start < 0 ||
				word.end <= word.start ||
				!normalizedWord(word.text)
			) {
				if (run.length) runs.push(run);
				run = [];
				continue;
			}
			if (
				previous &&
				(word.start < previous.end - WORD_OVERLAP_TOLERANCE_SECONDS ||
					word.start - previous.end > MAX_WORD_GAP_SECONDS)
			) {
				runs.push(run);
				run = [];
			}
			run.push(word);
		}
		if (run.length) runs.push(run);
	}
	return runs;
}

function textOf(words: readonly TranscriptSourceWord[]): string {
	return words.map((word) => word.text).join(' ');
}

function afterContext(words: readonly TranscriptSourceWord[], restart: number): string {
	const context = words.slice(restart, restart + CONTEXT_WORDS);
	const sentenceEnd = context.findIndex((word) => SENTENCE_END.test(word.text));
	return textOf(sentenceEnd < 0 ? context : context.slice(0, sentenceEnd + 1));
}

/** Suggest exact repeated starts for explicit review, never infer which take is better. */
export function suggestRetakes(words: readonly TranscriptSourceWord[]): RetakeSuggestion[] {
	const suggestions: RetakeSuggestion[] = [];
	for (const run of sourceRuns(words)) {
		const len = run.length;
		if (len <= MIN_REPEATED_WORDS * 2) continue;
		const normalized = new Array<string>(len);
		const isSentenceEnd = new Uint8Array(len);
		const isClauseEnd = new Uint8Array(len);
		for (let i = 0; i < len; i += 1) {
			const text = run[i]!.text;
			normalized[i] = normalizedWord(text);
			if (SENTENCE_END.test(text)) isSentenceEnd[i] = 1;
			if (CLAUSE_END.test(text)) isClauseEnd[i] = 1;
		}
		for (let start = 0; start < len - MIN_REPEATED_WORDS * 2; start++) {
			const first = run[start]!;
			const firstNorm = normalized[start];
			const restartLimit = Math.min(len - MIN_REPEATED_WORDS, start + MAX_RESTART_WORDS);
			// Early-out if a sentence ends within the first MIN_REPEATED_WORDS - 1 words.
			let earlySentenceEnd = false;
			for (let offset = 0; offset < MIN_REPEATED_WORDS - 1; offset++) {
				if (isSentenceEnd[start + offset]) {
					earlySentenceEnd = true;
					break;
				}
			}
			if (earlySentenceEnd) continue;
			for (let restart = start + MIN_REPEATED_WORDS; restart < restartLimit; restart++) {
				const next = run[restart]!;
				if (next.start - first.start > MAX_RESTART_SECONDS) break;
				// Fast reject before boundary/slice checks when the opening word does not match.
				if (normalized[restart] !== firstNorm) continue;
				const previous = run[restart - 1]!;
				// A restart follows a breath or a spoken boundary the transcript punctuates.
				if (next.start - previous.end < MIN_RESTART_PAUSE_SECONDS && !isClauseEnd[restart - 1]) {
					continue;
				}
				let repeated = 1;
				const maxRepeat = Math.min(restart - start, MAX_REPEATED_WORDS, len - restart);
				while (
					repeated < maxRepeat &&
					normalized[start + repeated] === normalized[restart + repeated]
				) {
					repeated++;
				}
				if (
					repeated < MIN_REPEATED_WORDS ||
					restart + repeated >= len ||
					restart - start - repeated > MAX_INTERRUPTION_WORDS
				) {
					continue;
				}
				let sentenceEndBeforeRepeat = false;
				for (let offset = 0; offset < repeated - 1; offset++) {
					if (isSentenceEnd[start + offset]) {
						sentenceEndBeforeRepeat = true;
						break;
					}
				}
				if (sentenceEndBeforeRepeat) continue;
				const distinct = new Set<string>();
				for (let offset = 0; offset < repeated; offset++) distinct.add(normalized[start + offset]!);
				if (distinct.size < MIN_DISTINCT_WORDS) continue;
				const attempt = run.slice(start, restart);
				suggestions.push({
					id: `${first.sourceItemId}:${first.id}:${next.id}`,
					mediaId: first.mediaId,
					sourceItemId: first.sourceItemId!,
					start: first.start,
					end: Math.max(previous.end, next.start - RESTART_PADDING_SECONDS),
					repeatedText: textOf(run.slice(start, start + repeated)),
					beforeText: textOf(attempt),
					afterText: afterContext(run, restart)
				});
				// Keep successive restarts separate without overlapping removal suggestions.
				start = restart - 1;
				break;
			}
		}
	}
	return suggestions;
}
