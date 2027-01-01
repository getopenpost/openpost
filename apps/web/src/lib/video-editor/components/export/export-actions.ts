/* What a finished export offers: download it, open it in a tab, or upload it for a post. */
import { openFile } from '#lib/leave-app.ts';
import { readExportFile } from '../../workspace-fs/exports';
import { downloadBlob } from '@openpost/editor-shared/download-blob';
import { UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';

async function readSaved(savedPath: string): Promise<Blob> {
	const blob = await readExportFile(savedPath.split('/'));
	if (!blob) throw new UserFacingError(m.video_editor_saved_exports_missing());
	return blob;
}

function fileName(savedPath: string): string {
	return savedPath.split('/').at(-1) ?? savedPath;
}

export async function downloadSavedExport(savedPath: string): Promise<void> {
	downloadBlob(await readSaved(savedPath), fileName(savedPath));
}

/** Open the file in a new tab. */
export async function openSavedExport(savedPath: string): Promise<void> {
	await openFile(readSaved(savedPath));
}

/** Upload a saved export to Workspace Media; returns the media id. */
export async function postSavedExport(savedPath: string, workspaceId: string): Promise<string> {
	const [blob, { sendToOpenPost }] = await Promise.all([
		readSaved(savedPath),
		import('../../send-to-openpost')
	]);
	const uploaded = await sendToOpenPost({
		workspaceId,
		blob,
		fileName: fileName(savedPath)
	});
	return uploaded.mediaId;
}
