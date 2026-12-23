/**
 * Final render outputs from the export queue.
 *
 * Saves to the project's own `projects/{id}/exports/` folder so outputs are
 * grouped with the project and removed with it. Filenames are de-duplicated
 * (` (2)`, ` (3)`, …) so re-rendering doesn't overwrite a previous result.
 *
 * Ported from FreeCut (MIT) — workspace-fs/exports.ts.
 */

import { exportStorageRoot } from './export-storage';
import {
	exists,
	listDirectory,
	readBlob,
	readDirectoryFiles,
	removeEntry,
	withKeyLock,
	writeBlob
} from '@openpost/editor-shared/workspace';
import {
	EXPORTS_DIR,
	PROJECTS_DIR,
	exportFilePath,
	projectExportFilePath,
	projectExportsDir,
	sanitizeWorkspaceFileName
} from '@openpost/editor-shared/workspace';

const ABANDONED_EXPORT_AGE_MS = 24 * 60 * 60 * 1000;

export interface SavedExport {
	/** The on-disk filename actually used (after de-duplication). */
	fileName: string;
	/** Workspace-root-relative path, forward-slash separated (for display). */
	relPath: string;
}

export interface ExportEntry {
	name: string;
	kind: 'file' | 'directory';
	size: number;
	lastModified: number;
	/** Workspace-relative path segments — used to read/delete the file. */
	path: string[];
}

function suffixFileName(fileName: string, n: number): string {
	const dot = fileName.lastIndexOf('.');
	const hasExt = dot > 0;
	const stem = hasExt ? fileName.slice(0, dot) : fileName;
	const ext = hasExt ? fileName.slice(dot) : '';
	return `${stem} (${n})${ext}`;
}

async function uniqueFileName(
	root: FileSystemDirectoryHandle,
	pathOf: (name: string) => string[],
	fileName: string
): Promise<string> {
	const safe = sanitizeWorkspaceFileName(fileName);
	if (!(await exists(root, pathOf(safe)))) return safe;
	for (let n = 2; n < 1000; n++) {
		const candidate = suffixFileName(safe, n);
		if (!(await exists(root, pathOf(candidate)))) return candidate;
	}
	return suffixFileName(safe, Date.now());
}

/**
 * Save a rendered blob to the project's `exports/` folder. Falls back to a
 * top-level `exports/` only when no project id is given.
 */
export async function saveExportFile(
	projectId: string | undefined,
	fileName: string,
	data: Blob
): Promise<SavedExport> {
	const root = await exportStorageRoot(projectId);
	const pathOf = projectId
		? (name: string) => projectExportFilePath(projectId, name)
		: (name: string) => exportFilePath(name);
	const relBase = projectId ? `${PROJECTS_DIR}/${projectId}/${EXPORTS_DIR}` : EXPORTS_DIR;

	const name = await uniqueFileName(root, pathOf, fileName);
	await writeBlob(root, pathOf(name), data);
	return { fileName: name, relPath: `${relBase}/${name}` };
}

interface OpenExportFile extends SavedExport {
	handle: FileSystemFileHandle;
	/** Its bytes appear in the file when it closes; until then the file is empty. */
	writable: FileSystemWritableFileStream;
	remove(): Promise<void>;
}

/** While an export runs its file is empty, and Chromium collects the bytes in a file beside it. */
function isUnfinished({ name, blob }: { name: string; blob: Blob }): boolean {
	return blob.size === 0 || name.endsWith('.crswap');
}

/** Delete what is left of exports whose browser closed before they were complete. */
async function removeAbandonedExports(
	root: FileSystemDirectoryHandle,
	directory: string[]
): Promise<void> {
	const cutoff = Date.now() - ABANDONED_EXPORT_AGE_MS;
	try {
		for (const file of await readDirectoryFiles(root, directory)) {
			// SAFETY: readDirectoryFiles returns File-backed blobs.
			if (isUnfinished(file) && (file.blob as File).lastModified < cutoff)
				await removeEntry(root, [...directory, file.name]);
		}
	} catch {
		// Cleanup must not block a new export.
	}
}

/** Reserve a name in the project's `exports/` folder and open that file for writing. */
export async function openExportFile(projectId: string, fileName: string): Promise<OpenExportFile> {
	const root = await exportStorageRoot(projectId);
	const directory = projectExportsDir(projectId);
	await removeAbandonedExports(root, directory);
	return withKeyLock(`openExportFile:${projectId}`, async () => {
		const name = await uniqueFileName(
			root,
			(candidate) => projectExportFilePath(projectId, candidate),
			fileName
		);
		let folder = root;
		for (const segment of directory)
			folder = await folder.getDirectoryHandle(segment, { create: true });
		const handle = await folder.getFileHandle(name, { create: true });
		const remove = () => removeEntry(root, [...directory, name]);
		try {
			return {
				fileName: name,
				relPath: [...directory, name].join('/'),
				handle,
				writable: await handle.createWritable(),
				remove
			};
		} catch (error) {
			await remove();
			throw error;
		}
	});
}

function generatedDirectoryTimestamp(name: string): number {
	const match = /__(\d{13})-[0-9a-f]+$/i.exec(name);
	return match ? Number(match[1]) : 0;
}

/** List a project's saved export files and image-sequence directories, newest first. */
export async function listExportEntries(projectId: string): Promise<ExportEntry[]> {
	const root = await exportStorageRoot(projectId);
	const directory = projectExportsDir(projectId);
	const [directoryEntries, files] = await Promise.all([
		listDirectory(root, directory),
		readDirectoryFiles(root, directory)
	]);
	const filesByName = new Map(files.map((file) => [file.name, file.blob]));
	return directoryEntries
		.flatMap((entry): ExportEntry[] => {
			const path = projectExportFilePath(projectId, entry.name);
			if (entry.kind === 'directory') {
				return [
					{
						name: entry.name,
						kind: 'directory',
						size: 0,
						lastModified: generatedDirectoryTimestamp(entry.name),
						path
					}
				];
			}
			const blob = filesByName.get(entry.name);
			if (!blob || isUnfinished({ name: entry.name, blob })) return [];
			return [
				{
					name: entry.name,
					kind: 'file',
					size: blob.size,
					// SAFETY: readDirectoryFiles returns File-backed blobs.
					lastModified: (blob as File).lastModified ?? 0,
					path
				}
			];
		})
		.sort(
			(left, right) => right.lastModified - left.lastModified || left.name.localeCompare(right.name)
		);
}

export async function readExportFile(path: string[]): Promise<Blob | null> {
	return readBlob(await exportStorageRoot(path[0] === PROJECTS_DIR ? path[1] : undefined), path);
}

export async function deleteExportEntry(path: string[], recursive = false): Promise<void> {
	return removeEntry(
		await exportStorageRoot(path[0] === PROJECTS_DIR ? path[1] : undefined),
		path,
		{ recursive }
	);
}
