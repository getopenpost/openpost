/*
 * Media files in the folder connected to a device project. Imports link the
 * file in place: its handle comes from the folder the person already granted.
 */
import { getWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { m } from '#lib/paraglide/messages.js';
import { UserFacingError } from '#lib/errors.ts';
import { importFile } from './import.svelte';
import { mediaPool } from './pool.svelte';

const MEDIA_FILE =
	/\.(mp4|mov|m4v|mkv|webm|mp3|m4a|aac|wav|ogg|opus|flac|jpe?g|png|webp|avif|gif)$/i;
/** Folders the editor itself writes: copies, caches and project files. */
const EDITOR_FOLDERS = new Set(['projects', 'media', 'content']);
const MAX_FILES = 1000;
const MAX_DEPTH = 6;

export interface FolderMediaFile {
	path: string;
	size_mb: number;
	media_id?: string;
}

function connectedFolder(): FileSystemDirectoryHandle {
	const root = getWorkspaceRoot();
	if (!root) throw new UserFacingError(m.video_editor_folder_not_connected());
	return root;
}

function isDirectory(handle: FileSystemHandle): handle is FileSystemDirectoryHandle {
	return handle.kind === 'directory';
}

function isFile(handle: FileSystemHandle): handle is FileSystemFileHandle {
	return handle.kind === 'file';
}

function segmentsOf(path: string): string[] {
	const parts = path.normalize('NFC').split(/[\\/]/).filter(Boolean);
	if (parts.some((part) => part === '..' || part === '.'))
		throw new UserFacingError(m.video_editor_folder_file_missing({ path }));
	return parts;
}

/** Finds a child by name, tolerating the decomposed accents some systems write. */
async function child(
	directory: FileSystemDirectoryHandle,
	name: string
): Promise<FileSystemHandle | null> {
	for await (const entry of directory.values())
		if (entry.name.normalize('NFC') === name) return entry;
	return null;
}

async function resolveHandle(path: string): Promise<FileSystemHandle> {
	let current: FileSystemHandle = connectedFolder();
	for (const part of segmentsOf(path)) {
		const next = isDirectory(current) ? await child(current, part) : null;
		if (!next) throw new UserFacingError(m.video_editor_folder_file_missing({ path }));
		current = next;
	}
	return current;
}

function importedId(fileName: string, size: number): string | undefined {
	return mediaPool.order.find((id) => {
		const media = mediaPool.get(id);
		return (
			media !== undefined &&
			(media.sourceFileName ?? media.fileName) === fileName &&
			(media.sourceFileSize ?? media.fileSize) === size &&
			mediaPool.entry(id)?.status === 'ready'
		);
	});
}

export async function listFolderMedia(path: string): Promise<FolderMediaFile[]> {
	const start = await resolveHandle(path);
	if (!isDirectory(start)) throw new UserFacingError(m.video_editor_folder_file_missing({ path }));
	const files: FolderMediaFile[] = [];
	async function visit(directory: FileSystemDirectoryHandle, prefix: string, depth: number) {
		for await (const entry of directory.values()) {
			if (files.length >= MAX_FILES) return;
			if (entry.name.startsWith('.')) continue;
			const entryPath = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (isDirectory(entry)) {
				if (depth < MAX_DEPTH && !(prefix === '' && EDITOR_FOLDERS.has(entry.name)))
					await visit(entry, entryPath, depth + 1);
			} else if (isFile(entry) && MEDIA_FILE.test(entry.name)) {
				const file = await entry.getFile();
				files.push({
					path: entryPath,
					size_mb: Math.round(file.size / 100_000) / 10,
					media_id: importedId(entry.name, file.size)
				});
			}
		}
	}
	await visit(start, segmentsOf(path).join('/'), 0);
	return files.sort((a, b) => a.path.localeCompare(b.path));
}

export async function importFolderFiles(
	projectId: string,
	paths: readonly string[]
): Promise<{ path: string; media_id: string; duration_seconds?: number }[]> {
	const handles: { path: string; handle: FileSystemFileHandle }[] = [];
	for (const path of paths) {
		const handle = await resolveHandle(path);
		if (!isFile(handle) || !MEDIA_FILE.test(handle.name))
			throw new UserFacingError(m.video_editor_folder_file_missing({ path }));
		handles.push({ path, handle });
	}
	const imported = [];
	for (const { path, handle } of handles) {
		const { size } = await handle.getFile();
		const id =
			importedId(handle.name, size) ??
			(await importFile(handle, { storageMode: 'link', projectId }));
		const media = mediaPool.get(id);
		imported.push({
			path,
			media_id: id,
			duration_seconds: media?.duration ? Math.round(media.duration * 100) / 100 : undefined
		});
	}
	return imported;
}
