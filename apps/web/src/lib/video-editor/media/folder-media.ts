/*
 * Media and folder helpers for the directory connected to a device project.
 * Imports link files in place using handles from the folder the user granted.
 */
import { getWorkspaceRoot, notifyPermissionLost } from '@openpost/editor-shared/workspace';
import { m } from '#lib/paraglide/messages.js';
import { toUserMessage, UserFacingError } from '#lib/errors.ts';
import { updateMedia } from '../workspace-fs/media';
import { associateMediaBatchWithProject } from '../workspace-fs/project-media';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { importFile } from './import.svelte';
import { mediaPool } from './pool.svelte';
import { refreshChangedMedia } from './refresh-changed-media';

const VIDEO_FILE = /\.(mp4|mov|m4v|mkv|webm)$/i;
const AUDIO_FILE = /\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i;
const IMAGE_FILE = /\.(jpe?g|png|webp|avif|gif)$/i;

/** Top-level folders the editor itself owns: projects, media metadata/copies and caches. */
export const EDITOR_FOLDERS = new Set(['projects', 'media', 'content']);
/** Top-level metadata files the editor itself owns inside the workspace root. */
const EDITOR_ROOT_FILES = new Set(['index.json']);
/** Folders skipped anywhere inside the connected folder during scans. */
const IGNORED_SCAN_FOLDERS = new Set(['node_modules']);

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;

const DEFAULT_MAX_FILES = 1000;
const DEFAULT_MAX_FOLDERS = 500;
const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_IMPORT_FILES = 100;
const FOLDER_IMPORT_CONCURRENCY = 4;
const FOLDER_STAT_CONCURRENCY = 8;

export type FolderFileKind = 'video' | 'audio' | 'image' | 'other';

export interface FolderMediaFile {
	path: string;
	kind: FolderFileKind;
	size_mb: number;
	modified_at: string;
	media_id?: string;
}

export interface FolderListing {
	files: FolderMediaFile[];
	folders: string[];
	truncated: boolean;
	truncated_reason?: string;
}

export interface ListFolderOptions {
	includeOtherFiles?: boolean;
	maxFiles?: number;
	maxFolders?: number;
	maxDepth?: number;
}

export interface FolderImportedFile {
	path: string;
	media_id: string;
	duration_seconds?: number;
	/** For a file imported before: whether it had changed on disk, so its clips show a new version. */
	refreshed?: boolean;
	clip_ids?: string[];
	shortened_clip_ids?: string[];
}

export interface FolderImportFailure {
	path: string;
	message: string;
}

export interface FolderImportResult {
	imported: FolderImportedFile[];
	failed: FolderImportFailure[];
	truncated?: boolean;
}

export interface ImportFolderInput {
	path?: string;
	paths?: readonly string[];
	maxFiles?: number;
}

export function connectedFolder(): FileSystemDirectoryHandle {
	const root = getWorkspaceRoot();
	if (!root) throw new UserFacingError(m.video_editor_folder_not_connected());
	return root;
}

/** The message for a failed folder command. A lost permission also opens the editor's reconnect screen. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught failures have no narrower type.
export function folderErrorMessage(error: unknown, fallback: string): string {
	if (error instanceof DOMException && error.name === 'NotAllowedError') {
		notifyPermissionLost();
		return m.video_editor_gate_permission_lost();
	}
	return toUserMessage(error, fallback);
}

export function isDirectory(handle: FileSystemHandle): handle is FileSystemDirectoryHandle {
	return handle.kind === 'directory';
}

export function isFile(handle: FileSystemHandle): handle is FileSystemFileHandle {
	return handle.kind === 'file';
}

export async function isSameHandle(a: FileSystemHandle, b: FileSystemHandle): Promise<boolean> {
	try {
		return await a.isSameEntry(b);
	} catch {
		return false;
	}
}

export function classifyFolderFile(name: string): FolderFileKind {
	if (VIDEO_FILE.test(name)) return 'video';
	if (AUDIO_FILE.test(name)) return 'audio';
	if (IMAGE_FILE.test(name)) return 'image';
	return 'other';
}

export function isSupportedMediaFileName(name: string): boolean {
	return classifyFolderFile(name) !== 'other';
}

export function isEditorReservedRoot(segment: string): boolean {
	return EDITOR_FOLDERS.has(segment.normalize('NFC').toLowerCase());
}

function isIgnoredScanFolder(segment: string): boolean {
	return IGNORED_SCAN_FOLDERS.has(segment.normalize('NFC').toLowerCase());
}

export function isEditorReservedRootFile(segments: readonly string[]): boolean {
	return (
		segments.length === 1 && EDITOR_ROOT_FILES.has(segments[0]!.normalize('NFC').toLowerCase())
	);
}

/** Finds a child by NFC-normalized name, tolerating decomposed accents some systems write. */
export async function childByNfc(
	directory: FileSystemDirectoryHandle,
	name: string
): Promise<FileSystemHandle | null> {
	const wanted = name.normalize('NFC');
	for await (const entry of directory.values()) {
		if (entry.name.normalize('NFC') === wanted) return entry;
	}
	return null;
}

function formatModifiedAt(timestamp: number): string {
	const safe = Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : 0;
	return `${new Date(safe).toISOString().slice(0, 19)}Z`;
}

function parseVisiblePath(rawPath: string, allowEmpty: boolean): string[] {
	const normalized = rawPath.normalize('NFC');
	if (normalized === '') {
		if (allowEmpty) return [];
		throw new UserFacingError(m.video_editor_folder_file_missing({ path: rawPath }));
	}
	if (
		normalized.startsWith('/') ||
		normalized.startsWith('\\') ||
		WINDOWS_DRIVE_PREFIX.test(normalized)
	) {
		throw new UserFacingError(m.video_editor_folder_file_missing({ path: rawPath }));
	}
	const trimmed = normalized.replace(/[\\/]+$/, '');
	if (trimmed === '') {
		if (allowEmpty) return [];
		throw new UserFacingError(m.video_editor_folder_file_missing({ path: rawPath }));
	}
	const parts = trimmed.split(/[\\/]/);
	for (const part of parts) {
		if (part === '' || part === '.' || part === '..' || part.startsWith('.')) {
			throw new UserFacingError(m.video_editor_folder_file_missing({ path: rawPath }));
		}
	}
	if ((parts[0] && isEditorReservedRoot(parts[0])) || isEditorReservedRootFile(parts)) {
		throw new UserFacingError(m.video_editor_folder_file_missing({ path: rawPath }));
	}
	return parts;
}

async function resolveVisibleHandle(
	root: FileSystemDirectoryHandle,
	segments: readonly string[],
	rawPath: string
): Promise<FileSystemHandle> {
	let current: FileSystemHandle = root;
	for (const part of segments) {
		const next = isDirectory(current) ? await childByNfc(current, part) : null;
		if (!next) throw new UserFacingError(m.video_editor_folder_file_missing({ path: rawPath }));
		current = next;
	}
	return current;
}

/** What another program wrote down, such as subtitles or a cut list. */
export async function readFolderText(path: string): Promise<string> {
	const handle = await resolveVisibleHandle(connectedFolder(), parseVisiblePath(path, false), path);
	if (handle.kind !== 'file')
		throw new UserFacingError(m.video_editor_folder_file_missing({ path }));
	// SAFETY: a handle whose kind is "file" is a file handle.
	const file = await (handle as FileSystemFileHandle).getFile();
	return file.text();
}

interface ReadyMediaIndex {
	bySourcePath: Map<string, MediaMetadata>;
	handlesByName: Map<string, MediaMetadata[]>;
	copiedByNameAndSize: Map<string, MediaMetadata>;
}

function buildReadyMediaIndex(): ReadyMediaIndex {
	const bySourcePath = new Map<string, MediaMetadata>();
	const handlesByName = new Map<string, MediaMetadata[]>();
	const copiedByNameAndSize = new Map<string, MediaMetadata>();
	for (const id of mediaPool.order) {
		const entry = mediaPool.entry(id);
		if (!entry || entry.status !== 'ready') continue;
		const media = entry.media;
		if (media.storageType === 'handle' && media.fileHandle) {
			if (media.sourcePath) bySourcePath.set(media.sourcePath.normalize('NFC'), media);
			const key = media.fileHandle.name.normalize('NFC');
			const bucket = handlesByName.get(key);
			if (bucket) bucket.push(media);
			else handlesByName.set(key, [media]);
		} else {
			const mediaName = (media.sourceFileName ?? media.fileName).normalize('NFC');
			const mediaSize = media.sourceFileSize ?? media.fileSize;
			const key = `${mediaName}\0${mediaSize}`;
			if (!copiedByNameAndSize.has(key)) copiedByNameAndSize.set(key, media);
		}
	}
	return { bySourcePath, handlesByName, copiedByNameAndSize };
}

async function findImportedMediaId(
	index: ReadyMediaIndex,
	handle: FileSystemFileHandle,
	entryPath: string,
	fileName: string,
	size: number
): Promise<string | undefined> {
	const wantedPath = entryPath.normalize('NFC');
	const byPath = index.bySourcePath.get(wantedPath);
	if (byPath?.fileHandle && (await isSameHandle(byPath.fileHandle, handle))) {
		return byPath.id;
	}

	const wantedName = fileName.normalize('NFC');
	for (const candidate of index.handlesByName.get(wantedName) ?? []) {
		if (candidate === byPath || !candidate.fileHandle) continue;
		if (await isSameHandle(candidate.fileHandle, handle)) return candidate.id;
	}

	const copied = index.copiedByNameAndSize.get(`${wantedName}\0${size}`);
	if (copied) return copied.id;
	return undefined;
}

async function runWithConcurrency<T>(
	items: readonly T[],
	concurrency: number,
	fn: (item: T, index: number) => Promise<void>
): Promise<void> {
	let cursor = 0;
	const workerCount = Math.min(concurrency, items.length);
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			while (cursor < items.length) {
				const idx = cursor++;
				await fn(items[idx]!, idx);
			}
		})
	);
}

async function hasVisibleChild(directory: FileSystemDirectoryHandle): Promise<boolean> {
	for await (const entry of directory.values()) {
		if (entry.name.startsWith('.')) continue;
		if (isDirectory(entry) && isIgnoredScanFolder(entry.name)) continue;
		return true;
	}
	return false;
}

export async function listFolderMedia(
	path = '',
	options: ListFolderOptions = {}
): Promise<FolderListing> {
	const root = connectedFolder();
	const startSegments = parseVisiblePath(path, true);
	const start = await resolveVisibleHandle(root, startSegments, path);
	if (!isDirectory(start)) {
		throw new UserFacingError(m.video_editor_folder_file_missing({ path }));
	}

	const includeOtherFiles = options.includeOtherFiles ?? false;
	const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
	const maxFolders = options.maxFolders ?? DEFAULT_MAX_FOLDERS;
	const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

	const mediaIndex = buildReadyMediaIndex();
	const rawFiles: Array<{
		entry: FileSystemFileHandle;
		entryPath: string;
		entryName: string;
		kind: FolderFileKind;
	}> = [];
	const folders: string[] = [];
	let filesTruncated = false;
	let foldersTruncated = false;
	let depthTruncated = false;

	async function visit(directory: FileSystemDirectoryHandle, prefix: string, depth: number) {
		for await (const entry of directory.values()) {
			if (entry.name.startsWith('.')) continue;
			const entryName = entry.name.normalize('NFC');
			const entryPath = prefix ? `${prefix}/${entryName}` : entryName;
			if (isDirectory(entry)) {
				if (prefix === '' && isEditorReservedRoot(entryName)) continue;
				if (isIgnoredScanFolder(entryName)) continue;
				if (folders.length < maxFolders) {
					folders.push(entryPath);
				} else {
					foldersTruncated = true;
				}
				if (depth < maxDepth) {
					await visit(entry, entryPath, depth + 1);
				} else if (!depthTruncated && (await hasVisibleChild(entry))) {
					depthTruncated = true;
				}
			} else if (isFile(entry)) {
				if (prefix === '' && EDITOR_ROOT_FILES.has(entryName.toLowerCase())) continue;
				const kind = classifyFolderFile(entryName);
				if (kind === 'other' && !includeOtherFiles) continue;
				if (rawFiles.length >= maxFiles) {
					filesTruncated = true;
					continue;
				}
				rawFiles.push({ entry, entryPath, entryName, kind });
			}
		}
	}

	await visit(start, startSegments.join('/'), 0);
	const files: FolderMediaFile[] = new Array(rawFiles.length);
	await runWithConcurrency(rawFiles, FOLDER_STAT_CONCURRENCY, async (raw, idx) => {
		const file = await raw.entry.getFile();
		const mediaId =
			raw.kind === 'other'
				? undefined
				: await findImportedMediaId(mediaIndex, raw.entry, raw.entryPath, raw.entryName, file.size);
		const item: FolderMediaFile = {
			path: raw.entryPath,
			kind: raw.kind,
			size_mb: Math.round(file.size / 100_000) / 10,
			modified_at: formatModifiedAt(file.lastModified)
		};
		if (mediaId) item.media_id = mediaId;
		files[idx] = item;
	});
	files.sort((a, b) => a.path.localeCompare(b.path));
	folders.sort((a, b) => a.localeCompare(b));

	const reasons: string[] = [];
	if (filesTruncated) reasons.push(`file limit (${maxFiles})`);
	if (foldersTruncated) reasons.push(`folder limit (${maxFolders})`);
	if (depthTruncated) reasons.push(`folder depth limit (${maxDepth})`);

	const truncated = reasons.length > 0;
	const listing: FolderListing = { files, folders, truncated };
	if (truncated) {
		listing.truncated_reason = `Stopped at ${reasons.join(', ')}; pass a subfolder path to inspect the rest.`;
	}
	return listing;
}

export async function importFolderFiles(
	projectId: string,
	input: ImportFolderInput
): Promise<FolderImportResult> {
	const root = connectedFolder();
	const maxImportFiles = input.maxFiles ?? DEFAULT_MAX_IMPORT_FILES;
	const requestedTargets: string[] = [
		...(input.path !== undefined ? [input.path] : []),
		...(input.paths ?? [])
	];

	const queued: Array<{ path: string; handle: FileSystemFileHandle }> = [];
	const seenPaths = new Set<string>();
	const failed: FolderImportFailure[] = [];
	let truncated = false;

	async function collectDirectoryMedia(
		directory: FileSystemDirectoryHandle,
		prefix: string,
		depth: number,
		collected: Array<{ path: string; handle: FileSystemFileHandle }>
	): Promise<void> {
		for await (const entry of directory.values()) {
			if (entry.name.startsWith('.')) continue;
			const entryName = entry.name.normalize('NFC');
			const entryPath = prefix ? `${prefix}/${entryName}` : entryName;
			if (isDirectory(entry)) {
				if (prefix === '' && isEditorReservedRoot(entryName)) continue;
				if (isIgnoredScanFolder(entryName)) continue;
				if (depth < DEFAULT_MAX_DEPTH) {
					await collectDirectoryMedia(entry, entryPath, depth + 1, collected);
				}
			} else if (isFile(entry) && isSupportedMediaFileName(entryName)) {
				collected.push({ path: entryPath, handle: entry });
			}
		}
	}

	for (const rawTarget of requestedTargets) {
		let segments: string[];
		let handle: FileSystemHandle;
		try {
			segments = parseVisiblePath(rawTarget, true);
			handle = await resolveVisibleHandle(root, segments, rawTarget);
		} catch (error) {
			failed.push({
				path: rawTarget,
				message: toUserMessage(error, m.video_editor_folder_file_missing({ path: rawTarget }))
			});
			continue;
		}

		const normalizedPath = segments.join('/');
		if (isDirectory(handle)) {
			const collected: Array<{ path: string; handle: FileSystemFileHandle }> = [];
			await collectDirectoryMedia(handle, normalizedPath, 0, collected);
			collected.sort((a, b) => a.path.localeCompare(b.path));
			if (collected.length === 0) {
				failed.push({
					path: rawTarget || '/',
					message: m.video_editor_folder_empty({ path: rawTarget || root.name })
				});
				continue;
			}
			for (const entry of collected) {
				if (seenPaths.has(entry.path)) continue;
				seenPaths.add(entry.path);
				queued.push(entry);
			}
			continue;
		}

		if (!isFile(handle) || !isSupportedMediaFileName(handle.name)) {
			failed.push({
				path: rawTarget,
				message: m.video_editor_folder_not_media({ path: rawTarget })
			});
			continue;
		}
		if (seenPaths.has(normalizedPath)) continue;
		seenPaths.add(normalizedPath);
		queued.push({ path: normalizedPath, handle });
	}

	const mediaIndex = buildReadyMediaIndex();
	type PlannedImport = {
		index: number;
		path: string;
		handle: FileSystemFileHandle;
		existingId?: string;
		error?: string;
	};
	const inspected: PlannedImport[] = new Array(queued.length);
	await runWithConcurrency(queued, FOLDER_STAT_CONCURRENCY, async ({ path, handle }, idx) => {
		try {
			const { size } = await handle.getFile();
			const existingId = await findImportedMediaId(mediaIndex, handle, path, handle.name, size);
			inspected[idx] = { index: idx, path, handle, existingId };
		} catch (error) {
			inspected[idx] = {
				index: idx,
				path,
				handle,
				error: folderErrorMessage(error, m.video_editor_media_import_failed())
			};
		}
	});

	// The limit counts new imports only, in deterministic order, so repeating the call continues.
	let added = 0;
	const toProcess: PlannedImport[] = [];
	const failedByOrder: Array<{ index: number; failure: FolderImportFailure }> = [];
	for (const entry of inspected) {
		if (entry.error !== undefined) {
			failedByOrder.push({
				index: entry.index,
				failure: { path: entry.path, message: entry.error }
			});
			continue;
		}
		if (!entry.existingId && added >= maxImportFiles) {
			truncated = true;
			continue;
		}
		if (!entry.existingId) added += 1;
		toProcess.push(entry);
	}

	const importedSlots: Array<FolderImportedFile | undefined> = new Array(toProcess.length);
	const newlyImportedIds: string[] = [];
	const existingSlotByMediaId = new Map<string, { slot: number; index: number; path: string }>();

	await runWithConcurrency(toProcess, FOLDER_IMPORT_CONCURRENCY, async (entry, slot) => {
		try {
			const id =
				entry.existingId ??
				(await importFile(entry.handle, {
					storageMode: 'link',
					projectId,
					sourcePath: entry.path,
					deferProjectAssociation: true
				}));
			if (!entry.existingId) newlyImportedIds.push(id);
			let media = mediaPool.get(id);
			// Media imported another way has no folder path yet; timeline.assemble accepts that path.
			if (media?.storageType === 'handle' && media.sourcePath !== entry.path) {
				media = await updateMedia(id, { sourcePath: entry.path });
				mediaPool.upsert(media, mediaPool.entry(id)?.status ?? 'ready');
			}
			if (entry.existingId && media?.storageType === 'handle') {
				existingSlotByMediaId.set(id, { slot, index: entry.index, path: entry.path });
			}
			const importedEntry: FolderImportedFile = { path: entry.path, media_id: id };
			if (existingSlotByMediaId.has(id)) importedEntry.refreshed = false;
			if (media?.duration) {
				importedEntry.duration_seconds = Math.round(media.duration * 100) / 100;
			}
			importedSlots[slot] = importedEntry;
		} catch (error) {
			failedByOrder.push({
				index: entry.index,
				failure: {
					path: entry.path,
					message: folderErrorMessage(error, m.video_editor_media_import_failed())
				}
			});
		}
	});

	if (existingSlotByMediaId.size > 0) {
		const refreshResult = await refreshChangedMedia({
			mediaIds: [...existingSlotByMediaId.keys()]
		});
		for (const entry of refreshResult.refreshed) {
			const meta = existingSlotByMediaId.get(entry.id);
			if (!meta) continue;
			const updated = mediaPool.get(entry.id);
			const nextEntry: FolderImportedFile = {
				path: meta.path,
				media_id: entry.id,
				refreshed: true,
				clip_ids: entry.clipIds,
				...(entry.shortenedClipIds.length > 0 && {
					shortened_clip_ids: entry.shortenedClipIds
				})
			};
			if (updated?.duration) {
				nextEntry.duration_seconds = Math.round(updated.duration * 100) / 100;
			}
			importedSlots[meta.slot] = nextEntry;
		}
		for (const entry of refreshResult.still_writing) {
			const meta = existingSlotByMediaId.get(entry.id);
			if (!meta) continue;
			importedSlots[meta.slot] = undefined;
			failedByOrder.push({
				index: meta.index,
				failure: { path: meta.path, message: m.video_editor_media_still_writing() }
			});
		}
		for (const entry of refreshResult.failed) {
			const meta = existingSlotByMediaId.get(entry.id);
			if (!meta) continue;
			importedSlots[meta.slot] = undefined;
			failedByOrder.push({
				index: meta.index,
				failure: { path: meta.path, message: entry.message }
			});
		}
	}

	if (newlyImportedIds.length > 0) {
		await associateMediaBatchWithProject(projectId, newlyImportedIds);
	}

	const imported = importedSlots.filter((item): item is FolderImportedFile => item !== undefined);
	failedByOrder.sort((a, b) => a.index - b.index);
	for (const entry of failedByOrder) failed.push(entry.failure);

	const result: FolderImportResult = { imported, failed };
	if (truncated) result.truncated = true;
	return result;
}

/**
 * Cheap name-only scan (no getFile() calls) that finds media files in the connected
 * folder matching unknown timeline.assemble references by relative path or file name.
 */
export async function findFolderMediaMatches(
	references: readonly string[]
): Promise<Map<string, string[]>> {
	const matches = new Map<string, string[]>();
	const root = getWorkspaceRoot();
	if (!root || references.length === 0) return matches;

	const wanted = new Map<string, string[]>();
	for (const ref of references) {
		const key = ref.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '');
		if (!key) continue;
		const existing = wanted.get(key);
		if (existing) existing.push(ref);
		else wanted.set(key, [ref]);
	}
	if (wanted.size === 0) return matches;

	let visitedFiles = 0;
	const addMatch = (ref: string, entryPath: string) => {
		const list = matches.get(ref) ?? [];
		if (list.length < 3 && !list.includes(entryPath)) {
			list.push(entryPath);
			list.sort((a, b) => a.localeCompare(b));
			matches.set(ref, list);
		}
	};

	async function visit(directory: FileSystemDirectoryHandle, prefix: string, depth: number) {
		for await (const entry of directory.values()) {
			if (visitedFiles >= DEFAULT_MAX_FILES) return;
			if (entry.name.startsWith('.')) continue;
			const entryName = entry.name.normalize('NFC');
			const entryPath = prefix ? `${prefix}/${entryName}` : entryName;
			if (isDirectory(entry)) {
				if (prefix === '' && isEditorReservedRoot(entryName)) continue;
				if (isIgnoredScanFolder(entryName)) continue;
				if (depth < DEFAULT_MAX_DEPTH) await visit(entry, entryPath, depth + 1);
			} else if (isFile(entry) && isSupportedMediaFileName(entryName)) {
				visitedFiles += 1;
				for (const ref of wanted.get(entryPath) ?? []) addMatch(ref, entryPath);
				for (const ref of wanted.get(entryName) ?? []) addMatch(ref, entryPath);
			}
		}
	}

	try {
		await visit(root, '', 0);
	} catch {
		return matches;
	}
	return matches;
}
