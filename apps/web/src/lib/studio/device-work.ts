/**
 * Work kept on this device: Image Editor designs in this browser and Video
 * Editor projects in the connected folder. Reads only what this browser may
 * already read and never asks for permission.
 */
import type { LocalImageEditorDesign } from '#lib/image-editor/local-persistence.ts';

export interface DeviceVideo {
	id: string;
	name: string;
	updatedAt: number;
	poster: Blob | null;
}

/** The newest local designs, with their pictures ready to draw. Call `release` when done. */
export async function loadDeviceDesigns(
	limit: number
): Promise<{ designs: LocalImageEditorDesign[]; release: () => void }> {
	const [{ listGuestImageEditorDesigns, warmGuestImageEditorPreviewMedia }, media] =
		await Promise.all([
			import('#lib/image-editor/local-persistence.ts'),
			import('#lib/image-editor/local-media-url.ts')
		]);
	const designs = await listGuestImageEditorDesigns(limit);
	for (const design of designs) media.retainLocalImageEditorMediaForDesign(design.id);
	await Promise.all(
		designs.map((design) => warmGuestImageEditorPreviewMedia(design.document).catch(() => []))
	);
	return {
		designs,
		release: () => {
			for (const design of designs) media.releaseLocalImageEditorMediaForDesign(design.id);
		}
	};
}

/** The newest projects in the connected folder, when this browser may still read it. */
export async function loadDeviceVideos(limit: number): Promise<DeviceVideo[]> {
	const workspace = await import('@openpost/editor-shared/workspace');
	if (!workspace.getWorkspaceRoot()) {
		const record = await workspace.getWorkspaceHandleRecord();
		if (!record) return [];
		// SAFETY: workspace records always store a directory handle.
		const handle = record.handle as FileSystemDirectoryHandle;
		if ((await workspace.queryHandlePermission(handle)) !== 'granted') return [];
		workspace.setWorkspaceRoot(handle);
	}
	const { getAllProjects, getProjectThumbnail } =
		await import('#lib/video-editor/workspace-fs/projects.ts');
	const newest = (await getAllProjects())
		.toSorted((left, right) => right.updatedAt - left.updatedAt)
		.slice(0, limit);
	return Promise.all(
		newest.map(async (project) => ({
			id: project.id,
			name: project.name,
			updatedAt: project.updatedAt,
			poster: await getProjectThumbnail(project.id).catch(() => null)
		}))
	);
}
