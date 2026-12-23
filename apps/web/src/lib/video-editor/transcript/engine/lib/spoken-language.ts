/** Below this the model is guessing, and the person's own languages are the better guess. */
const CERTAIN = 0.6;

/**
 * The language Whisper hears, from its scores for the token after the start of a transcript.
 * `scores` covers the whole vocabulary and `tokens` maps `<|en|>` to its index.
 */
export function likeliestLanguage(
	scores: ArrayLike<number>,
	tokens: Readonly<Record<string, number>>,
	own: readonly string[]
): string {
	const heard = Object.entries(tokens)
		.map(([token, index]) => ({ code: token.slice(2, -2), score: scores[index] ?? -Infinity }))
		.toSorted((left, right) => right.score - left.score);
	const [best] = heard;
	if (!best) return 'en';
	const total = heard.reduce((sum, { score }) => sum + Math.exp(score - best.score), 0);
	if (1 / total >= CERTAIN) return best.code;
	const spoken = new Set(own.map((tag) => tag.toLowerCase().split('-')[0]));
	return heard.find(({ code }) => spoken.has(code))?.code ?? best.code;
}
