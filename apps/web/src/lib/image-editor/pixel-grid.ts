import type { SelectionPoint } from './selection';

export interface ImageEditorPixelGrid {
	data: Uint8ClampedArray;
	width: number;
	height: number;
	centerPixel: Uint8ClampedArray;
}

export function imageEditorPixelGrid(
	image: Pick<ImageData, 'data' | 'width' | 'height'>,
	point: SelectionPoint,
	radius = 4
): ImageEditorPixelGrid {
	const safeRadius = Math.max(1, Math.min(16, Math.floor(radius)));
	const size = safeRadius * 2 + 1;
	const data = new Uint8ClampedArray(size * size * 4);
	const centerX = Math.floor(point.x);
	const centerY = Math.floor(point.y);
	for (let outputY = 0; outputY < size; outputY++) {
		const sourceY = centerY + outputY - safeRadius;
		if (sourceY < 0 || sourceY >= image.height) continue;
		for (let outputX = 0; outputX < size; outputX++) {
			const sourceX = centerX + outputX - safeRadius;
			if (sourceX < 0 || sourceX >= image.width) continue;
			const sourceOffset = (sourceY * image.width + sourceX) * 4;
			const outputOffset = (outputY * size + outputX) * 4;
			data.set(image.data.subarray(sourceOffset, sourceOffset + 4), outputOffset);
		}
	}
	const centerOffset = (safeRadius * size + safeRadius) * 4;
	return {
		data,
		width: size,
		height: size,
		centerPixel: data.slice(centerOffset, centerOffset + 4)
	};
}
