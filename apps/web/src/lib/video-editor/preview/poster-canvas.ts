// Adapted from FreeCut's effect and transition previews (MIT).
export type PreviewCanvas = HTMLCanvasElement | OffscreenCanvas;
export const POSTER_WIDTH = 160;
export const POSTER_HEIGHT = 90;

export function createHtmlCanvas(): HTMLCanvasElement | null {
	if (typeof document === 'undefined') return null;
	const canvas = document.createElement('canvas');
	canvas.width = POSTER_WIDTH;
	canvas.height = POSTER_HEIGHT;
	return canvas;
}

export function createOffscreenCanvas(): OffscreenCanvas | null {
	return typeof OffscreenCanvas === 'undefined'
		? null
		: new OffscreenCanvas(POSTER_WIDTH, POSTER_HEIGHT);
}

export function createPosterCanvas(): PreviewCanvas | null {
	return createHtmlCanvas() ?? createOffscreenCanvas();
}

// The next live preview reuses the renderer's canvas.
export function copyPosterCanvas(source: PreviewCanvas): PreviewCanvas | null {
	const copy = createPosterCanvas();
	const context = copy?.getContext('2d');
	if (!copy || !context) return null;
	context.drawImage(source, 0, 0, POSTER_WIDTH, POSTER_HEIGHT);
	return copy;
}
