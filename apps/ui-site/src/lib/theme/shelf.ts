import { readThemeFile, type ThemeFile } from '@openpost/ui/themes/transfer';
import { themeHome, type ThemeHome } from './links.ts';

interface Saved extends ThemeFile {
	start: ThemeFile['theme'];
	home?: ThemeHome;
}

function readFile(value: string | undefined): ThemeFile | undefined {
	if (typeof value !== 'string') return;
	try {
		return readThemeFile(value);
	} catch {
		return;
	}
}

/** Recover each theme independently, including the original single-file format. */
export function readShelf(value: string) {
	const themes: Saved[] = [];
	let open = 0;
	let shelf;
	try {
		shelf = JSON.parse(value);
	} catch {
		return { themes, open };
	}

	const entries = Array.isArray(shelf?.themes) ? shelf.themes : [shelf];
	for (const [index, entry] of entries.entries()) {
		const file = readFile(entry?.file);
		if (!file) continue;
		if (index === shelf.open) open = themes.length;
		const original = readFile(entry.start);
		const start =
			original && JSON.stringify(original.theme) !== JSON.stringify(file.theme)
				? original.theme
				: file.theme;
		const fonts = new Map(original?.fonts.map((font) => [font.id, font]));
		for (const font of file.fonts) fonts.set(font.id, font);
		themes.push({
			theme: file.theme,
			start,
			fonts: [...fonts.values()],
			home:
				typeof entry.home?.origin === 'string' && typeof entry.home?.themeID === 'string'
					? themeHome(entry.home.origin, entry.home.themeID)
					: undefined
		});
	}
	return { themes, open };
}
