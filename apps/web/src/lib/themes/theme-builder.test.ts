import { describe, expect, it } from 'vitest';
import {
	BUILT_IN_STYLES,
	DEFAULT_BUILT_IN_THEME,
	THEME_BACKGROUND_IDS,
	THEME_STYLE_IDS,
	applyThemeBackground,
	applyThemeBrandColor,
	applyThemeCorners,
	applyThemeDensity,
	applyThemeFonts,
	applyThemeSchemes,
	applyThemeStyle,
	isSafeThemeSchemeManifestValues,
	themeBackground,
	themeBrandColor,
	themeCorners,
	themeDensity,
	themeFonts,
	themeStyle,
	type ThemeManifest
} from '@openpost/ui/themes/index.js';

// Brand colours agencies actually bring: pure black and white, a pale
// yellow that needs dark text, a deep navy close to charcoal ink, saturated
// primaries, and a mid grey with no hue at all.
const brandColors = [
	'#000000',
	'#ffffff',
	'#ffe14d',
	'#0b1f4b',
	'#2563eb',
	'#e11d48',
	'#16a34a',
	'#7c3aed',
	'#808080',
	'#f97316'
];

function everySchemeIsValid(theme: ThemeManifest) {
	return theme.supportedSchemes.every((scheme) => {
		const manifest = theme.schemes[scheme];
		return manifest !== undefined && isSafeThemeSchemeManifestValues(manifest);
	});
}

describe('theme builder', () => {
	it('builds a publishable theme from any brand colour on every style and background', () => {
		for (const style of THEME_STYLE_IDS) {
			for (const background of THEME_BACKGROUND_IDS) {
				const base = applyThemeBackground(
					applyThemeStyle(DEFAULT_BUILT_IN_THEME, style),
					background
				);
				for (const color of brandColors) {
					const theme = applyThemeBrandColor(base, color);
					expect(everySchemeIsValid(theme), `${style} on ${background} with ${color}`).toBe(true);
				}
			}
		}
	});

	it('keeps a readable brand colour exactly in light mode and lifts it after dark', () => {
		// Flat buttons are solid fills; dithered ones need extra contrast for their texture.
		const theme = applyThemeBrandColor(applyThemeStyle(DEFAULT_BUILT_IN_THEME, 'flat'), '#2563eb');
		expect(themeBrandColor(theme)).toBe('#2563eb');
		// The dark fill is brighter than the light one so it stays luminous on a dark canvas.
		const light = theme.schemes.light!.colors.actionFocal;
		const dark = theme.schemes.dark!.colors.actionFocal;
		const lightness = (value: string) => Number(/oklch\(([\d.]+)/.exec(value)?.[1]);
		expect(lightness(dark)).toBeGreaterThan(lightness(light));
	});

	it('gives a black brand white text in light mode and a light fill after dark', () => {
		const theme = applyThemeBrandColor(DEFAULT_BUILT_IN_THEME, '#000000');
		expect(theme.schemes.light!.colors.actionFocalInk).toBe('oklch(0.99 0 0)');
		expect(theme.schemes.dark!.colors.actionFocalInk).toBe('oklch(0.15 0 0)');
		// Focus never disappears into a neutral focal fill.
		expect(theme.schemes.light!.colors.focus).not.toBe(theme.schemes.light!.colors.actionFocal);
	});

	it('switches the style but keeps the brand colour', () => {
		const branded = applyThemeBrandColor(DEFAULT_BUILT_IN_THEME, '#e11d48');
		const flat = applyThemeStyle(branded, 'flat');
		expect(themeStyle(flat)).toBe('flat');
		expect(themeBrandColor(flat)).toBe(themeBrandColor(branded));
		const flatStyle = BUILT_IN_STYLES.find((style) => style.id === 'flat')!;
		expect(flat.schemes.light!.components).toEqual(flatStyle.schemes.light.components);
	});

	it('puts tinted cards on a pure white page so they still read as objects', () => {
		const theme = applyThemeBackground(applyThemeStyle(DEFAULT_BUILT_IN_THEME, 'flat'), 'white');
		const colors = theme.schemes.light!.colors;
		expect(colors.canvas).toBe('oklch(1 0 0)');
		expect(colors.surface).not.toBe(colors.canvas);
		expect(themeBackground(theme)).toBe('white');
	});

	it('reads back fonts, corners and density after setting them', () => {
		let theme = applyThemeFonts(DEFAULT_BUILT_IN_THEME, {
			heading: 'DM Sans Variable',
			body: 'Inter Variable'
		});
		theme = applyThemeCorners(theme, 'square');
		theme = applyThemeDensity(theme, 'spacious');
		expect(themeFonts(theme)).toEqual({ heading: 'DM Sans Variable', body: 'Inter Variable' });
		expect(theme.schemes.dark!.typography.display.family).toBe('DM Sans Variable');
		expect(themeCorners(theme)).toBe('square');
		expect(themeDensity(theme)).toBe('spacious');
		expect(theme.schemes.dark!.spacing.controlHeight).toBe('2.5rem');
		expect(everySchemeIsValid(theme)).toBe(true);
	});

	it('adds a dark scheme that follows the light background and brand colour', () => {
		const lightOnly = applyThemeSchemes(
			applyThemeBrandColor(applyThemeStyle(DEFAULT_BUILT_IN_THEME, 'soft'), '#16a34a'),
			['light']
		);
		expect(lightOnly.supportedSchemes).toEqual(['light']);
		expect(lightOnly.schemes.dark).toBeUndefined();
		const both = applyThemeSchemes(lightOnly, ['light', 'dark']);
		expect(both.supportedSchemes).toEqual(['light', 'dark']);
		expect(both.schemes.dark!.components).toEqual(both.schemes.light!.components);
		expect(everySchemeIsValid(both)).toBe(true);
	});
});
