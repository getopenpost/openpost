import type { ImageEditorDocument, ImageEditorPage } from './types';

export function imageEditorPageDimensions(
	document: Pick<ImageEditorDocument, 'width_px' | 'height_px'>,
	page: Pick<ImageEditorPage, 'width_px' | 'height_px'>
) {
	return {
		width: page.width_px ?? document.width_px,
		height: page.height_px ?? document.height_px
	};
}

export function fitSourceSize(width: number, height: number) {
	if (!(width > 0 && height > 0)) return { width: 1080, height: 1080 };
	const scale = Math.min(1, 4096 / width, 4096 / height, Math.sqrt(25_000_000 / (width * height)));
	return {
		width: Math.max(64, Math.round(width * scale)),
		height: Math.max(64, Math.round(height * scale))
	};
}
