import { THEME_FONT_MAX_BYTES } from '@openpost/ui/themes/transfer';
import type { ThemeFontFace } from '@openpost/ui/themes/contracts';

const WEIGHTS: [RegExp, number][] = [
	[/thin|hairline/i, 100],
	[/extra ?light|ultra ?light/i, 200],
	[/semi ?bold|demi ?bold/i, 600],
	[/extra ?bold|ultra ?bold/i, 800],
	[/light/i, 300],
	[/medium/i, 500],
	[/bold/i, 700],
	[/black|heavy/i, 900]
];
const STYLE_WORDS =
	/thin|hairline|(extra|ultra|semi|demi)? ?(light|bold)|regular|normal|book|medium|black|heavy|italic|oblique|variable|\bvf\b|wght|\b[1-9]00\b|latin|\bext\b|\bfont\b/gi;

export interface FontFileGuess {
	family: string;
	/** One face for most files. A variable font holds every weight, so it gives several. */
	weights: number[];
	style: ThemeFontFace['style'];
}

/** What a font file's name says about it, such as `Nunito-SemiBoldItalic.woff2`. */
export function guessFont(fileName: string): FontFileGuess {
	const words = fileName
		.replace(/\.woff2$/i, '')
		.replace(/\[.*?\]/g, ' variable ')
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/[-_]+/g, ' ');
	const number = /\b([1-9]00)\b/.exec(words)?.[1];
	const named = WEIGHTS.find(([pattern]) => pattern.test(words))?.[1];
	const variable = /variable|\bvf\b|wght/i.test(words);
	const family = words
		.replace(STYLE_WORDS, ' ')
		.replace(/[^a-zA-Z0-9 .,']/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return {
		family: family || 'My font',
		weights: variable ? [400, 500, 600, 700] : [number ? Number(number) : (named ?? 400)],
		style: /italic|oblique/i.test(words) ? 'italic' : 'normal'
	};
}

/** The file as base64, once the browser has drawn with it. Throws words for the person who chose it. */
export async function readFontFile(file: File): Promise<string> {
	if (file.size > THEME_FONT_MAX_BYTES) throw new Error(`${file.name} is larger than 2 MB.`);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const signature = String.fromCharCode(...bytes.subarray(0, 4));
	if (signature !== 'wOF2') throw new Error(`${file.name} is not a WOFF2 font.`);
	try {
		await new FontFace('font being checked', bytes).load();
	} catch {
		throw new Error(`${file.name} is damaged and cannot be used.`);
	}
	let binary = '';
	for (let at = 0; at < bytes.length; at += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return btoa(binary);
}
