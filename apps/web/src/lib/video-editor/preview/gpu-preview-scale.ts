/**
 * How much of the canvas a layer side spans, in quarter steps so an animated zoom rarely resizes.
 * A clip that is punched in or cropped to fill spans more than the whole canvas.
 */
export function layerCanvasShare(
	layerSize: number | undefined,
	canvasSize: number,
	layerScale = 1
): number {
	const share = ((layerSize ?? canvasSize) / canvasSize) * Math.abs(layerScale);
	return Number.isFinite(share) ? Math.max(0.25, Math.ceil(share * 4 - 0.001) / 4) : 1;
}

/** The share of the source pixels a graded layer needs to look sharp at the size of the preview. */
export function gpuPreviewScale(
	source: { width: number; height: number },
	preview: { width?: number; height?: number },
	share: { x: number; y: number }
): number {
	if (!preview.width || !preview.height) return 1;
	return Math.min(
		1,
		Math.max((preview.width * share.x) / source.width, (preview.height * share.y) / source.height)
	);
}
