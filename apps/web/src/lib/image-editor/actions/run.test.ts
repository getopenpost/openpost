import { beforeEach, describe, expect, it } from 'vitest';
import type { ImageEditorDocumentResponse, ImageEditorLayer } from '../types';
import { ImageEditorController } from '../editor.svelte';
import { imageEditorPageDimensions } from '../page-dimensions';
import { readImageAction } from '#lib/editor-agent/image-legacy-actions.ts';
import { imageActions } from './registry';
import { checkImageDesign } from './check';
import { runImageActions, type RequestedAction } from './run';
import type { ImageActionMedia, ImageActionResources, TextMeasurer } from './types';

/** Letters half as wide as they are tall, wrapped at spaces: easy to work out by hand. */
const measure: TextMeasurer = (text, width) => {
	const letter = text.font_size / 2;
	let lines = 0;
	let widest = 0;
	for (const paragraph of text.text.split('\n')) {
		let line = 0;
		lines++;
		for (const word of paragraph.split(' ')) {
			const length = word.length * letter;
			if (line && line + letter + length > width) {
				lines++;
				line = 0;
			}
			line += (line ? letter : 0) + length;
			widest = Math.max(widest, line);
		}
	}
	return {
		width: Math.max(width, widest),
		height: lines * text.font_size * text.line_height,
		ink: widest,
		lines,
		letters: () => ({ top: 0, bottom: lines * text.font_size * text.line_height })
	};
};
const picture = (id: string, width: number, height: number): [string, ImageActionMedia] => [
	id,
	{ id, name: id, width, height, animated: false }
];
const resources: ImageActionResources = {
	media: new Map([picture('wide', 2000, 1000), picture('tall', 1000, 2000)]),
	formats: [
		['story-reel-slide', 1080, 1920] as const,
		['x-landscape', 1600, 900] as const,
		['youtube-thumbnail', 1280, 720] as const
	].map(([key, width_px, height_px]) => ({
		key,
		name: key,
		width_px,
		height_px,
		default_format: 'png' as const,
		profiles: []
	})),
	templates: []
};

const words = (
	id: string,
	text: string,
	y: number,
	extra: Partial<ImageEditorLayer> = {}
): ImageEditorLayer => ({
	id,
	type: 'text',
	name: id,
	visible: true,
	locked: false,
	opacity: 1,
	transform: { x: 100, y, width: 880, height: 120, rotation: 0, flip_x: false, flip_y: false },
	text: {
		text,
		font_family: 'Geist Variable',
		font_weight: 700,
		font_style: 'normal',
		font_size: 80,
		line_height: 1.2,
		letter_spacing: 0,
		align: 'left',
		color: '#111111',
		stroke_width: 0,
		shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
	},
	...extra
});

let editor: ImageEditorController;

beforeEach(() => {
	editor = new ImageEditorController();
	editor.load({
		id: 'design',
		workspace_id: 'workspace',
		created_by_id: 'user',
		revision: 1,
		can_edit: true,
		created_at: '2026-07-25T00:00:00Z',
		updated_at: '2026-07-25T00:00:00Z',
		document: {
			schema_version: 1,
			title: 'Test',
			preset_key: 'custom',
			width_px: 1080,
			height_px: 1080,
			brand_kit_revision: 0,
			export_defaults: { format: 'png', quality: 0.92, matte_color: '#ffffff' },
			pages: [
				{
					id: 'page',
					name: 'Page 1',
					background_color: '#ffffff',
					layers: [words('Title', 'Hello', 100), words('Locked', 'Stay', 400, { locked: true })]
				}
			]
		}
	} satisfies ImageEditorDocumentResponse);
});

function run(actions: RequestedAction[], dryRun = false) {
	return runImageActions({
		editor,
		services: null,
		actions,
		dryRun,
		requestKey: 'request',
		assertCurrent: () => undefined,
		load: async () => ({ resources, measure })
	});
}
const layers = () => editor.document!.pages[0]!.layers;
const textOf = (page: number, name: string) =>
	editor.document!.pages[page]!.layers.find((layer) => layer.name === name)?.text?.text;

describe('a list of image actions', () => {
	it('reports every problem together and leaves the design untouched', async () => {
		const before = editor.document;
		const outcome = await run([
			{ kind: 'text.set', args: { layer_id: 'Title', text: 'Changed' } },
			{ kind: 'layer.set', args: { layer_ids: ['Nope'], opacity: 3 } },
			{ kind: 'layer.delete', args: { layer_ids: ['Locked'] } },
			{ kind: 'layer.warp', args: {} },
			{ kind: 'text.set', args: { layer_id: '$4.id', text: 'Follows a failure' } }
		]);
		expect(outcome.status).toBe('invalid');
		expect(outcome.problems.map(({ index, code }) => [index, code])).toEqual([
			[1, 'invalid_operation'],
			[2, 'locked'],
			[3, 'unknown_command']
		]);
		expect(editor.document).toBe(before);
		expect(editor.canUndo).toBe(false);
	});

	it('keeps the whole list as one undo step and passes earlier results on', async () => {
		const outcome = await run([
			{ kind: 'text.add', args: { text: 'New', name: 'Added' }, ref: 'new' },
			{ kind: 'layer.set', args: { layer_ids: ['$1.id'], opacity: 0.5 } },
			{ kind: 'layer.group', args: { layer_ids: ['$new.id', 'Title'] } }
		]);
		expect(outcome.problems).toEqual([]);
		const added = layers().find((layer) => layer.name === 'Added')!;
		expect(added.opacity).toBe(0.5);
		expect(added.parent_id).toBe(outcome.results[2]!.id);
		editor.undo();
		expect(layers().map((layer) => layer.name)).toEqual(['Title', 'Locked']);
	});

	it('writes prices and stock names as the words they are', async () => {
		const outcome = await run([
			{ kind: 'text.add', args: { text: '$2', name: 'Price' } },
			{ kind: 'text.add', args: { text: '$TSLA', name: 'Stock' }, ref: 'stock' },
			{ kind: 'design.fill', args: { rows: [{ Title: '$1' }] } },
			{ kind: 'layer.set', args: { layer_ids: ['$stock'], opacity: 0.5 } }
		]);
		expect(outcome.problems).toEqual([]);
		expect(textOf(0, 'Price')).toBe('$2');
		expect(textOf(0, 'Stock')).toBe('$TSLA');
		expect(textOf(0, 'Title')).toBe('$1');
		expect(layers().find((layer) => layer.name === 'Stock')!.opacity).toBe(0.5);

		const { problems } = await run([
			{ kind: 'text.add', args: { text: 'New' } },
			{ kind: 'layer.set', args: { layer_ids: ['$1'], opacity: 0.5 } }
		]);
		expect(problems).toMatchObject([{ index: 1, message: expect.stringContaining('"$1.id"') }]);
	});

	it('tries a list without keeping it', async () => {
		const before = editor.document;
		const outcome = await run([{ kind: 'page.add', args: {} }], true);
		expect(outcome.status).toBe('valid');
		expect(editor.document).toBe(before);
		expect(editor.activePageID).toBe('page');
	});

	it('still runs the first generation of actions', async () => {
		const old = [
			{ kind: 'text.set', target_id: 'Title', value: { page_id: 'page', text: 'Old way' } },
			{ kind: 'layer.transform', target_id: 'Title', value: { page_id: 'page', width: 500 } },
			{ kind: 'layer.rename', target_id: 'Title', value: { page_id: 'page', name: 'Renamed' } },
			{ kind: 'shape.add', value: { page_id: 'page', kind: 'ellipse' } },
			{ kind: 'layer.visible', target_id: 'Locked', value: { page_id: 'page', visible: false } },
			{
				kind: 'grade.set',
				target_id: 'page',
				value: { scope: 'page', field: 'contrast', amount: 0.2, page_id: 'page' }
			},
			{ kind: 'page.resize', target_id: 'page', value: { width_px: 900, height_px: 700 } },
			{ kind: 'page.background', target_id: 'page', value: { color: '#123456' } },
			{ kind: 'page.duplicate', target_id: 'page', value: {} }
		].map((action) => readImageAction(action)!);
		const outcome = await run(old);
		expect(outcome.problems).toEqual([]);
		const { pages } = editor.document!;
		expect(pages).toHaveLength(2);
		expect(imageEditorPageDimensions(editor.document!, pages[0]!)).toEqual({
			width: 900,
			height: 700
		});
		expect(pages[0]!.background).toMatchObject({ type: 'solid', color: '#123456' });
		expect(pages[0]!.color_grade?.contrast).toBe(0.2);
		const [title, locked, shape] = pages[0]!.layers;
		expect(title).toMatchObject({ name: 'Renamed', transform: { x: 100, y: 100, width: 500 } });
		expect(title!.text!.text).toBe('Old way');
		expect(locked!.visible).toBe(false);
		expect(shape!.shape!.kind).toBe('ellipse');
	});
});

describe('design.compose', () => {
	it('stacks layers inside the margins, over a cropped picture, without overlaps', async () => {
		const outcome = await run([
			{
				kind: 'design.compose',
				args: {
					format: 'story-reel-slide',
					mode: 'replace',
					margin: 100,
					pages: [
						{
							background: { image: 'wide' },
							layers: [
								{ text: 'A title that takes several lines to say', role: 'title', name: 'Title' },
								{ media: 'tall', name: 'Photo' },
								{ text: 'And a line below', role: 'body', name: 'Body' }
							]
						},
						{ layers: [{ text: 'Two', at: 'bottom-right' }] }
					]
				}
			}
		]);
		expect(outcome.problems).toEqual([]);
		const { pages, width_px, height_px } = editor.document!;
		expect([width_px, height_px, pages.length]).toEqual([1080, 1920, 2]);
		const [background, , title, photo, body] = pages[0]!.layers;
		expect(background!.image).toMatchObject({ media_id: 'wide' });
		expect(background!.transform).toMatchObject({ x: 0, y: 0, width: 1080, height: 1920 });
		const boxes = [title!, photo!, body!].map((layer) => layer.transform);
		expect(boxes[0]!.y).toBeGreaterThanOrEqual(100);
		expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.y + boxes[0]!.height);
		expect(boxes[2]!.y).toBeGreaterThanOrEqual(boxes[1]!.y + boxes[1]!.height);
		expect(boxes[2]!.y + boxes[2]!.height).toBeLessThanOrEqual(1821);
		const [corner] = pages[1]!.layers;
		expect(corner!.transform.x + corner!.transform.width).toBeCloseTo(980, 0);
		expect(corner!.transform.y + corner!.transform.height).toBeCloseTo(1820, 0);
	});

	it('says which text does not fit', async () => {
		const outcome = await run([
			{
				kind: 'design.compose',
				args: { pages: [{ layers: [{ text: 'word '.repeat(900).trim(), name: 'Novel' }] }] }
			}
		]);
		expect(outcome.results[0]!.does_not_fit).toHaveLength(1);
	});

	it('chooses a thumbnail title size that agrees with design.check', async () => {
		const outcome = await run([
			{
				kind: 'design.compose',
				args: {
					format: 'youtube-thumbnail',
					mode: 'replace',
					pages: [
						{
							background: '#0a1324',
							layers: [{ text: 'COMPUTER NETWORKS', role: 'title', name: 'Headline' }]
						}
					]
				}
			}
		]);
		expect(outcome.problems).toEqual([]);
		const found = await checkImageDesign(editor.document!, {
			measure: (value, width) => ({
				...measure(value, width),
				letters: () => ({
					top: value.font_size * 0.2,
					bottom: value.font_size * 0.9
				})
			}),
			fontMissing: () => false,
			draw: async () => null
		});
		expect(found.map((entry) => entry.code)).not.toContain('small_headline');
	});
});

describe('design.fill', () => {
	it('makes twenty cards from twenty rows by layer name', async () => {
		const rows = Array.from({ length: 20 }, (_, index) => ({ title: `Card ${index + 1}` }));
		const outcome = await run([{ kind: 'design.fill', args: { rows } }]);
		expect(outcome.problems).toEqual([]);
		expect(editor.document!.pages).toHaveLength(20);
		expect(editor.document!.pages[0]!.id).toBe('page');
		expect(rows.map((_, index) => textOf(index, 'Title'))).toEqual(rows.map((row) => row.title));
		expect(textOf(19, 'Locked')).toBe('Stay');
		const ids = editor.document!.pages.flatMap((page) => page.layers.map((layer) => layer.id));
		expect(new Set(ids).size).toBe(40);
	});

	it('names the layers it has when a row asks for another', async () => {
		const outcome = await run([{ kind: 'design.fill', args: { values: { Headline: 'x' } } }]);
		expect(outcome.problems[0]!.message).toContain('Title');
	});
});

describe('page.style', () => {
	it('gives the other pages the look of one page and keeps their words', async () => {
		const [first] = editor.document!.pages;
		await run([
			{ kind: 'page.duplicate', args: { page_ids: [first!.id] } },
			{ kind: 'page.background', args: { page_ids: [first!.id], background: '#102030' } }
		]);
		const outcome = await run([{ kind: 'page.style', args: { from_page_id: first!.id } }]);
		expect(outcome.problems).toEqual([]);
		const [, second] = editor.document!.pages;
		expect(second!.background).toMatchObject({ color: '#102030' });
		expect(second!.layers.map((layer) => layer.text?.text)).toEqual(
			first!.layers.map((layer) => layer.text?.text)
		);
	});
});

describe('the image commands', () => {
	it('carry examples that their own arguments accept', () => {
		let examples = 0;
		for (const action of imageActions) {
			const start = /Example[^{]*(\{.*\})/.exec(action.description);
			if (!start) continue;
			examples++;
			const parsed = action.args.safeParse(JSON.parse(start[1]!));
			expect(parsed.success, `${action.id}: ${parsed.error?.message}`).toBe(true);
		}
		expect(examples).toBeGreaterThan(8);
	});

	it('reach text, pictures, layers, color, paint and pages in one list', async () => {
		const outcome = await run([
			{ kind: 'image.add', args: { media: 'wide', name: 'Photo', fill_page: true } },
			{ kind: 'image.crop', args: { layer_id: 'Photo', width: 0.5 } },
			{ kind: 'image.fit', args: { layer_ids: ['Photo'], fit: 'fill', focus: 'left' } },
			{ kind: 'image.lens', args: { layer_ids: ['Photo'], kind: 'bokeh', amount: 0.4 } },
			{ kind: 'image.replace', args: { layer_id: 'Photo', media: 'tall' } },
			{ kind: 'layer.mask', args: { layer_ids: ['Photo'], shape: 'ellipse' } },
			{
				kind: 'layer.effects',
				args: { layer_ids: ['Photo'], blend_mode: 'multiply', drop_shadow: {} }
			},
			{
				kind: 'grade.set',
				args: {
					layer_ids: ['Photo'],
					contrast: 0.2,
					curves: {
						master: [
							[0, 0.1],
							[1, 0.9]
						]
					}
				}
			},
			{ kind: 'layer.order', args: { layer_ids: ['Photo'], to: 'back' } },
			{
				kind: 'text.style',
				args: { layer_ids: ['Title'], size: 120, curve: { type: 'arc_up', strength: 0.5 } }
			},
			{
				kind: 'text.emphasis',
				args: { layer_id: 'Title', words: [{ text: 'ell', color: '#ff0000' }] }
			},
			{ kind: 'layer.set', args: { layer_ids: ['Locked'], locked: false } },
			{
				kind: 'layer.align',
				args: { layer_ids: ['Locked'], alignment: 'right', to: 'margins', margin: 40 }
			},
			{
				kind: 'gradient.add',
				args: { gradient: { colors: ['#00000000', '#000000'] }, fill_page: true }
			},
			{
				kind: 'paint.stroke',
				args: {
					points: [
						[10, 10],
						[200, 200]
					],
					size: 12,
					color: 'black'
				}
			},
			{ kind: 'page.guides', args: { vertical: ['50%'], horizontal: [] } },
			{ kind: 'design.copies', args: { formats: ['x-landscape'], as: 'pages' } }
		]);
		expect(outcome.problems).toEqual([]);
		const { pages } = editor.document!;
		expect(pages).toHaveLength(2);
		expect(imageEditorPageDimensions(editor.document!, pages[1]!)).toEqual({
			width: 1600,
			height: 900
		});
		const named = (name: string) => pages[0]!.layers.find((layer) => layer.name === name)!;
		expect(pages[0]!.layers[0]!.name).toBe('Photo');
		expect(named('Photo').image).toMatchObject({
			media_id: 'tall',
			adjustments: { contrast: 0.2 }
		});
		expect(named('Photo').effects?.blend_mode).toBe('multiply');
		expect(named('Title').text!.runs).toContainEqual(
			expect.objectContaining({ start: 1, end: 4, color: '#ff0000' })
		);
		expect(named('Locked').transform.x + named('Locked').transform.width).toBe(1040);
		expect(pages[0]!.layers.some((layer) => layer.paint?.color === '#000000')).toBe(true);
	});
});

describe('exact text layout', () => {
	const named = (name: string) => layers().find((layer) => layer.name === name)!;

	it('makes words fill their box, larger as well as smaller', async () => {
		const outcome = await run([
			{ kind: 'layer.delete', args: { layer_ids: ['Title'] } },
			// Five letters of half their size across 1000 pixels: 400.
			{
				kind: 'text.add',
				args: { text: 'Hello', name: 'Big', x: 0, y: 0, width: 1000, fit: 'fill' }
			},
			// The height decides here: one line of 1.2 in 120 pixels is 100.
			{
				kind: 'text.add',
				args: {
					text: 'Hello',
					name: 'Low',
					x: 0,
					y: 600,
					width: 1000,
					height: 120,
					line_height: 1.2,
					fit: 'fill'
				}
			}
		]);
		expect(outcome.problems).toEqual([]);
		expect(named('Big').text!.font_size).toBe(400);
		expect(named('Low').text!.font_size).toBe(100);
	});

	it('grows and shrinks existing words to a box, and keeps a limit that is asked for', async () => {
		await run([{ kind: 'text.fit', args: { layer_ids: ['Title'], width: 500, height: 300 } }]);
		expect(named('Title').text!.font_size).toBe(200);
		await run([{ kind: 'text.fit', args: { layer_ids: ['Title'], width: 500, max_size: 90 } }]);
		expect(named('Title').text!.font_size).toBe(90);
	});

	it('lines up letters instead of boxes and says where they are', async () => {
		// Hello is 200 wide in a box of 880, so centred letters start at 440.
		const outcome = await run([
			{
				kind: 'layer.align',
				args: { layer_ids: ['Title'], alignment: 'center_x', to: 'page', by: 'letters' }
			}
		]);
		expect(named('Title').transform.x).toBe(440);
		expect(outcome.results[0]).toMatchObject({
			layers: [{ name: 'Title', letters: [440, 100, 200, 96] }]
		});
	});

	it('puts a border around letters and inside pictures', async () => {
		await run([
			{ kind: 'image.add', args: { media: 'wide', name: 'Photo', border: { color: 'white' } } },
			{
				kind: 'layer.effects',
				args: { layer_ids: ['Title'], border: { color: 'white', width: 8 } }
			}
		]);
		expect(named('Title').effects?.stroke).toMatchObject({ position: 'outside', width: 8 });
		expect(named('Photo').effects?.stroke?.position).not.toBe('outside');
	});

	it('puts an exact gap between layers', async () => {
		await run([
			{
				kind: 'shape.add',
				args: { kind: 'rectangle', name: 'Bar', x: 0, y: 500, width: 100, height: 20 }
			},
			{
				kind: 'layer.distribute',
				args: { layer_ids: ['Title', 'Bar'], axis: 'vertical', gap: 24 }
			}
		]);
		// The words are 96 high and start at 100.
		expect(named('Bar').transform.y).toBe(220);
		const { problems } = await run([
			{ kind: 'layer.distribute', args: { layer_ids: ['Title', 'Bar'], axis: 'vertical' } }
		]);
		expect(problems).toHaveLength(1);
	});
});

describe('copied pages return layer ids', () => {
	it('returns compact page id and layer name to id map from page.duplicate and design.copies', async () => {
		const [first] = editor.document!.pages;
		const dup = await run([
			{ kind: 'page.duplicate', ref: 'dup', args: { page_ids: [first!.id] } },
			{ kind: 'text.set', args: { layer_id: '$dup.pages[0].layers.Title', text: 'Duplicated' } }
		]);
		expect(dup.problems).toEqual([]);
		const duplicatedPage = editor.document!.pages[1]!;
		const dupTitle = duplicatedPage.layers.find((layer) => layer.name === 'Title')!;
		const dupLocked = duplicatedPage.layers.find((layer) => layer.name === 'Locked')!;
		expect(dup.results[0]).toMatchObject({
			ids: [duplicatedPage.id],
			pages: [
				{
					id: duplicatedPage.id,
					layers: { Title: dupTitle.id, Locked: dupLocked.id }
				}
			]
		});
		expect(dupTitle.text?.text).toBe('Duplicated');

		const copied = await run([
			{
				kind: 'design.copies',
				ref: 'sq',
				args: { formats: ['x-landscape'], page_ids: [first!.id], as: 'pages' }
			},
			{ kind: 'text.set', args: { layer_id: '$sq.pages[0].layers.Title', text: 'Resized' } }
		]);
		expect(copied.problems).toEqual([]);
		const copiedPage = editor.document!.pages[1]!;
		const copyTitle = copiedPage.layers.find((layer) => layer.name === 'Title')!;
		const copyLocked = copiedPage.layers.find((layer) => layer.name === 'Locked')!;
		expect(copied.results[0]).toMatchObject({
			page_ids: [copiedPage.id],
			pages: [
				{
					id: copiedPage.id,
					layers: { Title: copyTitle.id, Locked: copyLocked.id }
				}
			]
		});
		expect(copyTitle.text?.text).toBe('Resized');
	});
});

describe('gradient.style and text.fonts', () => {
	it('edits an existing gradient in place without replacing the layer', async () => {
		const added = await run([
			{
				kind: 'gradient.add',
				args: {
					name: 'Glow',
					gradient: { type: 'radial', colors: ['#3b82f644', '#0a132400'], angle: 90 },
					x: 100,
					y: 200,
					width: 500,
					height: 300
				}
			}
		]);
		expect(added.problems).toEqual([]);
		const glowID = String(added.results[0]!.id);
		const beforeIndex = layers().findIndex((layer) => layer.id === glowID);

		const styled = await run([
			{
				kind: 'gradient.style',
				args: {
					layer_ids: [glowID],
					colors: ['#ffffff88', '#1d4ed800'],
					angle: 45,
					opacity: 0.75
				}
			}
		]);
		expect(styled.problems).toEqual([]);
		expect(layers().findIndex((layer) => layer.id === glowID)).toBe(beforeIndex);
		const updated = layers().find((layer) => layer.id === glowID)!;
		expect(updated.opacity).toBe(0.75);
		expect(updated.paint?.gradient?.type).toBe('radial');
		expect(updated.paint?.gradient?.stops).toEqual([
			{ offset: 0, color: '#ffffff88' },
			{ offset: 1, color: '#1d4ed800' }
		]);
		// Rejects non-gradient layers.
		const bad = await run([
			{ kind: 'gradient.style', args: { layer_ids: ['Title'], opacity: 0.5 } }
		]);
		expect(bad.status).toBe('invalid');
	});

	it('lists bundled and workspace fonts with short filtered replies', async () => {
		editor.setBrandKit({
			id: 'kit',
			workspace_id: 'workspace',
			name: 'Brand',
			exists: true,
			can_edit: true,
			revision: 1,
			colors: [],
			text_styles: [],
			logos: [],
			backgrounds: [],
			effect_presets: [],
			fonts: [
				{
					id: 'f1',
					media_id: 'm1',
					family: 'Acme Sans',
					weight: 400,
					style: 'normal'
				},
				{
					id: 'f2',
					media_id: 'm2',
					family: 'Acme Sans',
					weight: 700,
					style: 'normal'
				}
			]
		});
		const all = await run([{ kind: 'text.fonts', args: {} }]);
		expect(all.problems).toEqual([]);
		const res = all.results[0]!;
		expect(res.brand).toEqual(['Acme Sans (400, 700)']);
		expect(res.bundled).toEqual(
			expect.arrayContaining(['Manrope (sans)', 'Playfair Display (serif)'])
		);
		expect(JSON.stringify(res).length).toBeLessThan(1200);

		const filtered = await run([{ kind: 'text.fonts', args: { query: 'serif' } }]);
		expect(filtered.results[0]!.brand).toEqual([]);
		expect(filtered.results[0]!.bundled).toEqual(
			expect.arrayContaining(['Playfair Display (serif)', 'Georgia (serif)'])
		);
		expect(filtered.results[0]!.bundled).not.toContain('Manrope (sans)');

		const brandOnly = await run([{ kind: 'text.fonts', args: { category: 'brand' } }]);
		expect(brandOnly.results[0]!.brand).toEqual(['Acme Sans (400, 700)']);
		expect(brandOnly.results[0]!.bundled).toEqual([]);
	});
});
