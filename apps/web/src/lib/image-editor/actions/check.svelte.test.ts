import { describe, expect, it } from 'vitest';
import type { ImageEditorDocument, ImageEditorLayer } from '../types';
import { imageEditorPageDimensions } from '../page-dimensions';
import { withImageEditorScaledPageCanvas } from '../static-renderer';
import { checkOpenImageDesign, loadImageTextMeasurer } from './browser';
import { visibleBox } from './layout';

const base = { visible: true, locked: false, opacity: 1 };
const at = (x: number, y: number, width: number, height: number) => ({
	x,
	y,
	width,
	height,
	rotation: 0,
	flip_x: false,
	flip_y: false
});
const title: ImageEditorLayer = {
	...base,
	id: 'title',
	type: 'text',
	name: 'Title',
	transform: at(40, 60, 1200, 120),
	text: {
		text: 'COMPUTADORES',
		font_family: 'Anton',
		font_weight: 400,
		font_style: 'normal',
		// Small enough to fit in any fallback font.
		font_size: 100,
		line_height: 1,
		letter_spacing: 0,
		align: 'center',
		color: '#ff910f',
		stroke_width: 0,
		shadow: { color: '#000000', blur: 4, offset_x: 5, offset_y: 7 }
	}
};
const bar = (x: number, y: number, width: number, height: number): ImageEditorLayer => ({
	...base,
	id: 'bar',
	type: 'shape',
	name: 'Bar',
	transform: at(x, y, width, height),
	shape: { kind: 'rectangle', fill: '#4169c8', stroke: '#4169c8', stroke_width: 0, radius: 0 }
});
function thumbnail(layers: ImageEditorLayer[]): ImageEditorDocument {
	return {
		schema_version: 2,
		title: 'Thumbnail',
		preset_key: 'youtube-thumbnail',
		width_px: 1280,
		height_px: 720,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 1, matte_color: '#ffffff' },
		pages: [{ id: 'page', name: 'Page 1', background_color: '#201f1f', layers }]
	};
}

describe('checking real pixels', () => {
	it('knows where the letters are, not only their box', async () => {
		const plain = structuredClone(title);
		plain.text!.shadow = { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 };
		const document = thumbnail([plain]);
		const page = document.pages[0]!;
		const letters = visibleBox(plain, await loadImageTextMeasurer([plain.text!]));
		const drawn = await withImageEditorScaledPageCanvas(document, page, 1280, (canvas) => {
			const { width, height } = imageEditorPageDimensions(document, page);
			const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
			let [left, top, right, bottom] = [width, height, 0, 0];
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++) {
					if (data[(y * width + x) * 4]! < 150) continue;
					left = Math.min(left, x);
					right = Math.max(right, x + 1);
					top = Math.min(top, y);
					bottom = Math.max(bottom, y + 1);
				}
			return { left, top, right, bottom };
		});
		expect(Math.abs(letters.y - drawn.top)).toBeLessThan(4);
		expect(Math.abs(letters.y + letters.height - drawn.bottom)).toBeLessThan(4);
		expect(Math.abs(letters.x - drawn.left)).toBeLessThan(8);
		expect(Math.abs(letters.x + letters.width - drawn.right)).toBeLessThan(8);
	});

	it('finds a picture over the words, not one over the empty part of their box or their shadow', async () => {
		const { y, height } = visibleBox(title, await loadImageTextMeasurer([title.text!]));
		const codes = async (layer: ImageEditorLayer) =>
			(await checkOpenImageDesign(thumbnail([title, layer]))).map(({ code }) => code);
		expect(await codes(bar(300, y + height - 40, 500, 200))).toContain('covered_text');
		expect(await codes(bar(300, y + height + 4, 500, 200))).not.toContain('covered_text');
	});
});
