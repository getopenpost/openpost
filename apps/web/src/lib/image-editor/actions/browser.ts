/* What the actions need from the browser: measured text, loaded fonts and rendered pixels. */
import { openPostDesignFonts } from '#lib/design-fonts.ts';
import { hasRegisteredImageEditorTextFont, imageEditorTextFontFamily } from '../fonts';
import { measureImageEditorText } from '../fabric-adapter';
import { renderImageEditorPage } from '../static-renderer';
import type { ImageEditorDocument, ImageEditorPage, ImageEditorTextValue } from '../types';
import { checkImageDesign, type Backdrop, type DesignCheck } from './check';
import type { TextMeasurer } from './types';

/** Loads fonts before measuring; an unloaded font would measure as its fallback. */
export async function loadImageTextMeasurer(
	texts: Pick<
		ImageEditorTextValue,
		'font_family' | 'font_asset_id' | 'font_weight' | 'font_style'
	>[]
): Promise<TextMeasurer> {
	const fabric = await import('fabric');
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
	page: ImageEditorPage
): Promise<Backdrop | null> {
	document.export_defaults = { format: 'png', quality: 1, matte_color: '#ffffff' };
	const { blob } = await renderImageEditorPage(document, page, 0);
	const bitmap = await createImageBitmap(blob);
	const scale = Math.min(1, 360 / Math.max(bitmap.width, bitmap.height));
	const canvas = new OffscreenCanvas(
		Math.max(1, Math.round(bitmap.width * scale)),
		Math.max(1, Math.round(bitmap.height * scale))
	);
	const context = canvas.getContext('2d');
	if (!context) return null;
	context.imageSmoothingQuality = 'high';
	context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	bitmap.close();
	const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
	return { width: canvas.width, height: canvas.height, data };
}

/** Checks a design as it is, with real fonts and pixels. */
export async function checkOpenImageDesign(
	document: ImageEditorDocument,
	pageIDs?: string[]
): Promise<DesignCheck[]> {
	return checkImageDesign(document, {
		pageIDs,
		measure: await loadImageTextMeasurer(documentTexts(document)),
		fontMissing,
		// A page whose picture is missing cannot be drawn; the other checks still count.
		backdrop: (copy, page) => renderBackdrop(copy, page).catch(() => null)
	});
}
