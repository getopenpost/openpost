import { convert } from '@asamuzakjp/css-color';
import type { ThemeManifest, ThemeSchemeManifest } from '@openpost/ui/themes/contracts';
import { applyThemeBrandColor } from '@openpost/ui/themes/index';

export function themeAccentHue(scheme: ThemeSchemeManifest): number {
	const hue = convert.colorToOklch(scheme.colors.actionFocal)[2];
	return Number.isFinite(hue) ? Math.round(hue) % 360 : 0;
}

/**
 * Turns the brand colour to `hue`, keeping its lightness and chroma. The brand
 * builder then nudges lightness until every scheme passes its contrast and
 * texture checks, since a plain hue rotation can leave a fill unreadable.
 */
export function updateDitherAccent(theme: ThemeManifest, hue: number): ThemeManifest {
	const scheme = theme.schemes.light ?? theme.schemes.dark;
	if (!scheme) return structuredClone(theme);
	const [lightness, chroma] = convert.colorToOklch(scheme.colors.actionFocal);
	return applyThemeBrandColor(theme, `oklch(${lightness} ${chroma} ${hue})`);
}
