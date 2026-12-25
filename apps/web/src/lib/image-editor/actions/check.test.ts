import { describe, expect, it } from 'vitest';
import type { ImageEditorDocument, ImageEditorLayer } from '../types';
import { defaultImageAdjustments } from '../document';
import { checkImageDesign, type Backdrop } from './check';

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
function text(
	id: string,
	size: number,
	transform: ReturnType<typeof at>,
	color = '#111111'
): ImageEditorLayer {
	return {
		...base,
		id,
		type: 'text',
		name: id,
		transform,
		text: {
			text: id,
			font_family: 'Geist Variable',
			font_weight: 400,
			font_style: 'normal',
			font_size: size,
			line_height: 1.2,
			letter_spacing: 0,
			align: 'left',
			color,
			stroke_width: 0,
			shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
		}
	};
}
function picture(
	id: string,
	transform: ReturnType<typeof at>,
	width: number,
	height: number,
	fit: 'cover' | 'stretch'
): ImageEditorLayer {
	return {
		...base,
		id,
		type: 'image',
		name: id,
		transform,
		image: {
			media_id: id,
			source_width: width,
			source_height: height,
			fit,
			crop: { x: 0, y: 0, width: 1, height: 1 },
			adjustments: defaultImageAdjustments()
		}
	};
}
function check(layers: ImageEditorLayer[], options: { backdrop?: string; missing?: string } = {}) {
	const document: ImageEditorDocument = {
		schema_version: 1,
		title: 'Check',
		preset_key: 'custom',
		width_px: 1080,
		height_px: 1080,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 1, matte_color: '#ffffff' },
		pages: [{ id: 'page', name: 'Page 1', background_color: '#ffffff', layers }]
	};
	const shade = options.backdrop === 'black' ? 0 : 255;
	const pixels: Backdrop = {
		width: 100,
		height: 100,
		data: new Uint8ClampedArray(40_000)
			.fill(shade)
			.map((value, index) => (index % 4 === 3 ? 255 : value))
	};
	return checkImageDesign(document, {
		measure: (value, width) => ({
			width,
			height: value.font_size * 1.2,
			ink: Math.min(width, value.text.length * value.font_size * 0.5)
		}),
		fontMissing: (value) => value.text === options.missing,
		backdrop: async () => pixels
	});
}
const codes = async (...args: Parameters<typeof check>) =>
	(await check(...args)).map(({ code, layer_ids }) => [code, ...layer_ids]);

describe('design.check', () => {
	it('stays quiet about a clean page', async () => {
		expect(
			await codes([
				picture('photo', at(90, 90, 900, 450), 1800, 900, 'cover'),
				text('Heading', 90, at(90, 600, 900, 108)),
				text('Body', 40, at(90, 740, 900, 48))
			])
		).toEqual([]);
	});

	it('finds text past the page, close to its edge, too small, unreadable and without its font', async () => {
		const found = await codes(
			[
				text('Outside', 60, at(1000, 300, 400, 72)),
				text('Tiny', 12, at(200, 700, 700, 15)),
				picture('night', at(0, 400, 1080, 250), 1080, 250, 'cover'),
				text('Dark', 60, at(200, 500, 700, 72), '#222222')
			],
			{ backdrop: 'black', missing: 'Dark' }
		);
		expect(found).toContainEqual(['outside_page', 'Outside']);
		expect(found).toContainEqual(['small_text', 'Tiny']);
		expect(found).toContainEqual(['low_contrast', 'Dark']);
		expect(found).toContainEqual(['missing_font', 'Dark']);
	});

	it('finds overlapping text and stretched or enlarged pictures', async () => {
		const found = await codes([
			picture('squashed', at(100, 100, 800, 200), 1000, 1000, 'stretch'),
			picture('small', at(100, 350, 800, 400), 200, 100, 'cover'),
			text('One', 60, at(200, 800, 700, 72)),
			text('Two', 60, at(200, 830, 700, 72))
		]);
		expect(found).toContainEqual(['stretched_picture', 'squashed']);
		expect(found).toContainEqual(['low_resolution', 'small']);
		expect(found.filter(([code]) => code === 'overlapping_text')).toHaveLength(1);
	});
});
