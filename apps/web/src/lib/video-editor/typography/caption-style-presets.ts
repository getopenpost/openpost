/**
 * Named caption recipes and canvas-relative layout, adapted from FreeCut (MIT). Font sizes follow
 * the shorter canvas side. Vertical canvases use each preset's portrait layout, which keeps the
 * text between the TikTok, Reels and Shorts top bar, action column and caption band.
 */

import type { ItemTransform, TextStyleFields, TimelineItem } from '../project/types';

export type CaptionStylePresetId =
	| 'netflix'
	| 'youtube'
	| 'bold-yellow'
	| 'minimal-stroke'
	| 'tiktok';

export interface CaptionStylePatch extends TextStyleFields {
	transform?: ItemTransform;
}

interface CaptionLayout {
	/** Of the shorter canvas side. */
	fontSizeRatio: number;
	/** Offset of the box centre from the canvas centre, of the canvas height. */
	yRatio: number;
	widthRatio: number;
	heightRatio: number;
}

export interface CaptionStylePreset {
	id: CaptionStylePresetId;
	label: string;
	style: TextStyleFields;
	layout: CaptionLayout;
	/** Taller-than-wide canvases: centred just below the middle, clear of the platform UI. */
	portrait: CaptionLayout;
}

export const CAPTION_STYLE_PRESETS = [
	{
		id: 'netflix',
		label: 'Netflix',
		style: {
			fontFamily: 'Inter',
			fontWeight: 600,
			fontStyle: 'normal',
			underline: false,
			color: '#ffffff',
			backgroundColor: 'rgba(0, 0, 0, 0.55)',
			backgroundFit: 'content',
			borderRadius: 4,
			textAlign: 'center',
			verticalAlign: 'middle',
			lineHeight: 1.15,
			letterSpacing: 0,
			paddingX: 12,
			paddingY: 12,
			textShadow: {
				offsetX: 0,
				offsetY: 2,
				blur: 6,
				color: 'rgba(0, 0, 0, 0.6)'
			},
			strokeWidth: 0,
			strokeColor: '#000000'
		},
		layout: {
			fontSizeRatio: 0.04,
			yRatio: 0.36,
			widthRatio: 0.7,
			heightRatio: 0.16
		},
		portrait: {
			fontSizeRatio: 0.05,
			yRatio: 0.15,
			widthRatio: 0.7,
			heightRatio: 0.12
		}
	},
	{
		id: 'youtube',
		label: 'YouTube',
		style: {
			fontFamily: 'Roboto',
			fontWeight: 500,
			fontStyle: 'normal',
			underline: false,
			color: '#ffffff',
			backgroundColor: undefined,
			backgroundFit: 'content',
			borderRadius: 0,
			textAlign: 'center',
			verticalAlign: 'middle',
			lineHeight: 1.2,
			letterSpacing: 0,
			paddingX: 0,
			paddingY: 0,
			textShadow: {
				offsetX: 0,
				offsetY: 4,
				blur: 14,
				color: 'rgba(0, 0, 0, 0.85)'
			},
			strokeWidth: 0,
			strokeColor: '#000000'
		},
		layout: {
			fontSizeRatio: 0.045,
			yRatio: 0.34,
			widthRatio: 0.85,
			heightRatio: 0.18
		},
		portrait: {
			fontSizeRatio: 0.055,
			yRatio: 0.15,
			widthRatio: 0.7,
			heightRatio: 0.13
		}
	},
	{
		id: 'bold-yellow',
		label: 'Bold Yellow',
		style: {
			fontFamily: 'Roboto Slab',
			fontWeight: 700,
			fontStyle: 'normal',
			underline: false,
			color: '#FFD400',
			backgroundColor: undefined,
			backgroundFit: 'content',
			borderRadius: 0,
			textAlign: 'center',
			verticalAlign: 'middle',
			lineHeight: 1.1,
			letterSpacing: 0,
			paddingX: 0,
			paddingY: 0,
			textShadow: {
				offsetX: 0,
				offsetY: 3,
				blur: 5,
				color: 'rgba(0, 0, 0, 1)'
			},
			strokeWidth: 1.5,
			strokeColor: '#000000'
		},
		layout: {
			fontSizeRatio: 0.05,
			yRatio: 0.38,
			widthRatio: 0.85,
			heightRatio: 0.18
		},
		portrait: {
			fontSizeRatio: 0.06,
			yRatio: 0.15,
			widthRatio: 0.7,
			heightRatio: 0.13
		}
	},
	{
		id: 'minimal-stroke',
		label: 'Outlined',
		style: {
			fontFamily: 'Manrope',
			fontWeight: 500,
			fontStyle: 'normal',
			underline: false,
			color: '#ffffff',
			backgroundColor: undefined,
			backgroundFit: 'content',
			borderRadius: 0,
			textAlign: 'center',
			verticalAlign: 'middle',
			lineHeight: 1.2,
			letterSpacing: 0,
			paddingX: 0,
			paddingY: 0,
			textShadow: undefined,
			strokeWidth: 1,
			strokeColor: '#000000'
		},
		layout: {
			fontSizeRatio: 0.04,
			yRatio: 0.34,
			widthRatio: 0.85,
			heightRatio: 0.16
		},
		portrait: {
			fontSizeRatio: 0.055,
			yRatio: 0.15,
			widthRatio: 0.7,
			heightRatio: 0.12
		}
	},
	{
		id: 'tiktok',
		label: 'TikTok',
		style: {
			fontFamily: 'Anton',
			fontWeight: 400,
			fontStyle: 'normal',
			underline: false,
			color: '#ffffff',
			backgroundColor: undefined,
			backgroundFit: 'content',
			borderRadius: 0,
			textAlign: 'center',
			verticalAlign: 'middle',
			lineHeight: 1.05,
			letterSpacing: 1,
			paddingX: 0,
			paddingY: 0,
			textShadow: {
				offsetX: 0,
				offsetY: 4,
				blur: 8,
				color: 'rgba(0, 0, 0, 0.9)'
			},
			strokeWidth: 2,
			strokeColor: '#000000'
		},
		layout: {
			fontSizeRatio: 0.075,
			yRatio: 0,
			widthRatio: 0.9,
			heightRatio: 0.22
		},
		portrait: {
			fontSizeRatio: 0.075,
			yRatio: 0.13,
			widthRatio: 0.7,
			heightRatio: 0.14
		}
	}
] as const satisfies readonly CaptionStylePreset[];

export const DEFAULT_CAPTION_STYLE_PRESET_ID: CaptionStylePresetId = 'netflix';
/** Vertical video starts bold and large, the way short-form captions read. */
export const VERTICAL_CAPTION_STYLE_PRESET_ID: CaptionStylePresetId = 'tiktok';

export function isPortraitCanvas(canvasWidth: number, canvasHeight: number): boolean {
	return canvasHeight > canvasWidth;
}

/** The preset new captions use: the editor default, or the vertical style on vertical canvases. */
export function defaultCaptionStylePresetFor(
	canvasWidth: number,
	canvasHeight: number,
	landscapeDefault: CaptionStylePresetId
): CaptionStylePresetId {
	return isPortraitCanvas(canvasWidth, canvasHeight)
		? VERTICAL_CAPTION_STYLE_PRESET_ID
		: landscapeDefault;
}

/** Vertical captions read best a few words at a time. */
export function defaultCaptionCueLayout(
	canvasWidth: number,
	canvasHeight: number
): { wordsPerLine?: number; maxLines?: number } {
	return isPortraitCanvas(canvasWidth, canvasHeight) ? { wordsPerLine: 3, maxLines: 2 } : {};
}

/** Average glyph advance of caption fonts, of the font size. Errs wide so lines never re-wrap. */
const CAPTION_GLYPH_EM = 0.55;
/** Comfortable reading length when the box is wide. */
const CAPTION_READABLE_CHARS = 32;

/**
 * Characters that fit one caption line of a styled caption box, so the cue builder breaks lines
 * where the renderer would and "Lines: 2" never shows three. Undefined without a size or width.
 */
export function captionMaxCharsPerLine(
	item: Pick<TimelineItem, 'fontSize' | 'transform' | 'paddingX' | 'letterSpacing'>
): number | undefined {
	const fontSize = item.fontSize;
	const width = item.transform?.width;
	if (!fontSize || fontSize <= 0 || !width || width <= 0) return undefined;
	const usable = width - 2 * Math.max(0, item.paddingX ?? 0);
	const advance = fontSize * CAPTION_GLYPH_EM + Math.max(0, item.letterSpacing ?? 0);
	return Math.max(8, Math.min(CAPTION_READABLE_CHARS, Math.floor(usable / advance)));
}

export function captionStylePresetById(id: CaptionStylePresetId): CaptionStylePreset {
	return (
		CAPTION_STYLE_PRESETS.find((preset) => preset.id === id) ??
		CAPTION_STYLE_PRESETS.find((preset) => preset.id === DEFAULT_CAPTION_STYLE_PRESET_ID)!
	);
}

export function resolveCaptionStylePatch(
	preset: CaptionStylePreset,
	canvasWidth: number,
	canvasHeight: number,
	baseTransform?: ItemTransform
): CaptionStylePatch {
	const layout = isPortraitCanvas(canvasWidth, canvasHeight) ? preset.portrait : preset.layout;
	return {
		...preset.style,
		fontAssetId: undefined,
		fontSize: Math.max(8, Math.round(Math.min(canvasWidth, canvasHeight) * layout.fontSizeRatio)),
		transform: {
			...baseTransform,
			x: baseTransform?.x ?? 0,
			y: Math.round(canvasHeight * layout.yRatio),
			width: Math.round(canvasWidth * layout.widthRatio),
			height: Math.round(canvasHeight * layout.heightRatio),
			rotation: baseTransform?.rotation ?? 0,
			opacity: baseTransform?.opacity ?? 1
		}
	};
}

function shadowsMatch(
	left: TimelineItem['textShadow'],
	right: TimelineItem['textShadow']
): boolean {
	if (left === right) return true;
	return (
		left !== undefined &&
		right !== undefined &&
		left.offsetX === right.offsetX &&
		left.offsetY === right.offsetY &&
		left.blur === right.blur &&
		left.color === right.color
	);
}

function stylesMatch(item: TimelineItem, expected: CaptionStylePatch): boolean {
	return (
		item.fontFamily === expected.fontFamily &&
		item.fontSize === expected.fontSize &&
		item.fontWeight === expected.fontWeight &&
		item.fontStyle === expected.fontStyle &&
		item.underline === expected.underline &&
		item.color === expected.color &&
		item.backgroundColor === expected.backgroundColor &&
		item.backgroundFit === expected.backgroundFit &&
		item.borderRadius === expected.borderRadius &&
		item.textAlign === expected.textAlign &&
		item.verticalAlign === expected.verticalAlign &&
		item.lineHeight === expected.lineHeight &&
		item.letterSpacing === expected.letterSpacing &&
		item.paddingX === expected.paddingX &&
		item.paddingY === expected.paddingY &&
		item.strokeWidth === expected.strokeWidth &&
		item.strokeColor === expected.strokeColor &&
		shadowsMatch(item.textShadow, expected.textShadow) &&
		item.transform?.y === expected.transform?.y &&
		item.transform?.width === expected.transform?.width &&
		item.transform?.height === expected.transform?.height
	);
}

export function detectActiveCaptionPreset(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number
): CaptionStylePreset | null {
	for (const preset of CAPTION_STYLE_PRESETS) {
		const expected = resolveCaptionStylePatch(preset, canvasWidth, canvasHeight, item.transform);
		if (stylesMatch(item, expected)) return preset;
	}
	return null;
}
