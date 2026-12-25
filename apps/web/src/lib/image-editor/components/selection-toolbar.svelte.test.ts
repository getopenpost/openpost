import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { blankImageEditorDocument } from '../document';
import { ImageEditorController } from '../editor.svelte';
import Fixture from '../performance.fixture.svelte';
import '../../../routes/layout.css';

it('stays clear of text that grew when its size changed', async () => {
	const editor = new ImageEditorController();
	editor.load({
		id: 'test',
		workspace_id: 'local',
		created_by_id: 'test',
		can_edit: true,
		revision: 1,
		created_at: '2026-12-25',
		updated_at: '2026-12-25',
		document: blankImageEditorDocument({
			key: 'custom',
			name: 'Test',
			default_format: 'png',
			profiles: [],
			width_px: 1000,
			height_px: 1000
		})
	});
	const screen = await render(Fixture, { editor, mode: 'canvas' });
	const toolbar = screen.getByTestId('image-editor-selection-toolbar');
	editor.addText('One\nTwo', { edit: false });
	await expect.element(toolbar).toBeVisible();

	const layer = editor.selectedLayers[0];
	editor.updateLayer(layer.id, {
		transform: { ...layer.transform, y: 50 },
		text: { ...layer.text!, font_size: 200, line_height: 1 }
	});
	// Two lines of 200 px, from 50 px down the page.
	const wordsEnd = () => {
		const stage = screen.getByTestId('image-editor-stage').element().getBoundingClientRect();
		return stage.top + 450 * editor.zoom;
	};
	await expect
		.poll(() => toolbar.element().getBoundingClientRect().top)
		.toBeGreaterThanOrEqual(wordsEnd());
});
