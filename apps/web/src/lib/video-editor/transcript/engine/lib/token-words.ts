import type { EngineTranscriptWord } from '@openpost/editor-shared/transcript';

/**
 * Joins the pieces a model writes into words. A piece that opens a word starts with a space.
 * Punctuation is written once the model has heard the pause after a word, so it adds text to
 * the word but no time.
 */
export function tokenWords(tokens: readonly EngineTranscriptWord[]): EngineTranscriptWord[] {
	const words: EngineTranscriptWord[] = [];
	for (const token of tokens) {
		const last = words.at(-1);
		if (last && !token.text.startsWith(' ')) {
			last.text += token.text.trim();
			if (/[\p{L}\p{N}]/u.test(token.text)) last.end = token.end;
			continue;
		}
		words.push({ ...token, text: token.text.trim() });
	}
	const spoken = words.filter((word) => word.text.length > 0);
	spoken.forEach((word, index) => {
		const next = spoken[index + 1];
		if (next && next.start > word.start) word.end = Math.min(word.end, next.start);
	});
	return spoken;
}
