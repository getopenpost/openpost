import { describe, expect, it } from 'vitest';
import { applyImageEditorBrand, imageEditorBrandPaletteVariations } from './brand-apply';
import type {
	ImageEditorBrandKit,
	ImageEditorDocument,
	ImageEditorLayer,
	ImageEditorPage
} from './types';

const NAVY = '#1b2a4a';
const LIME = '#c6f432';
const PAPER = '#f5f5f0';

const kit: ImageEditorBrandKit = {
	id: 'kit-1',
	workspace_id: 'workspace-1',
	name: 'Acme',
	revision: 3,
	exists: true,
	can_edit: true,
	colors: [
		{ id: 'ink', name: 'Ink navy', value: NAVY },
		{ id: 'signal', name: 'Signal lime', value: LIME },
		{ id: 'paper', name: 'Paper', value: PAPER }
	],
	backgrounds: [NAVY],
	text_styles: [
		{
			id: 'body',
			name: 'Body',
			font_family: 'Inter Variable',
			font_weight: 400,
			font_style: 'normal',
			font_size: 24,
			color: PAPER,
			line_height: 1.3,
			letter_spacing: 0
		},
		{
			id: 'heading',
			name: 'Heading',
			font_family: 'Space Grotesk Variable',
			font_weight: 700,
			font_style: 'normal',
			font_size: 64,
			color: PAPER,
			line_height: 1.05,
			letter_spacing: 0
		}
	],
	fonts: [],
	logos: []
};

function text(id: string, color: string, size: number, y = 100, locked = false): ImageEditorLayer {
	return {
		id,
		type: 'text',
		name: id,
		visible: true,
		locked,
		opacity: 1,
		transform: {
			x: 80,
			y,
			width: 800,
			height: size * 1.2,
			rotation: 0,
			flip_x: false,
			flip_y: false
		},
		text: {
			text: id,
			font_family: 'Geist Variable',
			font_weight: 700,
			font_style: 'normal',
			font_size: size,
			color,
			align: 'left',
			line_height: 1.05,
			letter_spacing: 0,
			stroke_width: 0,
			shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
		}
	};
}

function shape(id: string, color: string, y: number, height: number): ImageEditorLayer {
	return {
		id,
		type: 'shape',
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		transform: { x: 0, y, width: 1080, height, rotation: 0, flip_x: false, flip_y: false },
		shape: { kind: 'rectangle', fill: color, stroke: color, stroke_width: 0, radius: 0 }
	};
}

function page(id: string, layers: ImageEditorLayer[]): ImageEditorPage {
	return {
		id,
		name: id,
		background_color: '#f5efdf',
		background: { type: 'solid', color: '#f5efdf', opacity: 1 },
		layers
	};
}

function carousel(): ImageEditorDocument {
	const steps = (index: number) =>
		page(`page-${index}`, [
			text(`number-${index}`, '#c04b30', 310, 40),
			text(`headline-${index}`, '#1c1917', 84, 540),
			text(`detail-${index}`, '#57534e', 35, 940),
			shape(`rule-${index}`, '#57534e', 1175, 2),
			text(`locked-${index}`, '#1c1917', 20, 1215, true)
		]);
	return {
		schema_version: 2,
		title: 'How-to carousel',
		preset_key: 'instagram-portrait',
		width_px: 1080,
		height_px: 1350,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 0.92, matte_color: '#ffffff' },
		pages: [steps(1), steps(2)]
	};
}

function layer(document: ImageEditorDocument, id: string): ImageEditorLayer {
	const found = document.pages.flatMap((item) => item.layers).find((item) => item.id === id);
	if (!found) throw new Error(`missing ${id}`);
	return found;
}

describe('applyImageEditorBrand', () => {
	it('maps a template’s color and type roles to the brand on every chosen page', () => {
		const document = carousel();
		const changes = applyImageEditorBrand(
			document,
			kit,
			new Set(document.pages.map((item) => item.id))
		);

		expect(changes).toBeGreaterThan(0);
		for (const item of document.pages) {
			expect(item.background).toEqual({ type: 'solid', color: NAVY, opacity: 1 });
			expect(item.background_color).toBe(NAVY);
		}
		expect(layer(document, 'number-2').text?.color).toBe(LIME);
		expect(layer(document, 'headline-2').text?.color).toBe(PAPER);
		const muted = layer(document, 'detail-1').text?.color;
		expect(muted).not.toBe(PAPER);
		expect(muted).not.toBe('#57534e');
		expect(layer(document, 'rule-1').shape?.fill).toBe(muted);
		expect(layer(document, 'headline-1').text).toMatchObject({
			font_family: 'Space Grotesk Variable',
			font_weight: 700
		});
		expect(layer(document, 'detail-1').text).toMatchObject({
			font_family: 'Inter Variable',
			font_weight: 400,
			font_size: 35
		});
		expect(layer(document, 'locked-1').text).toMatchObject({
			color: '#1c1917',
			font_family: 'Geist Variable'
		});
		expect(document.brand_kit_id).toBe('kit-1');
		expect(document.brand_kit_revision).toBe(3);
	});

	it('changes only the chosen pages and keeps text readable on accent fields', () => {
		const document = carousel();
		document.pages[1].layers.unshift(shape('field', '#c04b30', 900, 450));
		applyImageEditorBrand(document, kit, new Set(['page-2']));

		expect(document.pages[0].background_color).toBe('#f5efdf');
		expect(layer(document, 'headline-1').text?.color).toBe('#1c1917');
		expect(layer(document, 'field').shape?.fill).toBe(LIME);
		expect(layer(document, 'detail-2').text?.color).toBe(NAVY);
	});

	it('changes nothing when the kit has no colors or type', () => {
		const document = carousel();
		const empty = { ...kit, colors: [], backgrounds: [], text_styles: [] };
		expect(applyImageEditorBrand(document, empty, new Set(['page-1']))).toBe(0);
		expect(document).toEqual(carousel());
	});

	it('keeps brand-colored text and never leaves text below readable contrast', () => {
		const ink = '#1f2a44';
		const flame = '#ff6b35';
		const paper = '#f6f1e7';
		const warm: ImageEditorBrandKit = {
			...kit,
			colors: [
				{ id: 'ink', name: 'Ink', value: ink },
				{ id: 'flame', name: 'Flame', value: flame },
				{ id: 'paper', name: 'Paper', value: paper }
			],
			backgrounds: [paper]
		};
		const document = carousel();
		document.pages[0].layers.push(
			text('brand-ink', ink, 84, 300),
			text('orange', '#ea580c', 24, 400)
		);
		applyImageEditorBrand(document, warm, new Set(['page-1']));

		expect(layer(document, 'brand-ink').text?.color).toBe(ink);
		// Flame on Paper is about 2.5:1, too faint for body text.
		expect(layer(document, 'orange').text?.color).toBe(ink);
	});

	it('keeps a clean neutral background when a kit only has saturated brand colors', () => {
		const orange = '#ea580c';
		const green = '#16a34a';
		const vibrant: ImageEditorBrandKit = {
			...kit,
			colors: [
				{ id: 'orange', name: 'Orange', value: orange },
				{ id: 'green', name: 'Green', value: green }
			],
			backgrounds: []
		};
		const document = carousel();
		const variations = imageEditorBrandPaletteVariations(vibrant, '#f5efdf');
		expect(variations.map((item) => item.id)).toEqual(['light', 'dark', 'bold']);
		expect(variations[0].palette.background).toBe('#fafaf9');
		expect(variations[0].palette.accents).toContain(orange);

		applyImageEditorBrand(document, vibrant, new Set(['page-1']));
		expect(document.pages[0].background_color).toBe('#fafaf9');
		expect(layer(document, 'number-1').text?.color).toBe(orange);
		expect(layer(document, 'headline-1').text?.color).toBe('#1c1917');
	});
});
