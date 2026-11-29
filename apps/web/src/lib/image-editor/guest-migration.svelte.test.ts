import { expect, it } from 'vitest';
import {
	createGuestImageEditorDesignFromImage,
	deleteGuestImageEditorDesign,
	finishGuestImageEditorMigration,
	guestImageEditorMigrationTarget,
	listGuestImageEditorDesigns
} from './local-persistence';

async function pngFile(): Promise<File> {
	const canvas = new OffscreenCanvas(4, 4);
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#f97316';
	context.fillRect(0, 0, 4, 4);
	const blob = await canvas.convertToBlob({ type: 'image/png' });
	return new File([blob], 'photo.png', { type: 'image/png' });
}

async function localIDs(): Promise<string[]> {
	return (await listGuestImageEditorDesigns(50)).map((design) => design.id);
}

it('removes a staged local import once the cloud design replaces it', async () => {
	const local = await createGuestImageEditorDesignFromImage(await pngFile(), 'photo');
	try {
		await finishGuestImageEditorMigration(local.id, 'cloud-design', { discardLocal: true });

		expect(await localIDs()).not.toContain(local.id);
	} finally {
		await deleteGuestImageEditorDesign(local.id);
	}
});

it('keeps a migrated local design and remembers its cloud copy', async () => {
	const local = await createGuestImageEditorDesignFromImage(await pngFile(), 'photo');
	try {
		await finishGuestImageEditorMigration(local.id, 'cloud-design');

		expect(await localIDs()).toContain(local.id);
		expect(await guestImageEditorMigrationTarget(local.id)).toBe('cloud-design');
	} finally {
		await deleteGuestImageEditorDesign(local.id);
	}
});
