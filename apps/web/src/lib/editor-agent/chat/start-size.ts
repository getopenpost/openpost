/** The size a described video or picture most likely needs. The person can change it later. */

export interface StartSize {
	width: number;
	height: number;
}

/** Whole words in any alphabet. `\b` ends a word at an accent. */
const words = (choices: string) => new RegExp(`(?<!\\p{L})(?:${choices})(?!\\p{L})`, 'iu');

const TALL = words(
	'stories|(?:insta(?:gram)?|facebook) story|reels?|tik ?toks?|shorts|youtube short|vertical|histórias|verticais|hochformat|verticale?'
);
/** For a picture this is the format. A video can also tell a story. */
const STORY = words('story|história');
const SQUARE = words('square|quadrad[oa]s?|quadratisch|carrée?|cuadrad[oa]s?');
const THUMBNAIL = words('thumbnails?|miniaturas?|youtube|vorschaubild|vignettes?');
const WIDE = words('landscape|horizontal|widescreen|banner|paisagem');
const PIXELS = /\b(\d{3,4})\s*[x×]\s*(\d{3,4})\b/i;

export function startSize(kind: 'video' | 'image', request: string): StartSize {
	const [, width, height] = PIXELS.exec(request) ?? [];
	if (width && height) {
		const size = { width: Number(width), height: Number(height) };
		if (Object.values(size).every((edge) => edge >= 320 && edge <= 4096)) return size;
	}
	if (TALL.test(request) || (kind === 'image' && STORY.test(request)))
		return { width: 1080, height: 1920 };
	if (SQUARE.test(request)) return { width: 1080, height: 1080 };
	if (kind === 'video') return { width: 1920, height: 1080 };
	if (THUMBNAIL.test(request)) return { width: 1280, height: 720 };
	if (WIDE.test(request)) return { width: 1600, height: 900 };
	return { width: 1080, height: 1350 };
}
