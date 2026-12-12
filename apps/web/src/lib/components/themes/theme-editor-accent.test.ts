import { describe, expect, it } from 'vitest';
import {
	applyThemeBrandColor,
	BUILT_IN_THEMES,
	isCompleteThemeSchemeManifest
} from '@openpost/ui/themes/index';
import { themeAccentHue, updateDitherAccent } from './theme-editor-accent';

const dithered = BUILT_IN_THEMES.find(
	(theme) => theme.schemes.light?.components.decoration === 'dither' && theme.schemes.dark
)!;

describe('dither accent hue', () => {
	it('keeps every scheme valid at any hue after a saturated brand colour', () => {
		const theme = applyThemeBrandColor(dithered, '#7c3aed');
		for (let hue = 0; hue < 360; hue += 15) {
			const next = updateDitherAccent(theme, hue);
			for (const scheme of next.supportedSchemes) {
				const manifest = next.schemes[scheme]!;
				expect(isCompleteThemeSchemeManifest(manifest, scheme), `${scheme} at ${hue}°`).toBe(true);
				const drift = Math.abs(((themeAccentHue(manifest) - hue + 540) % 360) - 180);
				expect(drift, `${scheme} hue at ${hue}°`).toBeLessThanOrEqual(1);
			}
		}
	});
});
