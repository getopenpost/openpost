/**
 * "Apply brand": recolors and re-fonts a design from the workspace brand kit by role.
 *
 * Each page's colors are read as roles against that page's own background:
 * - the page background (and fills that match it) becomes the brand background;
 * - saturated colors and non-background shape fields become brand accents, in order of
 *   first appearance, so a template's one accent maps to the brand's main accent;
 * - neutral text and rules become the brand text color, or a muted mix of it when the
 *   source was a secondary gray;
 * - text sitting on an accent field takes whichever brand color reads best on that accent;
 * - text already in a brand color keeps it, and no text ends below WCAG contrast on the new page
 *   background (4.5:1, or 3:1 at headline size); it falls back to the brand text color.
 * Text layers take the largest brand text style when they are headline-sized for their page and
 * the smallest otherwise. Images, gradients, background images and locked layers are kept.
 */
import { hexToRGB, parseHexColor, rgbToHex } from '@openpost/ui/color';
import { imageEditorPageDimensions } from './page-dimensions';
import type {
	ImageEditorBrandKit,
	ImageEditorBrandTextStyle,
	ImageEditorDocument,
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorTextValue
} from './types';

export interface ImageEditorBrandPalette {
	background: string;
	text: string;
	muted: string;
	accents: string[];
}

export interface ImageEditorBrandPaletteVariation {
	id: 'light' | 'dark' | 'bold';
	palette: ImageEditorBrandPalette;
}

interface FontChoice {
	font_family: string;
	font_asset_id?: string;
	font_weight: number;
	font_style: 'normal' | 'italic';
}

const LIGHT_INK = '#fafaf9';
const DARK_INK = '#1c1917';
const COLORED_CHROMA = 0.12;
/** Saturated colors above this chroma act as accents unless explicitly listed as brand backgrounds. */
const ACCENT_CHROMA = 0.25;
const SAME_AS_BACKGROUND_CONTRAST = 1.15;
/** Neutral ink below this share of the page's strongest ink contrast reads as secondary. */
const SECONDARY_INK_SHARE = 0.8;
/** Text at least this share of the page width is headline-sized. */
const HEADLINE_SHARE_OF_WIDTH = 0.05;
const BODY_TEXT_CONTRAST = 4.5;
const HEADLINE_TEXT_CONTRAST = 3;

/** True when the kit has anything Apply brand can use. */
export function imageEditorBrandKitCanApply(kit: ImageEditorBrandKit | null | undefined): boolean {
	return Boolean(
		kit && (kit.colors.length > 0 || kit.backgrounds.length > 0 || brandFontChoices(kit).heading)
	);
}

/**
 * Applies the brand to the given pages of a draft document in place and returns how many
 * values changed. `isLocked` keeps locked layers as they are.
 */
export function applyImageEditorBrand(
	document: ImageEditorDocument,
	kit: ImageEditorBrandKit,
	pageIDs: ReadonlySet<string>,
	isLocked: (layer: ImageEditorLayer, page: ImageEditorPage) => boolean = (layer) => layer.locked,
	paletteOverride?: ImageEditorBrandPalette
): number {
	const fonts = brandFontChoices(kit);
	const brandColors = new Set(
		uniqueColors([...kit.colors.map((color) => color.value), ...kit.backgrounds])
	);
	let changes = 0;
	const accentBySource = new Map<string, string>();
	for (const page of document.pages) {
		if (!pageIDs.has(page.id)) continue;
		const sourceBackground = pageSourceBackground(page);
		const palette = paletteOverride ?? imageEditorBrandPalette(kit, sourceBackground);
		const accentFor = (color: string): string => {
			const key = color.toLowerCase();
			let mapped = accentBySource.get(key);
			if (!mapped && palette) {
				mapped = palette.accents[accentBySource.size % palette.accents.length];
				accentBySource.set(key, mapped);
			}
			return mapped ?? color;
		};
		if (palette) changes += recolorPageBackground(page, palette.background);
		const strongInk = SECONDARY_INK_SHARE * strongestNeutralContrast(page, sourceBackground);
		const inkFor = (color: string): string =>
			palette
				? contrast(color, sourceBackground) >= strongInk
					? palette.text
					: palette.muted
				: color;
		const pageSize = imageEditorPageDimensions(document, page);
		const accentFields: { layer: ImageEditorLayer; color: string }[] = [];
		for (const layer of page.layers) {
			if (isLocked(layer, page)) continue;
			if (layer.shape && palette) {
				const fill = mapFillColor(layer, layer.shape.fill, sourceBackground, pageSize, {
					palette,
					accentFor,
					inkFor
				});
				const stroke =
					layer.shape.stroke.toLowerCase() === layer.shape.fill.toLowerCase()
						? fill
						: mapFillColor(layer, layer.shape.stroke, sourceBackground, pageSize, {
								palette,
								accentFor,
								inkFor
							});
				if (fill !== layer.shape.fill || stroke !== layer.shape.stroke) {
					layer.shape = { ...layer.shape, fill, stroke };
					changes++;
				}
				if (palette.accents.includes(fill) && fill !== palette.background) {
					accentFields.push({ layer, color: fill });
				}
			}
			if (layer.text) {
				const field = accentFieldUnder(layer, accentFields);
				const headline = layer.text.font_size >= pageSize.width * HEADLINE_SHARE_OF_WIDTH;
				const next = brandedText(layer.text, {
					palette,
					field,
					accentFor,
					inkFor,
					brandColors,
					minimumContrast: headline ? HEADLINE_TEXT_CONTRAST : BODY_TEXT_CONTRAST,
					font: headline ? fonts.heading : fonts.body
				});
				if (next) {
					layer.text = next;
					changes++;
				}
			}
		}
	}
	if (changes > 0) {
		document.brand_kit_id = kit.id;
		document.brand_kit_revision = kit.revision;
	}
	return changes;
}

/** The brand colors in their roles for a design whose page background is `sourceBackground`. */
export function imageEditorBrandPalette(
	kit: ImageEditorBrandKit,
	sourceBackground: string
): ImageEditorBrandPalette | null {
	const colors = uniqueColors(kit.colors.map((color) => color.value));
	const backgrounds = uniqueColors(kit.backgrounds);
	if (colors.length === 0 && backgrounds.length === 0) return null;
	const sourceLuminance = luminance(sourceBackground);
	const lowChroma = colors.filter((color) => chroma(color) < ACCENT_CHROMA);
	const background =
		backgrounds[0] ??
		(lowChroma.length > 0
			? [...lowChroma].sort(
					(left, right) =>
						Math.abs(luminance(left) - sourceLuminance) -
						Math.abs(luminance(right) - sourceLuminance)
				)[0]
			: sourceLuminance >= 0.45
				? LIGHT_INK
				: DARK_INK);
	return paletteForBackground(background, colors);
}

/** Previewable palette variations (role-matched, opposite polarity, and bold accent). */
export function imageEditorBrandPaletteVariations(
	kit: ImageEditorBrandKit,
	sourceBackground: string
): ImageEditorBrandPaletteVariation[] {
	const primary = imageEditorBrandPalette(kit, sourceBackground);
	if (!primary) return [];
	const colors = uniqueColors(kit.colors.map((color) => color.value));
	const lowChroma = colors.filter((color) => chroma(color) < ACCENT_CHROMA);
	const saturated = colors
		.filter((color) => chroma(color) >= ACCENT_CHROMA)
		.sort((left, right) => chroma(right) - chroma(left));

	const variations: ImageEditorBrandPaletteVariation[] = [];
	const seen = new Set<string>();
	const push = (id: ImageEditorBrandPaletteVariation['id'], palette: ImageEditorBrandPalette) => {
		const key = `${palette.background}|${palette.text}|${palette.accents[0] ?? ''}`;
		if (seen.has(key)) return;
		seen.add(key);
		variations.push({ id, palette });
	};

	const primaryIsLight = luminance(primary.background) >= 0.45;
	push(primaryIsLight ? 'light' : 'dark', primary);

	const alternateBg = primaryIsLight
		? ([...lowChroma]
				.sort((left, right) => luminance(left) - luminance(right))
				.find((color) => luminance(color) < 0.25) ?? DARK_INK)
		: ([...lowChroma]
				.sort((left, right) => luminance(right) - luminance(left))
				.find((color) => luminance(color) > 0.65) ?? LIGHT_INK);
	push(primaryIsLight ? 'dark' : 'light', paletteForBackground(alternateBg, colors));

	const boldBg = saturated.find((color) => color !== primary.background && color !== alternateBg);
	if (boldBg) {
		push('bold', paletteForBackground(boldBg, colors));
	}

	return variations;
}

function paletteForBackground(
	background: string,
	colors: readonly string[]
): ImageEditorBrandPalette {
	const others = colors.filter((color) => color !== background);
	const lowChromaOthers = others.filter((color) => chroma(color) < ACCENT_CHROMA);
	const text = readableOn(background, lowChromaOthers);
	const accents = others
		.filter((color) => color !== text)
		.sort((left, right) => chroma(right) - chroma(left));
	return {
		background,
		text,
		muted: mix(text, background, 0.3),
		accents: accents.length > 0 ? accents : [text]
	};
}

function brandedText(
	text: ImageEditorTextValue,
	context: {
		palette: ImageEditorBrandPalette | null;
		field: string | undefined;
		accentFor: (color: string) => string;
		inkFor: (color: string) => string;
		brandColors: ReadonlySet<string>;
		minimumContrast: number;
		font: FontChoice | undefined;
	}
): ImageEditorTextValue | null {
	const { palette, font } = context;
	const pageText = (source: string): string => {
		if (!palette) return source;
		const parsed = parseHexColor(source);
		const mapped =
			parsed && context.brandColors.has(parsed)
				? parsed
				: mapTextColor(source, context.accentFor, context.inkFor);
		return legibleOn(palette, mapped, context.minimumContrast);
	};
	let color = text.color;
	if (palette) {
		color = context.field
			? readableOn(context.field, [palette.background, palette.text, ...palette.accents])
			: pageText(text.color);
	}
	const runs = text.runs?.map((run) =>
		run.color && palette && !context.field ? { ...run, color: pageText(run.color) } : run
	);
	const next: ImageEditorTextValue = { ...text, color };
	if (runs) next.runs = runs;
	if (font) {
		next.font_family = font.font_family;
		next.font_asset_id = font.font_asset_id;
		next.font_weight = font.font_weight;
		next.font_style = font.font_style;
	}
	return JSON.stringify(next) === JSON.stringify(text) ? null : next;
}

function mapTextColor(
	color: string,
	accentFor: (color: string) => string,
	inkFor: (color: string) => string
): string {
	const parsed = parseHexColor(color);
	if (!parsed) return color;
	return chroma(parsed) >= COLORED_CHROMA ? accentFor(parsed) : inkFor(parsed);
}

function strongestNeutralContrast(page: ImageEditorPage, sourceBackground: string): number {
	let strongest = 1;
	for (const layer of page.layers) {
		const color = layer.text ? parseHexColor(layer.text.color) : null;
		if (color && chroma(color) < COLORED_CHROMA)
			strongest = Math.max(strongest, contrast(color, sourceBackground));
	}
	return strongest;
}

function mapFillColor(
	layer: ImageEditorLayer,
	color: string,
	sourceBackground: string,
	pageSize: { width: number; height: number },
	roles: {
		palette: ImageEditorBrandPalette;
		accentFor: (color: string) => string;
		inkFor: (color: string) => string;
	}
): string {
	const parsed = parseHexColor(color);
	if (!parsed) return color;
	if (contrast(parsed, sourceBackground) < SAME_AS_BACKGROUND_CONTRAST)
		return roles.palette.background;
	if (chroma(parsed) >= COLORED_CHROMA) return roles.accentFor(parsed);
	// A thin neutral rule reads as text; a neutral field reads as an accent block.
	const thin =
		Math.min(layer.transform.width, layer.transform.height) <
		Math.max(pageSize.width, pageSize.height) * 0.012;
	return thin ? roles.inkFor(parsed) : roles.accentFor(parsed);
}

function accentFieldUnder(
	layer: ImageEditorLayer,
	fields: readonly { layer: ImageEditorLayer; color: string }[]
): string | undefined {
	const x = layer.transform.x + layer.transform.width / 2;
	const y = layer.transform.y + layer.transform.height / 2;
	for (let index = fields.length - 1; index >= 0; index--) {
		const { transform } = fields[index].layer;
		if (
			x >= transform.x &&
			x <= transform.x + transform.width &&
			y >= transform.y &&
			y <= transform.y + transform.height
		)
			return fields[index].color;
	}
	return undefined;
}

function recolorPageBackground(page: ImageEditorPage, color: string): number {
	const type = page.background?.type ?? 'solid';
	if (type !== 'solid') return 0;
	const current = (page.background?.color ?? page.background_color ?? '').toLowerCase();
	if (current === color) return 0;
	page.background_color = color;
	page.background = { type: 'solid', color, opacity: page.background?.opacity ?? 1 };
	return 1;
}

function pageSourceBackground(page: ImageEditorPage): string {
	return (
		parseHexColor(
			page.background?.type === 'solid' && page.background.color
				? page.background.color
				: page.background_color || '#ffffff'
		) ?? '#ffffff'
	);
}

interface BrandFontChoices {
	heading?: FontChoice;
	body?: FontChoice;
}

export function brandFontChoices(kit: ImageEditorBrandKit): BrandFontChoices {
	if (kit.text_styles.length > 0) {
		const bySize = [...kit.text_styles].sort((left, right) => right.font_size - left.font_size);
		return { heading: styleFont(bySize[0]), body: styleFont(bySize[bySize.length - 1]) };
	}
	const font = kit.fonts[0];
	if (!font) return {};
	const choice: FontChoice = {
		font_family: font.family,
		font_asset_id: font.media_id,
		font_weight: font.weight,
		font_style: font.style
	};
	return { heading: choice, body: choice };
}

function styleFont(style: ImageEditorBrandTextStyle): FontChoice {
	return {
		font_family: style.font_family,
		font_asset_id: style.font_asset_id,
		font_weight: style.font_weight,
		font_style: style.font_style === 'italic' ? 'italic' : 'normal'
	};
}

function legibleOn(palette: ImageEditorBrandPalette, color: string, minimum: number): string {
	const parsed = parseHexColor(color);
	if (!parsed || contrast(parsed, palette.background) >= minimum) return color;
	if (contrast(palette.text, palette.background) >= minimum) return palette.text;
	return readableOn(palette.background, [palette.text, ...palette.accents]);
}

function readableOn(background: string, candidates: readonly string[]): string {
	const best = [...candidates].sort(
		(left, right) => contrast(right, background) - contrast(left, background)
	)[0];
	if (best && contrast(best, background) >= 4.5) return best;
	return contrast(LIGHT_INK, background) >= contrast(DARK_INK, background) ? LIGHT_INK : DARK_INK;
}

function uniqueColors(values: readonly string[]): string[] {
	const result: string[] = [];
	for (const value of values) {
		const parsed = parseHexColor(value.length === 9 ? value.slice(0, 7) : value);
		if (parsed && !result.includes(parsed)) result.push(parsed);
	}
	return result;
}

function channel(value: number): number {
	const normalized = value / 255;
	return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(color: string): number {
	const { r, g, b } = hexToRGB(color);
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrast(left: string, right: string): number {
	const [light, dark] = [luminance(left), luminance(right)].sort((a, b) => b - a);
	return (light + 0.05) / (dark + 0.05);
}

function chroma(color: string): number {
	const { r, g, b } = hexToRGB(color);
	return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}

function mix(from: string, to: string, amount: number): string {
	const a = hexToRGB(from);
	const b = hexToRGB(to);
	return rgbToHex({
		r: a.r + (b.r - a.r) * amount,
		g: a.g + (b.g - a.g) * amount,
		b: a.b + (b.b - a.b) * amount
	});
}
