import { expect, it } from 'vitest';
import type { ImageEditorDocument, ImageEditorPage } from './types';
import { withImageEditorScaledPageCanvas } from './static-renderer';

it('covers the page with a gradient up to its last pixel', async () => {
	const page: ImageEditorPage = {
		id: 'page',
		name: 'Page 1',
		background_color: '#ffffff',
		background: {
			type: 'gradient',
			opacity: 1,
			gradient: {
				type: 'linear',
				start: { x: 0, y: 0 },
				end: { x: 1, y: 1 },
				reverse: false,
				stops: [
					{ offset: 0, color: '#400000' },
					{ offset: 1, color: '#400000' }
				]
			}
		},
		layers: []
	};
	const document: ImageEditorDocument = {
		schema_version: 2,
		title: 'Gradient',
		preset_key: 'custom',
		width_px: 320,
		height_px: 180,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 1, matte_color: '#ffffff' },
		pages: [page]
	};
	const corners = await withImageEditorScaledPageCanvas(document, page, 320, (canvas) => {
		const context = canvas.getContext('2d')!;
		return [
			[0, 0],
			[319, 0],
			[0, 179],
			[319, 179]
		].map(([x, y]) => [...context.getImageData(x!, y!, 1, 1).data]);
	});
	expect(corners).toEqual(Array(4).fill([64, 0, 0, 255]));
});
