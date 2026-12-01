import { m } from '#lib/paraglide/messages.js';
import { UserFacingError } from '#lib/errors.ts';
import { updateMedia } from '../workspace-fs/media';
import { mediaPool } from './pool.svelte';

/**
 * The file name a rename produces. The extension is kept (the server and the
 * decoders read it), so "Intro" for "take-3.mp4" becomes "Intro.mp4".
 */
export function renamedFileName(current: string, requested: string): string {
	const trimmed = requested.trim().replace(/[\\/]/g, '-');
	const dot = current.lastIndexOf('.');
	const extension = dot > 0 ? current.slice(dot) : '';
	if (!trimmed) return current;
	if (extension && trimmed.toLowerCase().endsWith(extension.toLowerCase())) return trimmed;
	const requestedDot = trimmed.lastIndexOf('.');
	const base = requestedDot > 0 ? trimmed.slice(0, requestedDot) : trimmed;
	return `${base || trimmed}${extension}`;
}

/**
 * Renames a media item everywhere it is shown. Local media updates the
 * workspace metadata; Cloud media goes through `renameCloud`.
 */
export async function renameMedia(
	id: string,
	requested: string,
	renameCloud?: (id: string, fileName: string) => Promise<void>
): Promise<void> {
	const entry = mediaPool.entry(id);
	if (!entry) return;
	const fileName = renamedFileName(entry.media.fileName, requested);
	if (fileName === entry.media.fileName) return;
	if (entry.media.storageType === 'cloud') {
		if (!renameCloud) throw new UserFacingError(m.common_rename_failed());
		await renameCloud(id, fileName);
	} else {
		await updateMedia(id, { fileName });
	}
	const current = mediaPool.entry(id);
	if (current) mediaPool.upsert({ ...current.media, fileName }, current.status, current.progress);
}
