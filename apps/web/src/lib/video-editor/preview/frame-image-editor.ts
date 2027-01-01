import { createDesignOrLocal } from '#lib/image-editor/create-design.ts';

/** Use the Image Editor's import path, retaining local recovery if cloud upload fails. */
export async function createImageDesignFromFrame(file: File, workspaceId: string): Promise<string> {
	const { createGuestImageEditorDesignFromImage } =
		await import('#lib/image-editor/local-persistence.ts');
	const local = await createGuestImageEditorDesignFromImage(
		file,
		file.name.replace(/\.[^.]+$/u, '')
	);
	const design = await createDesignOrLocal(
		workspaceId,
		async () => {
			const { migrateGuestImageEditorDesign } =
				await import('#lib/image-editor/guest-migration.ts');
			return migrateGuestImageEditorDesign(local.id, workspaceId, { discardLocal: true });
		},
		async () => local
	);
	return design.id;
}
