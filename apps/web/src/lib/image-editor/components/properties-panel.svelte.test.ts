import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { ImageEditorController } from '../editor.svelte';
import { blankImageEditorDocument } from '../document';
import Fixture from './properties-panel.fixture.svelte';
import '../../../routes/layout.css';

function editorWithText() {
	const editor = new ImageEditorController();
	editor.load({
		id: 'test',
		workspace_id: 'local',
		created_by_id: 'test',
		can_edit: true,
		revision: 1,
		created_at: '2026-09-06',
		updated_at: '2026-09-06',
		document: blankImageEditorDocument({
			key: 'custom',
			name: 'Test',
			default_format: 'png',
			profiles: [],
			width_px: 1080,
			height_px: 1080
		})
	});
	const id = editor.addText('Headline');
	editor.selectedLayerIDs = [id];
	return { editor, text: () => editor.activePage!.layers[0].text! };
}

it('keeps the text size while its field is emptied to type a new one', async () => {
	const { editor, text } = editorWithText();
	const screen = await render(Fixture, { editor });
	const size = screen.getByRole('spinbutton', { name: 'Size' });
	await userEvent.clear(size);
	expect(text().font_size).toBe(90);
	await userEvent.type(size, '120');
	expect(text().font_size).toBe(120);
});

it('makes a picked stroke color visible and removes the stroke in one step', async () => {
	const { editor, text } = editorWithText();
	const screen = await render(Fixture, { editor });
	expect(text().stroke_width).toBe(0);
	await userEvent.click(screen.getByRole('button', { name: 'More options', exact: true }));
	await userEvent.click(screen.getByRole('button', { name: 'Stroke', exact: true }));
	const hex = screen.getByRole('textbox', { name: /hex/i });
	await userEvent.fill(hex, '#2255cc');
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => text().stroke_color?.toLowerCase()).toBe('#2255cc');
	expect(text().stroke_width).toBeGreaterThan(0);

	await userEvent.keyboard('{Escape}');
	editor.undo();
	expect(text().stroke_width).toBe(0);
	editor.redo();
	await userEvent.click(screen.getByRole('button', { name: 'No stroke' }));
	expect(text().stroke_width).toBe(0);
});

it('resets LayerEffectsPanel state when switching to another selected layer', async () => {
	const { editor } = editorWithText();
	editor.addShape('rectangle');
	const firstID = editor.activePage!.layers[0].id;
	const secondID = editor.activePage!.layers[1].id;
	editor.selectedLayerIDs = [firstID];

	const screen = await render(Fixture, { editor });
	const effectsTrigger = screen.getByRole('button', { name: /Effects/i });
	await userEvent.click(effectsTrigger);
	await expect.poll(() => effectsTrigger.element().getAttribute('aria-expanded')).toBe('true');

	editor.selectedLayerIDs = [secondID];
	await expect
		.poll(() =>
			screen
				.getByRole('button', { name: /Effects/i })
				.element()
				.getAttribute('aria-expanded')
		)
		.toBe('false');
});
