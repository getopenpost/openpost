import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { ImageEditorController } from '../editor.svelte';
import { blankImageEditorDocument } from '../document';
import { isLocalImageEditorMediaID } from '../local-media-url';
import { listGuestImageEditorMedia } from '../local-persistence';
import Fixture from './asset-panel.fixture.svelte';
import '../../../routes/layout.css';

function editorFor(id: string, workspaceID: string) {
	const editor = new ImageEditorController();
	editor.load({
		id,
		workspace_id: workspaceID,
		created_by_id: 'test',
		can_edit: true,
		revision: 1,
		created_at: '2026-11-29',
		updated_at: '2026-11-29',
		document: blankImageEditorDocument({
			key: 'custom',
			name: 'Test',
			default_format: 'png',
			profiles: [],
			width_px: 1080,
			height_px: 1080
		})
	});
	return editor;
}

async function pngFile(name: string): Promise<File> {
	const canvas = new OffscreenCanvas(8, 8);
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#c33';
	context.fillRect(0, 0, 8, 8);
	return new File([await canvas.convertToBlob({ type: 'image/png' })], name, {
		type: 'image/png'
	});
}

function imageMediaIDs(editor: ImageEditorController): string[] {
	return (editor.activePage?.layers ?? []).flatMap((layer) =>
		layer.image ? [layer.image.media_id] : []
	);
}

it('never stores a cloud design upload as device-only media', async () => {
	const designID = crypto.randomUUID();
	const editor = editorFor(designID, crypto.randomUUID());
	const screen = render(Fixture, { editor, guestMode: false });
	const file = await pngFile('cloud.png');

	for (const input of screen.container.querySelectorAll<HTMLInputElement>('input[type=file]')) {
		await userEvent.upload(input, file);
	}
	await new Promise((resolve) => setTimeout(resolve, 300));

	expect(imageMediaIDs(editor).filter(isLocalImageEditorMediaID)).toEqual([]);
	expect(await listGuestImageEditorMedia(designID)).toEqual([]);
});

it('adds a guest design upload as device media on the canvas', async () => {
	const designID = `local_${crypto.randomUUID()}`;
	const editor = editorFor(designID, 'local');
	const screen = render(Fixture, { editor, guestMode: true });
	const input = screen.container.querySelector<HTMLInputElement>('input[type=file]')!;

	await userEvent.upload(input, await pngFile('guest.png'));

	await expect.poll(() => imageMediaIDs(editor)).toHaveLength(1);
	expect(isLocalImageEditorMediaID(imageMediaIDs(editor)[0])).toBe(true);
	expect((await listGuestImageEditorMedia(designID)).map((item) => item.id)).toEqual(
		imageMediaIDs(editor)
	);
});
