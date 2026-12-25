import { describe, expect, it } from 'vitest';
import { blankImageEditorPage } from './document';
import { ImageEditorController } from './editor.svelte';
import type {
	ImageEditorDocumentResponse,
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorTextValue
} from './types';

const transform = {
	x: 0,
	y: 0,
	width: 400,
	height: 100,
	rotation: 0,
	flip_x: false,
	flip_y: false
};

function text(
	id: string,
	size: number,
	look: Partial<ImageEditorTextValue> = {}
): ImageEditorLayer {
	return {
		id,
		type: 'text',
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		transform,
		text: {
			text: id,
			font_family: 'Geist Variable',
			font_weight: 400,
			font_style: 'normal',
			font_size: size,
			line_height: 1,
			letter_spacing: 0,
			align: 'left',
			color: '#111111',
			stroke_width: 0,
			shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 },
			...look
		}
	};
}

function shape(id: string, width: number, fill: string): ImageEditorLayer {
	return {
		id,
		type: 'shape',
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		transform: { ...transform, width },
		shape: { kind: 'rectangle', fill, stroke: '#000000', stroke_width: 0, radius: 0 }
	};
}

function page(
	id: string,
	width: number,
	color: string,
	layers: ImageEditorLayer[]
): ImageEditorPage {
	return {
		...blankImageEditorPage(id),
		id,
		width_px: width,
		height_px: width,
		background_color: color,
		background: { type: 'solid', color, opacity: 1 },
		layers
	};
}

function open(pages: ImageEditorPage[]): ImageEditorController {
	const editor = new ImageEditorController();
	editor.load({
		id: 'design',
		workspace_id: 'workspace',
		created_by_id: 'user',
		revision: 1,
		can_edit: true,
		created_at: '',
		updated_at: '',
		document: {
			schema_version: 2,
			title: 'Test',
			preset_key: 'custom',
			width_px: 1000,
			height_px: 1000,
			brand_kit_revision: 0,
			export_defaults: { format: 'png', quality: 1, matte_color: '#ffffff' },
			pages
		}
	} satisfies ImageEditorDocumentResponse);
	return editor;
}

describe('styling a page like another one', () => {
	const cover = () =>
		page('cover', 1000, '#102030', [
			text('Note', 20, { color: '#aaaaaa' }),
			text('Title', 100, { color: '#ffffff', font_family: 'Lora', align: 'center' }),
			shape('Band', 800, '#ff0000'),
			shape('Dot', 50, '#00ff00')
		]);

	it('matches text and shapes by size, keeps words and places, and is one undo step', () => {
		const editor = open([
			cover(),
			page('half', 500, '#ffffff', [
				text('Small', 12),
				text('Big', 60, { runs: [{ start: 0, end: 1, color: '#123456', font_weight: 900 }] }),
				shape('Only', 100, '#0000ff')
			])
		]);
		const before = editor.document;
		editor.stylePagesLike('cover', ['half']);
		const styled = editor.document!.pages[1]!;
		const layer = (name: string) => styled.layers.find((item) => item.name === name)!;
		expect(styled.background).toEqual({ type: 'solid', color: '#102030', opacity: 1 });
		// Half as wide, so the type is half as large.
		expect(layer('Big').text).toMatchObject({
			text: 'Big',
			font_family: 'Lora',
			font_size: 50,
			align: 'center',
			color: '#ffffff'
		});
		expect(layer('Big').text!.runs).toEqual([
			{ start: 0, end: 1, color: undefined, font_weight: 900 }
		]);
		expect(layer('Small').text).toMatchObject({ text: 'Small', font_size: 10, color: '#aaaaaa' });
		expect(layer('Only').shape!.fill).toBe('#ff0000');
		expect(layer('Only').transform).toEqual({ ...transform, width: 100 });
		editor.undo();
		expect(editor.document).toEqual(before);
	});

	it('leaves locked layers and the page it copies from alone', () => {
		const fixed = { ...text('Fixed', 60), locked: true };
		const editor = open([cover(), page('other', 1000, '#ffffff', [fixed])]);
		const source = editor.document!.pages[0];
		const locked = editor.document!.pages[1]!.layers[0];
		editor.stylePagesLike('cover', ['cover', 'other']);
		expect(editor.document!.pages[0]).toBe(source);
		expect(editor.document!.pages[1]!.layers[0]).toEqual(locked);
		expect(editor.document!.pages[1]!.background_color).toBe('#102030');
	});
});
