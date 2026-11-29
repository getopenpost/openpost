import { expect, it, vi } from 'vitest';
import { migrateGuestImageEditorDesign } from './guest-migration';
import {
	createGuestImageEditorDesignFromImage,
	deleteGuestImageEditorDesign,
	listGuestImageEditorDesigns
} from './local-persistence';

vi.mock('$lib/media-upload-client', () => ({
	uploadMediaFile: vi.fn(async () => ({ id: 'workspace-media' }))
}));

vi.mock('./api', () => ({
	createImageEditorDesign: vi.fn(async () => ({ id: 'cloud-design', revision: 1 })),
	saveImageEditorDesign: vi.fn(async () => ({ id: 'cloud-design', revision: 2 }))
}));

async function pngFile(): Promise<File> {
	const canvas = new OffscreenCanvas(4, 4);
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#f97316';
	context.fillRect(0, 0, 4, 4);
	const blob = await canvas.convertToBlob({ type: 'image/png' });
	return new File([blob], 'photo.png', { type: 'image/png' });
}

it('replaces a staged local import with the cloud design instead of listing both', async () => {
	const local = await createGuestImageEditorDesignFromImage(await pngFile(), 'photo');
	try {
		const migrated = await migrateGuestImageEditorDesign(local.id, 'workspace', {
			discardLocal: true
		});

		expect(migrated).toEqual({ id: 'cloud-design', alreadyMigrated: false });
		const localIDs = (await listGuestImageEditorDesigns(50)).map((design) => design.id);
		expect(localIDs).not.toContain(local.id);
	} finally {
		await deleteGuestImageEditorDesign(local.id);
	}
});
