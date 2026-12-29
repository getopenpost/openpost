/* What the actions need from the browser: measured text, loaded fonts and rendered pixels. */
import { openPostDesignFonts } from '#lib/design-fonts.ts';
import { loadBundledFontStylesheets } from '#lib/themes/bundled-fonts.ts';
import { hasRegisteredImageEditorTextFont, imageEditorTextFontFamily } from '../fonts';
import { measureImageEditorText } from '../text-layout';
import { withImageEditorScaledPageCanvas } from '../static-renderer';
import type { ImageEditorDocument, ImageEditorPage, ImageEditorTextValue } from '../types';
import { checkImageDesign, type Backdrop, type DesignCheck } from './check';
import type { TextMeasurer } from './types';

const BACKDROP_MAX_EDGE = 360;

/** Loads fonts before measuring; an unloaded font would measure as its fallback. */
export async function loadImageTextMeasurer(
	texts: Pick<
		ImageEditorTextValue,
		'font_family' | 'font_asset_id' | 'font_weight' | 'font_style'
	>[]
): Promise<TextMeasurer> {
	const fabric = await import('fabric');
	await loadBundledFontStylesheets(
		texts.filter((text) => !text.font_asset_id).map((text) => imageEditorTextFontFamily(text))
	).catch(() => undefined);
	const faces = new Set(
		texts.map(
			(text) =>
				`${text.font_style ?? 'normal'} ${text.font_weight} 16px "${imageEditorTextFontFamily(text)}"`
		)
	);
	await Promise.all(
		[...faces].map((face) => globalThis.document.fonts.load(face).catch(() => undefined))
	);
	fabric.cache.clearFontCache();
	return (text, width) => measureImageEditorText(fabric, text, width);
}

export function documentTexts(document: ImageEditorDocument): ImageEditorTextValue[] {
	return document.pages.flatMap((page) =>
		page.layers.flatMap((layer) => (layer.text ? [layer.text] : []))
	);
}

function fontMissing(text: ImageEditorTextValue): boolean {
	if (text.font_asset_id) return !hasRegisteredImageEditorTextFont(text);
	return !openPostDesignFonts.some((font) => font.family === text.font_family);
}

async function renderBackdrop(
	document: ImageEditorDocument,
	page: ImageEditorPage,
	signal?: AbortSignal
): Promise<Backdrop | null> {
	return await withImageEditorScaledPageCanvas(
		document,
		page,
		BACKDROP_MAX_EDGE,
		(canvas) => {
			const context = canvas.getContext('2d');
			if (!context || canvas.width <= 0 || canvas.height <= 0) return null;
			const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
			return { width: canvas.width, height: canvas.height, data };
		},
		signal
	);
}

/** Checks a design as it is, with real fonts and pixels. */
export async function checkOpenImageDesign(
	document: ImageEditorDocument,
	pageIDs?: string[],
	signal?: AbortSignal
): Promise<DesignCheck[]> {
	if (signal?.aborted) return [];
	const measure = await loadImageTextMeasurer(documentTexts(document));
	if (signal?.aborted) return [];
	return checkImageDesign(document, {
		pageIDs,
		signal,
		measure,
		fontMissing,
		// A page whose picture is missing cannot be drawn; the other checks still count.
		backdrop: (copy, page, stepSignal) => renderBackdrop(copy, page, stepSignal).catch(() => null)
	});
}
