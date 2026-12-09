import { describe, expect, it } from 'vitest';
import {
	BUILT_IN_COLORS,
	BUILT_IN_REVISION,
	BUILT_IN_STYLES,
	BUILT_IN_THEMES,
	DEFAULT_BUILT_IN_THEME,
	resolveBuiltInTheme,
	themeColorContrastRatio,
	isCompleteThemeSchemeManifest,
	isSafeThemeColor,
	isSafeThemeSchemeManifestValues
} from '@openpost/ui/themes/index.js';
import canonicalBuiltIns from '../../../../server/internal/services/themes/builtins.v1.json';

const chartColorKeys = ['chart1', 'chart2', 'chart3', 'chart4', 'chart5'] as const;
const minimumChartChroma = 0.05;
const minimumChartColorDistance = 0.1;

function chartColorCoordinates(value: string) {
	const match = /^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(value);
	if (!match) throw new Error(`Expected an OKLCH chart color, received ${value}`);
	const lightness = Number(match[1]);
	const chroma = Number(match[2]);
	const hue = Number(match[3]);
	const radians = (hue * Math.PI) / 180;
	return {
		lightness,
		chroma,
		a: chroma * Math.cos(radians),
		b: chroma * Math.sin(radians)
	};
}

function chartColorDistance(
	first: ReturnType<typeof chartColorCoordinates>,
	second: ReturnType<typeof chartColorCoordinates>
) {
	return Math.hypot(first.lightness - second.lightness, first.a - second.a, first.b - second.b);
}

describe('built-in themes', () => {
	it('keeps every built-in action readable through the strongest dither texture tier', () => {
		for (const { id, schemes } of BUILT_IN_THEMES) {
			for (const scheme of ['light', 'dark'] as const) {
				const colors = schemes[scheme]!.colors;
				for (const intent of ['actionFocal', 'actionPrimary', 'actionOrdinary'] as const) {
					const ink = colors[`${intent}Ink`];
					for (const state of [intent, `${intent}Hover`, `${intent}Active`] as const) {
						const textured = `color-mix(in srgb, ${ink} 16%, ${colors[state]})`;
						expect(
							themeColorContrastRatio(ink, textured),
							`${id} ${scheme} ${state}`
						).toBeGreaterThanOrEqual(4.5);
						const textureContrast = themeColorContrastRatio(colors[state], textured)!;
						expect(textureContrast, `${id} ${scheme} ${state}`).toBeGreaterThanOrEqual(1.18);
						expect(textureContrast, `${id} ${scheme} ${state}`).toBeLessThanOrEqual(1.8);
					}
				}
			}
		}
	});

	it('matches the canonical v1 fixture consumed by the Go service', () => {
		expect(canonicalBuiltIns).toEqual(
			JSON.parse(
				JSON.stringify({
					revision: BUILT_IN_REVISION,
					styles: BUILT_IN_STYLES,
					colors: BUILT_IN_COLORS
				})
			)
		);
	});

	it('offers every style in every colour and every tone it can wear', () => {
		expect(BUILT_IN_THEMES).toHaveLength(
			BUILT_IN_STYLES.reduce((total, style) => total + 1 + style.tones.length, 0) *
				BUILT_IN_COLORS.length
		);
		for (const scheme of ['light', 'dark'] as const) {
			const own = resolveBuiltInTheme('editorial-rose', scheme);
			const gray = resolveBuiltInTheme('editorial-rose-gray', scheme);
			expect(gray.source).toBe('builtin');
			expect(gray.manifest.colors.canvas).not.toBe(own.manifest.colors.canvas);
			expect(gray.manifest.colors.canvas).toMatch(/^oklch\([\d.]+ 0 0\)$/);
			expect(gray.manifest.colors.actionFocal).toBe(own.manifest.colors.actionFocal);
			expect(gray.manifest.typography).toEqual(own.manifest.typography);
		}
		expect(resolveBuiltInTheme('flat-blue-slate', 'light').source).toBe('fallback');
		const flatBlue = resolveBuiltInTheme('flat-blue', 'light');
		expect(flatBlue.source).toBe('builtin');
		expect(flatBlue.name).toBe('Flat · Blue');
		expect(flatBlue.manifest.components.card).toBe('flat');
		expect(flatBlue.manifest.colors.actionFocal).toBe(
			BUILT_IN_COLORS.find((color) => color.id === 'blue')!.schemes.light.actionFocal
		);
	});

	it('gives every built-in scheme five chromatic, distinguishable chart series', () => {
		for (const theme of BUILT_IN_THEMES) {
			for (const scheme of theme.supportedSchemes) {
				const colors = theme.schemes[scheme]!.colors;
				const chartColors = chartColorKeys.map((key) => ({
					key,
					...chartColorCoordinates(colors[key])
				}));

				for (const [index, color] of chartColors.entries()) {
					expect(
						color.chroma,
						`${theme.id} ${scheme} chart${index + 1} must remain a data color, not gray`
					).toBeGreaterThanOrEqual(minimumChartChroma);
					const chartColor = colors[color.key];
					for (const background of ['canvas', 'surface'] as const) {
						expect(
							themeColorContrastRatio(chartColor, colors[background], colors.canvas),
							`${theme.id} ${scheme} chart${index + 1} must remain visible against ${background}`
						).toBeGreaterThanOrEqual(3);
					}
				}
				for (const [index, color] of chartColors.entries()) {
					for (let otherIndex = index + 1; otherIndex < chartColors.length; otherIndex += 1) {
						expect(
							chartColorDistance(color, chartColors[otherIndex]!),
							`${theme.id} ${scheme} chart${index + 1} and chart${otherIndex + 1} must remain distinguishable`
						).toBeGreaterThanOrEqual(minimumChartColorDistance);
					}
				}
			}
		}
	});

	it('falls back to the complete default scheme for a retired built-in', () => {
		const retired = resolveBuiltInTheme('workshop', 'light');
		const expected = DEFAULT_BUILT_IN_THEME.schemes.light!;

		expect(retired.source).toBe('fallback');
		expect(retired.id).toBe('dither-orange');
		expect(retired.fallbackReason).toBe('missing-theme');
		expect(retired.manifest).toEqual(expected);
		expect(retired.manifest).not.toBe(expected);
	});
});

describe('theme manifest value validation', () => {
	// The runtime applies an exact copy of the default manifest without loading
	// the validator, so every built-in must pass it here.
	it('accepts every built-in scheme', () => {
		for (const theme of BUILT_IN_THEMES) {
			for (const scheme of theme.supportedSchemes) {
				expect(
					isCompleteThemeSchemeManifest(theme.schemes[scheme], scheme),
					`${theme.id} ${scheme}`
				).toBe(true);
			}
		}
	});

	it('uses CSS Color syntax instead of accepting color-shaped strings', () => {
		expect(isSafeThemeColor('oklch(0.62 0.18 255 / 0.8)')).toBe(true);
		expect(
			isSafeThemeColor('color-mix(in oklch, oklch(0.62 0.18 255) 80%, oklch(0.2 0.01 255))')
		).toBe(true);
		expect(isSafeThemeColor('rgb(foo)')).toBe(false);
		expect(isSafeThemeColor('oklch(bad)')).toBe(false);
		expect(isSafeThemeColor('color-mix(in oklch, red)')).toBe(false);
	});

	it('enforces readable type and usable shell minima', () => {
		const tinyBody = resolveBuiltInTheme('dither-orange', 'light').manifest;
		tinyBody.typography.body.size = '0.5rem';
		expect(isSafeThemeSchemeManifestValues(tinyBody)).toBe(false);

		const shortHeader = resolveBuiltInTheme('dither-orange', 'light').manifest;
		shortHeader.shell.headerHeight = '2rem';
		expect(isSafeThemeSchemeManifestValues(shortHeader)).toBe(false);
	});

	it('keeps semantic text pairs readable and status colors distinct', () => {
		const unreadableSelection = resolveBuiltInTheme('dither-orange', 'light').manifest;
		unreadableSelection.colors.selectionInk = unreadableSelection.colors.selection;
		expect(isSafeThemeSchemeManifestValues(unreadableSelection)).toBe(false);

		const indistinguishableStatus = resolveBuiltInTheme('dither-orange', 'light').manifest;
		indistinguishableStatus.colors.info = indistinguishableStatus.colors.success;
		expect(isSafeThemeSchemeManifestValues(indistinguishableStatus)).toBe(false);
	});

	it('rejects unreadable focal, destructive and link hover text independently', () => {
		const control = resolveBuiltInTheme('dither-orange', 'light').manifest;
		expect(isSafeThemeSchemeManifestValues(control), 'original palette control').toBe(true);
		for (const [background, ink] of [
			['actionFocalHover', 'actionFocalInk'],
			['actionDestructiveHover', 'actionDestructiveInk'],
			['canvas', 'actionLinkHover']
		] as const) {
			const unreadable = structuredClone(control);
			if (ink === 'actionLinkHover') unreadable.colors[ink] = unreadable.colors[background];
			else unreadable.colors[background] = unreadable.colors[ink];
			expect(
				themeColorContrastRatio(unreadable.colors[ink], unreadable.colors[background]),
				`${background} contrast control`
			).toBeCloseTo(1);
			expect(
				isSafeThemeSchemeManifestValues(unreadable),
				`${background}/${ink} unreadable hover`
			).toBe(false);
		}
	});

	it('keeps focus visible and destructive actions semantically distinct', () => {
		const invisibleFocus = resolveBuiltInTheme('dither-orange', 'light').manifest;
		invisibleFocus.colors.focus = invisibleFocus.colors.canvas;
		expect(isSafeThemeSchemeManifestValues(invisibleFocus)).toBe(false);

		const unsafeDestructive = resolveBuiltInTheme('dither-orange', 'light').manifest;
		unsafeDestructive.colors.actionDestructive = unsafeDestructive.colors.actionPrimary;
		unsafeDestructive.colors.actionDestructiveHover = unsafeDestructive.colors.actionPrimaryHover;
		unsafeDestructive.colors.actionDestructiveActive = unsafeDestructive.colors.actionPrimaryActive;
		unsafeDestructive.colors.actionDestructiveInk = unsafeDestructive.colors.actionPrimaryInk;
		expect(isSafeThemeSchemeManifestValues(unsafeDestructive)).toBe(false);
	});

	it('rejects a custom Dither button recipe when its texture makes the label unreadable', () => {
		const manifest = resolveBuiltInTheme('dither-orange', 'light').manifest;
		manifest.components.button = 'solid';
		manifest.colors.actionFocal = 'oklch(0.55 0.155 45)';
		manifest.colors.actionFocalHover = 'oklch(0.53 0.155 45)';
		manifest.colors.actionFocalActive = 'oklch(0.51 0.15 45)';
		expect(isSafeThemeSchemeManifestValues(manifest)).toBe(true);
		manifest.components.button = 'dither';
		expect(isSafeThemeSchemeManifestValues(manifest)).toBe(false);
	});

	it('rejects a readable custom palette whose dither cells have indistinguishable luminance', () => {
		const manifest = resolveBuiltInTheme('dither-orange', 'light').manifest;
		Object.assign(manifest.colors, {
			actionFocal: '#7309cb',
			actionFocalHover: '#6b08b5',
			actionFocalActive: '#6007a5',
			actionFocalInk: '#6bdd0a'
		});
		manifest.components.button = 'solid';
		expect(isSafeThemeSchemeManifestValues(manifest)).toBe(true);
		manifest.components.button = 'dither';
		expect(isSafeThemeSchemeManifestValues(manifest)).toBe(false);
	});
});
