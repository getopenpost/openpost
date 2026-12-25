import { describe, expect, it } from 'vitest';
import { defaultImageAdjustments } from './document';
import { swappedPicture } from './picture-swap';
import type { ImageEditorLayer } from './types';

function picture(fit: 'cover' | 'contain'): ImageEditorLayer {
	return {
		id: 'photo',
		type: 'image',
		name: 'old.png',
		visible: true,
		locked: false,
		opacity: 0.8,
		transform: {
			x: 100,
			y: 200,
			width: 400,
			height: 400,
			rotation: 5,
			flip_x: false,
			flip_y: false
		},
		erase_mask: { source_width: 400, source_height: 400, strokes: [], spans: [] },
		image: {
			media_id: 'old',
			source_width: 400,
			source_height: 400,
			fit,
			adjustments: defaultImageAdjustments(),
			crop: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 }
		}
	};
}

const wide = { id: 'next', name: 'next.png', width: 1000, height: 500 };

describe('swapping a picture', () => {
	it('fills the same frame with the middle of the new picture', () => {
		const old = picture('cover');
		const next = swappedPicture(old, wide);
		expect(next.transform).toEqual(old.transform);
		// A square frame takes half the width of a 2:1 picture.
		expect(next.image).toMatchObject({
			media_id: 'next',
			source_width: 1000,
			source_height: 500,
			crop: { x: 0.25, y: 0, width: 0.5, height: 1 }
		});
		expect(next).toMatchObject({ name: 'next.png', erase_mask: undefined });
		expect(next.opacity).toBeUndefined();
	});

	it('keeps the proportions of a picture shown whole, centred on the old one', () => {
		const next = swappedPicture(picture('contain'), wide);
		expect(next.transform).toMatchObject({ x: 100, y: 300, width: 400, height: 200, rotation: 5 });
		expect(next.image!.crop).toEqual({ x: 0, y: 0, width: 1, height: 1 });
	});
});
