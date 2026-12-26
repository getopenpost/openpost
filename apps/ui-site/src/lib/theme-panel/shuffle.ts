import {
	THEME_BACKGROUND_IDS,
	THEME_CORNER_IDS,
	applyThemeBackground,
	applyThemeBrandColor,
	applyThemeCorners,
	applyThemeFonts,
	applyThemeStyle,
	themeSchemeIsReadable
} from '@openpost/ui/themes/builder';
import {
	THEME_ICON_PACK_IDS,
	THEME_STYLE_IDS,
	type ThemeManifest
} from '@openpost/ui/themes/contracts';

const PAIRS = [
	{ heading: 'Geist Variable', body: 'Geist Variable' },
	{ heading: 'Inter Tight Variable', body: 'Inter Variable' },
	{ heading: 'Manrope Variable', body: 'Manrope Variable' },
	{ heading: 'Space Grotesk Variable', body: 'DM Sans Variable' },
	{ heading: 'Playfair Display Variable', body: 'Source Serif 4 Variable' },
	{ heading: 'Source Serif 4 Variable', body: 'Inter Variable' },
	{ heading: 'DM Sans Variable', body: 'DM Sans Variable' }
];

function any<Item>(items: readonly Item[]): Item {
	return items[Math.floor(Math.random() * items.length)]!;
}

/** A theme nobody asked for, from choices that go together. The name and the modes stay. */
export function shuffled(theme: ThemeManifest): ThemeManifest {
	const between = (least: number, most: number) => least + Math.random() * (most - least);
	const color = `oklch(${between(0.42, 0.66).toFixed(3)} ${between(0.08, 0.2).toFixed(3)} ${Math.round(between(0, 360))})`;
	let next = applyThemeStyle(theme, any(THEME_STYLE_IDS));
	next = applyThemeBrandColor(next, color);
	for (const step of [
		(from: ThemeManifest) => applyThemeBackground(from, any(THEME_BACKGROUND_IDS)),
		(from: ThemeManifest) => applyThemeCorners(from, any(THEME_CORNER_IDS)),
		(from: ThemeManifest) => applyThemeFonts(from, any(PAIRS)),
		(from: ThemeManifest) => ({ ...from, iconPack: any(THEME_ICON_PACK_IDS) })
	]) {
		const tried = step(next);
		const readable = tried.supportedSchemes.every((id) =>
			themeSchemeIsReadable(tried.schemes[id]!)
		);
		if (readable) next = tried;
	}
	return next;
}
