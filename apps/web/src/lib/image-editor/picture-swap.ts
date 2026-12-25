import { containSize, focusCrop } from './actions/layout';
import type { ImageEditorAnimation, ImageEditorLayer } from './types';

export interface SwapPicture {
	id: string;
	width: number;
	height: number;
	name?: string;
	animation?: ImageEditorAnimation;
}

/**
 * Another picture in the same place. The frame, look and effects stay; the old crop and the old
 * erased parts belonged to the old picture. A picture shown whole keeps its own proportions.
 */
export function swappedPicture(
	layer: ImageEditorLayer,
	picture: SwapPicture,
	focus?: Parameters<typeof focusCrop>[2]
): Partial<ImageEditorLayer> {
	const image = layer.image!;
	const source = {
		width: picture.width || image.source_width,
		height: picture.height || image.source_height
	};
	const box = layer.transform;
	const whole = image.fit === 'contain';
	const size = whole ? containSize(source, box) : box;
	return {
		name: picture.name || layer.name,
		erase_mask: undefined,
		image: {
			...image,
			media_id: picture.id,
			animation: picture.animation,
			source_width: source.width,
			source_height: source.height,
			intrinsic_pending: false,
			crop: whole ? { x: 0, y: 0, width: 1, height: 1 } : focusCrop(source, box, focus)
		},
		transform: {
			...box,
			x: box.x + (box.width - size.width) / 2,
			y: box.y + (box.height - size.height) / 2,
			width: size.width,
			height: size.height
		}
	};
}
