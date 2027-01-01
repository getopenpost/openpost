/**
 * Opens a file someone brought to Studio in the tool that fits it, as a new
 * design or project in the workspace. The editors' own code loads on demand.
 */
import { resolveAppPath } from '#lib/app-path.ts';
import { m } from '#lib/paraglide/messages.js';

export type StudioFileTool = 'image' | 'trim' | 'video';
export type StudioFileKind = 'image' | 'video';

function isTimed(type: string): boolean {
	return type.startsWith('video/') || type.startsWith('audio/');
}

/** What the files are together, or null when no single tool opens all of them. */
export function studioFileKind(
	items: ReadonlyArray<{ readonly type: string; readonly name?: string }>
): StudioFileKind | null {
	if (items.length === 1 && items[0]?.type.startsWith('image/')) return 'image';
	return items.length > 0 &&
		items.every(({ type, name }) => isTimed(type) || (!type && /\.(?:mkv|mov)$/i.test(name ?? '')))
		? 'video'
		: null;
}

function baseName(file: File): string {
	return file.name.replace(/\.[^.]+$/u, '');
}

/** Creates the design or project and returns where to continue. */
export async function openStudioFiles(
	files: readonly File[],
	tool: StudioFileTool,
	workspaceId: string
): Promise<string> {
	const first = files[0];
	if (!first) throw new Error(m.studio_drop_unsupported());
	if (tool === 'image') {
		const [
			{ createGuestImageEditorDesignFromImage },
			{ migrateGuestImageEditorDesign },
			{ createDesignOrLocal }
		] = await Promise.all([
			import('#lib/image-editor/local-persistence.ts'),
			import('#lib/image-editor/guest-migration.ts'),
			import('#lib/image-editor/create-design.ts')
		]);
		const local = await createGuestImageEditorDesignFromImage(
			first,
			baseName(first) || m.image_editor_untitled_design()
		);
		const design = await createDesignOrLocal(
			workspaceId,
			() => migrateGuestImageEditorDesign(local.id, workspaceId, { discardLocal: true }),
			async () => local
		);
		return resolveAppPath(`/image-editor/${design.id}`);
	}
	const { createSeededProject } = await import('#lib/video-editor/project/seed-project.ts');
	const trimming = tool === 'trim';
	const project = await createSeededProject(
		{
			name: baseName(first) || m.video_editor_project_untitled(),
			sources: files.map((file) => ({ file })),
			snapCutsToKeyframes: trimming,
			// Quick trim cuts one source; several files open in the full editor.
			quickTrim: trimming && files.length === 1
		},
		workspaceId
	);
	return resolveAppPath(`/video-editor/${encodeURIComponent(project.projectId)}?storage=cloud`);
}
