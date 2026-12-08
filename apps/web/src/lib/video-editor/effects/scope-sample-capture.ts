export interface ScopeSampleCapture {
	canvas: OffscreenCanvas;
	/** The sampled pixels, read only when requested. */
	image: ImageData | null;
}

/**
 * Downscale a frame into a fresh canvas for the color scopes. Returns null when
 * the browser cannot draw or read the source, such as a tainted canvas.
 */
export function captureScopeSample(
	source: CanvasImageSource,
	width: number,
	height: number,
	readPixels = false
): ScopeSampleCapture | null {
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d', { willReadFrequently: readPixels });
	if (!context) return null;
	try {
		context.drawImage(source, 0, 0, width, height);
		return { canvas, image: readPixels ? context.getImageData(0, 0, width, height) : null };
	} catch {
		return null;
	}
}
