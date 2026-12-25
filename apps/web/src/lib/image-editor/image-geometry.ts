import type { ImageEditorLayer } from './types';

export interface ImageEditorImageGeometry {
	left: number;
	top: number;
	cropX: number;
	cropY: number;
	width: number;
	height: number;
	scaleX: number;
	scaleY: number;
}

export function computeImageGeometry(
	layer: Pick<ImageEditorLayer, 'transform' | 'image'>,
	sourceWidth: number,
	sourceHeight: number
): ImageEditorImageGeometry {
	if (!layer.image) throw new Error('Image geometry requires image data.');
	const crop = layer.image.crop;
	let cropX = clamp(crop.x, 0, 0.99) * sourceWidth;
	let cropY = clamp(crop.y, 0, 0.99) * sourceHeight;
	let cropWidth = clamp(crop.width, 0.01, 1 - crop.x) * sourceWidth;
	let cropHeight = clamp(crop.height, 0.01, 1 - crop.y) * sourceHeight;
	let left = layer.transform.x;
	let top = layer.transform.y;
	let scaleX = layer.transform.width / cropWidth;
	let scaleY = layer.transform.height / cropHeight;
	if (layer.image.fit === 'cover') {
		const targetRatio = layer.transform.width / Math.max(1, layer.transform.height);
		const sourceRatio = cropWidth / cropHeight;
		if (sourceRatio > targetRatio) {
			const nextWidth = cropHeight * targetRatio;
			cropX += (cropWidth - nextWidth) / 2;
			cropWidth = nextWidth;
		} else {
			const nextHeight = cropWidth / targetRatio;
			cropY += (cropHeight - nextHeight) / 2;
			cropHeight = nextHeight;
		}
		scaleX = layer.transform.width / cropWidth;
		scaleY = layer.transform.height / cropHeight;
	}
	if (layer.image.fit === 'contain') {
		const scale = Math.min(scaleX, scaleY);
		left += (layer.transform.width - cropWidth * scale) / 2;
		top += (layer.transform.height - cropHeight * scale) / 2;
		scaleX = scale;
		scaleY = scale;
	}
	return {
		left,
		top,
		cropX,
		cropY,
		width: cropWidth,
		height: cropHeight,
		scaleX,
		scaleY
	};
}

export function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}
