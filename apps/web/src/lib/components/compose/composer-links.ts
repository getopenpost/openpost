const URL_PATTERN = /https?:\/\/[^\s<>"']+/giu;
// ASCII, Arabic (، ؛ ؟ ۔) and CJK full-width sentence punctuation. Keep in step
// with mobile tracked-links.ts and Go publicationsource completeURL.
const TRAILING_PUNCTUATION = '.,;:!?]}،؛؟۔。、，．！？；：';
function trimTrailingPunctuation(value: string): string {
	while (value) {
		const last = value.at(-1)!;
		if (
			TRAILING_PUNCTUATION.includes(last) ||
			(last === ')' && value.split(')').length > value.split('(').length)
		) {
			value = value.slice(0, -1);
		} else break;
	}
	return value;
}

export interface ComposerURL {
	url: string;
	/** Half-open string offsets in the text, with trailing punctuation left out. */
	start: number;
	end: number;
}

/** Every visible HTTP(S) address in the text, in order. */
export function composerURLs(value: string): ComposerURL[] {
	const found: ComposerURL[] = [];
	for (const match of value.matchAll(URL_PATTERN)) {
		const url = trimTrailingPunctuation(match[0]);
		if (!URL.canParse(url) || !new URL(url).hostname) continue;
		found.push({ url, start: match.index, end: match.index + url.length });
	}
	return found;
}

export function firstComposerURL(value: string): string {
	return composerURLs(value)[0]?.url ?? '';
}
