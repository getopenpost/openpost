import { BUNDLED_THEME_FONTS, BUNDLED_THEME_FONT_IDS } from '@openpost/ui/themes/bundled-fonts';
import { draft } from '#lib/theme/draft.svelte.ts';

/** The fonts a theme can use, as options named the way people know them. */
export function fontOptions(): { id: string; name: string }[] {
	const own = [...new Set(draft.theme.fonts.map(({ family }) => family))];
	return [
		...own.map((family) => ({ id: family, name: family })),
		...BUNDLED_THEME_FONT_IDS.map((id) => ({
			id: BUNDLED_THEME_FONTS[id].family,
			name: BUNDLED_THEME_FONTS[id].label
		}))
	];
}
