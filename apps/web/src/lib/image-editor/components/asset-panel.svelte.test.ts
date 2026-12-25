import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { ImageEditorController } from '../editor.svelte';
import { blankImageEditorDocument } from '../document';
import { storeGuestImageEditorMedia } from '../local-persistence';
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

it('hands files chosen on this device to the editor', async () => {
	const editor = editorFor(`local_${crypto.randomUUID()}`, 'local');
	const onfiles = vi.fn();
	const screen = render(Fixture, { editor, guestMode: true, onfiles });
	const input = screen.container.querySelector<HTMLInputElement>('input[type=file]')!;

	await userEvent.upload(input, await pngFile('guest.png'));

	await expect.poll(() => onfiles.mock.calls.length).toBe(1);
	expect(onfiles.mock.calls[0][0].map((file: File) => file.name)).toEqual(['guest.png']);
});

it('puts a chosen picture in the place of the one being replaced', async () => {
	const designID = `local_${crypto.randomUUID()}`;
	const editor = editorFor(designID, 'local');
	const old = await storeGuestImageEditorMedia(designID, await pngFile('old.png'));
	const next = await storeGuestImageEditorMedia(designID, await pngFile('next.png'));
	editor.addImage({ id: old.id, name: 'old.png', width: 8, height: 8 });
	const layerID = editor.selectedLayers[0].id;
	const place = { ...editor.selectedLayers[0].transform };
	editor.startReplacing(layerID);
	const ondone = vi.fn();
	const screen = render(Fixture, { editor, guestMode: true, ondone });

	await expect.element(screen.getByRole('heading', { name: 'Replace image' })).toBeVisible();
	await expect
		.element(screen.getByRole('button', { name: 'Rectangle', exact: true }))
		.not.toBeInTheDocument();
	await screen.getByRole('button', { name: /next\.png/ }).click();

	await expect.poll(() => imageMediaIDs(editor)).toEqual([next.id]);
	expect(editor.activePage!.layers[0].id).toBe(layerID);
	expect(editor.activePage!.layers[0].transform).toEqual(place);
	expect(ondone).toHaveBeenCalledOnce();
	editor.undo();
	expect(imageMediaIDs(editor)).toEqual([old.id]);
});
