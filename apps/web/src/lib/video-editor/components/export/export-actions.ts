/* What a finished export offers: download it, open it in a tab, or upload it for a post. */
import { readExportFile } from '../../workspace-fs/exports';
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
	const blob = await readSaved(savedPath);
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = fileName(savedPath);
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * Open the file in a new tab. The tab opens during the click so pop-up
 * blockers allow it, then receives the file once it is read.
 */
export async function openSavedExport(savedPath: string): Promise<void> {
	const tab = window.open('', '_blank');
	try {
		const url = URL.createObjectURL(await readSaved(savedPath));
		if (tab) tab.location.href = url;
		else window.location.assign(url);
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
	} catch (error) {
		tab?.close();
		throw error;
	}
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
