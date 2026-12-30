import { describe, expect, it } from 'vitest';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPage } from '../types';
import { defaultImageAdjustments } from '../document';
import { checkImageDesign, type PagePixels } from './check';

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
/** Every layer as its plain box, a tenth of the page size: pictures called night are black. */
function drawBoxes(document: ImageEditorDocument, page: ImageEditorPage): PagePixels {
	const width = document.width_px / 10;
	const height = document.height_px / 10;
	const data = new Uint8ClampedArray(width * height * 4);
	if (page.background?.type !== 'transparent') data.fill(255);
	for (const { name, transform: box } of page.layers) {
		const shade = name.startsWith('night') ? 0 : 255;
		for (let y = Math.max(0, box.y / 10); y < Math.min(height, (box.y + box.height) / 10); y++)
			for (let x = Math.max(0, box.x / 10); x < Math.min(width, (box.x + box.width) / 10); x++)
				data.set([shade, shade, shade, 255], (Math.floor(y) * width + Math.floor(x)) * 4);
	}
	return { width, height, data };
}
interface CheckedPage {
	width?: number;
	height?: number;
	missing?: string;
}
function check(layers: ImageEditorLayer[], options: CheckedPage = {}) {
	const { width: pageWidth = 1080, height: pageHeight = 1080 } = options;
	const document: ImageEditorDocument = {
		schema_version: 1,
		title: 'Check',
		preset_key: 'custom',
		width_px: pageWidth,
		height_px: pageHeight,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 1, matte_color: '#ffffff' },
		pages: [{ id: 'page', name: 'Page 1', background_color: '#ffffff', layers }]
	};
	return checkImageDesign(document, {
		// Letters are half as wide as their size, capitals fill 70% of a line of 1.2.
		measure: (value, width) => ({
			// Like the real one: a word that cannot break makes its box wider.
			width: Math.max(
				width,
				...value.text.split(/\s+/).map((word) => word.length * value.font_size * 0.5)
			),
			height: value.font_size * 1.2,
			ink: Math.min(width, value.text.length * value.font_size * 0.5),
			lines: 1,
			letters: () => ({ top: value.font_size * 0.25, bottom: value.font_size * 0.95 })
		}),
		fontMissing: (value) => value.text === options.missing,
		draw: async (copy, page) => drawBoxes(copy, page)
	});
}
const thumbnail = { width: 1280, height: 720 };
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
			{ missing: 'Dark' }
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

	it('accepts letters with an outline that stands out', async () => {
		const night = picture('night', at(0, 400, 1080, 250), 1080, 250, 'cover');
		const dark = text('Dark', 80, at(200, 480, 700, 96), '#222222');
		const outlined = structuredClone(dark);
		// SAFETY: a layer may have any subset of the effects.
		outlined.effects = {
			stroke: { color: '#ffffff', width: 6, position: 'outside', opacity: 1 }
		} as ImageEditorLayer['effects'];
		expect(await codes([night, dark])).toEqual([['low_contrast', 'Dark']]);
		expect(await codes([night, outlined])).toEqual([]);
	});

	it('offers a line around large letters when no colour reads on all of the picture', async () => {
		// Half of the word lies on black, half on the white page.
		const night = picture('night', at(0, 400, 300, 250), 300, 250, 'cover');
		const found = await check([night, text('Grey', 100, at(200, 480, 700, 120), '#bbbbbb')]);
		expect(found.map(({ code, fix }) => [code, fix])).toEqual([
			[
				'low_contrast',
				{
					kind: 'layer.effects',
					args: { layer_ids: ['Grey'], border: { color: '#111827', width: 6, position: 'outside' } }
				}
			]
		]);
	});

	it('finds words behind a picture, and brings them to the front', async () => {
		const words = text('Words', 80, at(200, 480, 700, 96));
		const cover = picture('Cover', at(200, 400, 100, 300), 100, 300, 'cover');
		const found = await check([words, cover]);
		expect(found.map(({ code, fix }) => [code, fix])).toEqual([
			['covered_text', { kind: 'layer.order', args: { layer_ids: ['Words'], to: 'front' } }]
		]);
		expect(await codes([cover, words])).toEqual([]);
		// Beside the letters, still inside the wide text box.
		const beside = picture('Beside', at(600, 400, 100, 300), 100, 300, 'cover');
		expect(await codes([words, beside])).toEqual([]);
	});

	it('finds a small picture that the edge cuts, not one that stands on it or fills the page', async () => {
		expect(
			await codes([
				picture('Cut', at(-60, 300, 200, 200), 400, 400, 'cover'),
				picture('Standing', at(500, 900, 300, 300), 600, 600, 'cover'),
				picture('Scenery', at(-100, -100, 1280, 1280), 1280, 1280, 'cover')
			])
		).toEqual([['cut_off_picture', 'Cut']]);
	});

	it('finds what YouTube covers on a video thumbnail and moves it out with one command', async () => {
		const layers = [
			text('Headline', 200, at(64, 60, 900, 240)),
			text('12:40', 70, at(1050, 620, 200, 84)),
			picture('Logo', at(1130, 640, 100, 60), 200, 120, 'cover'),
			text('New', 70, at(1130, 10, 120, 84))
		];
		const found = await check(layers, thumbnail);
		const corner = found.filter(({ code }) => code.startsWith('under_'));
		expect(corner.map(({ code, layer_ids }) => [code, ...layer_ids])).toEqual([
			['under_video_length', '12:40'],
			['under_hover_buttons', 'New'],
			['under_video_length', 'Logo']
		]);
		// SAFETY: the fix of this finding is a layer.transform, whose moves are optional numbers.
		const move = corner[2]!.fix!.args as { move_x?: number; move_y?: number };
		const x = 1130 + (move.move_x ?? 0);
		const y = 640 + (move.move_y ?? 0);
		expect(x + 100 <= 1060 || y + 60 <= 630).toBe(true);
	});

	it('wants few large words on a video thumbnail', async () => {
		const small = [text('How all the nets do it now', 80, at(64, 100, 1150, 96))];
		const found = await check(small, thumbnail);
		expect(found.map(({ code }) => code).toSorted()).toEqual(['many_words', 'small_headline']);
		const fixOf = (checks: typeof found) =>
			checks.find(({ code }) => code === 'small_headline')!.fix;
		// The box grows down with its text, so only the width can stop larger letters.
		// Capitals of 12% of 720 pixels, at the 0.7 of the font size this test draws them.
		const larger = { kind: 'text.style', args: { size: 124 } };
		expect(fixOf(found)).toMatchObject(larger);
		const narrow = await check([text('Networks', 80, at(64, 100, 400, 96))], thumbnail);
		expect(fixOf(narrow)).toBeUndefined();
		// A 141px headline is already readable at 168px wide and must not be flagged.
		expect(await codes([text('Networks', 141, at(64, 100, 1100, 170))], thumbnail)).toEqual([]);
		expect(await codes([text('Networks', 160, at(64, 100, 1100, 192))], thumbnail)).toEqual([]);
		expect(await codes([text('Tiny', 40, at(64, 100, 1100, 48))], thumbnail)).toContainEqual([
			'small_text',
			'Tiny'
		]);
	});

	it('keeps the thumbnail advice to thumbnails', async () => {
		const page = { width: 1920, height: 1080 };
		expect(
			await codes(
				[
					text('Learn how all the networks work', 80, at(100, 100, 1500, 96)),
					picture('Logo', at(1700, 960, 100, 60), 200, 120, 'cover')
				],
				page
			)
		).toEqual([]);
	});
});
