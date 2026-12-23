/*
 * Safe file organization inside the folder connected to a device project.
 *
 * Validates every requested move before touching disk, never overwrites or
 * deletes files, uses FileSystemFileHandle.move() where supported with a
 * size-bounded verified stream-copy fallback, and keeps linked project media
 * handles valid across the workspace.
 */
import { get } from 'svelte/store';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { listMediaHandles } from '@openpost/editor-shared/workspace';
import { hasActiveEditorExport } from '#lib/editor-agent/export-jobs.ts';
import { renderQueueStore } from '../export/render-queue-store';
import { getAllMedia, updateMedia } from '../workspace-fs/media';
import {
	childByNfc,
	connectedFolder,
	folderErrorMessage,
	isDirectory,
	isEditorReservedRoot,
	isEditorReservedRootFile,
	isFile,
	isSameHandle
} from './folder-media';
import { mediaTasks } from './media-tasks.svelte';
import { mediaRecovery } from './media-recovery.svelte';
import { refreshMediaObjectUrl } from './media-source';
import { mediaPool } from './pool.svelte';

export const MAX_ORGANIZE_MOVES = 200;

/**
 * Maximum file size copied when FileSystemFileHandle.move() is unavailable or
 * unsupported on the connected mount. Larger files are refused rather than
 * silently copying gigabytes.
 */
export const MAX_FALLBACK_COPY_BYTES = 100 * 1024 * 1024;

// eslint-disable-next-line no-control-regex -- reject control characters in file and folder names
const INVALID_SEGMENT_CHARS = /[<>:"|?*\u0000-\u001F]/;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;
const TRAILING_DOT_OR_SPACE = /[\s.]$/u;

export type FolderOrganizeProblemCode =
	| 'invalid_path'
	| 'path_outside_folder'
	| 'reserved_folder'
	| 'hidden_path'
	| 'extension_changed'
	| 'same_path'
	| 'duplicate_source'
	| 'duplicate_target'
	| 'missing_source'
	| 'not_a_file'
	| 'target_exists'
	| 'used_by_other_projects'
	| 'export_running'
	| 'file_in_use'
	| 'too_large_for_fallback'
	| 'copy_verification_failed'
	| 'link_update_failed'
	| 'move_failed';

export interface FolderMoveInput {
	from: string;
	to: string;
}

export interface FolderOrganizeProblem {
	index: number;
	from: string;
	to: string;
	code: FolderOrganizeProblemCode;
	message: string;
}

export interface FolderMovedEntry {
	from: string;
	to: string;
	method: 'move' | 'copy';
	media_ids?: string[];
}

export interface FolderOrganizeExecutionResult {
	ok: true;
	completed: boolean;
	moved: FolderMovedEntry[];
	failed?: FolderOrganizeProblem;
	remaining: FolderMoveInput[];
	updated_media_ids: string[];
}

export interface FolderOrganizeValidationFailure {
	ok: false;
	problems: FolderOrganizeProblem[];
}

export type FolderOrganizeResult = FolderOrganizeExecutionResult | FolderOrganizeValidationFailure;

export interface OrganizeFolderOptions {
	maxFallbackCopyBytes?: number;
}

type MovableFileHandle = FileSystemFileHandle & {
	move: (parent: FileSystemDirectoryHandle, newName: string) => Promise<void>;
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught failures have no narrower type.
function errorDetail(error: unknown): string {
	const detail = error instanceof Error ? error.message : String(error);
	return error instanceof DOMException && error.name === 'NotAllowedError'
		? folderErrorMessage(error, detail)
		: detail;
}

class MoveExecutionError extends Error {
	constructor(
		public readonly code: FolderOrganizeProblemCode,
		message: string
	) {
		super(message);
		this.name = 'MoveExecutionError';
	}
}

/** A file opened before a move can no longer be read after it, so exports must finish first. */
function exportRunning(): boolean {
	return (
		hasActiveEditorExport() || get(renderQueueStore).jobs.some((job) => job.status === 'rendering')
	);
}

const EXPORT_RUNNING_MESSAGE =
	'an export is reading files; wait for it to finish (export_status), then send the moves again';

function hasNativeMove(handle: FileSystemFileHandle): handle is MovableFileHandle {
	return 'move' in handle && handle.move instanceof Function;
}

function isMoveUnsupportedError(error: unknown): boolean {
	if (error instanceof TypeError) return true;
	return (
		error instanceof DOMException &&
		(error.name === 'NotSupportedError' || error.name === 'InvalidStateError')
	);
}

function fileExtension(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function formatMegabytes(bytes: number): string {
	return (bytes / (1024 * 1024)).toFixed(1);
}

type ParsedMovePath =
	| { ok: true; segments: string[]; endsWithSlash: boolean }
	| { ok: false; code: FolderOrganizeProblemCode; message: string };

function parseMovePath(raw: string, role: 'from' | 'to'): ParsedMovePath {
	const normalized = raw.normalize('NFC');
	if (normalized.trim() === '') {
		return { ok: false, code: 'invalid_path', message: `${role} path is empty` };
	}
	if (
		normalized.startsWith('/') ||
		normalized.startsWith('\\') ||
		WINDOWS_DRIVE_PREFIX.test(normalized)
	) {
		return {
			ok: false,
			code: 'path_outside_folder',
			message: `"${raw}" leaves the connected folder`
		};
	}
	if (role === 'from' && (normalized.endsWith('/') || normalized.endsWith('\\'))) {
		return {
			ok: false,
			code: 'not_a_file',
			message: `"${raw}" names a folder; only files can be moved`
		};
	}

	const endsWithSlash = role === 'to' && normalized.endsWith('/');
	const body = endsWithSlash ? normalized.slice(0, -1) : normalized;
	if (body === '') {
		return {
			ok: false,
			code: 'path_outside_folder',
			message: `"${raw}" leaves the connected folder`
		};
	}
	if (body.endsWith('/') || body.endsWith('\\')) {
		return { ok: false, code: 'invalid_path', message: `"${raw}" contains an empty path segment` };
	}

	const segments = body.split(/[\\/]/);
	for (const segment of segments) {
		if (segment === '') {
			return {
				ok: false,
				code: 'invalid_path',
				message: `"${raw}" contains an empty path segment`
			};
		}
		if (segment === '.' || segment === '..') {
			return {
				ok: false,
				code: 'path_outside_folder',
				message: `"${raw}" leaves the connected folder`
			};
		}
		if (segment.startsWith('.')) {
			return {
				ok: false,
				code: 'hidden_path',
				message: `"${raw}" is a hidden file or folder`
			};
		}
		// A file that already has such a name may still be renamed to one that works everywhere.
		if (
			role === 'to' &&
			(INVALID_SEGMENT_CHARS.test(segment) || TRAILING_DOT_OR_SPACE.test(segment))
		) {
			return {
				ok: false,
				code: 'invalid_path',
				message: `"${raw}" contains an invalid file or folder name`
			};
		}
	}

	if (segments[0] && isEditorReservedRoot(segments[0])) {
		return {
			ok: false,
			code: 'reserved_folder',
			message: `"${raw}" is inside the editor folder "${segments[0]}"`
		};
	}
	if (!endsWithSlash && isEditorReservedRootFile(segments)) {
		return {
			ok: false,
			code: 'reserved_folder',
			message: `"${raw}" is an editor workspace file and cannot be moved`
		};
	}

	return { ok: true, segments, endsWithSlash };
}

async function resolveDirectory(
	root: FileSystemDirectoryHandle,
	segments: readonly string[]
): Promise<{ dir: FileSystemDirectoryHandle | null; blockedByFile?: string }> {
	let current = root;
	for (let i = 0; i < segments.length; i += 1) {
		const part = segments[i]!;
		const next = await childByNfc(current, part);
		if (!next) return { dir: null };
		if (!isDirectory(next)) {
			return { dir: null, blockedByFile: segments.slice(0, i + 1).join('/') };
		}
		current = next;
	}
	return { dir: current };
}

async function ensureDirectory(
	root: FileSystemDirectoryHandle,
	segments: readonly string[]
): Promise<FileSystemDirectoryHandle> {
	let current = root;
	for (const part of segments) {
		const existing = await childByNfc(current, part);
		if (existing) {
			if (!isDirectory(existing)) {
				throw new MoveExecutionError(
					'target_exists',
					`Cannot create folder "${part}" because a file already exists there`
				);
			}
			current = existing;
		} else {
			current = await current.getDirectoryHandle(part, { create: true });
		}
	}
	return current;
}

interface PlannedMove {
	index: number;
	fromPath: string;
	toPath: string;
	fromParent: FileSystemDirectoryHandle;
	fromHandle: FileSystemFileHandle;
	fromName: string;
	toParentSegments: string[];
	toName: string;
	matchedMedia: MediaMetadata[];
}

async function loadWorkspaceHandleMedia(): Promise<MediaMetadata[]> {
	const persisted = await getAllMedia().catch(() => []);
	const byId = new Map<string, MediaMetadata>();
	for (const item of persisted) byId.set(item.id, item);
	for (const item of mediaPool.mediaList) {
		const existing = byId.get(item.id);
		if (!existing) {
			byId.set(item.id, item);
		} else if (!existing.fileHandle && item.fileHandle) {
			byId.set(item.id, { ...existing, fileHandle: item.fileHandle });
		}
	}
	return [...byId.values()];
}

async function inspectTargetCollision(
	directory: FileSystemDirectoryHandle,
	targetName: string,
	sourceHandle: FileSystemFileHandle
): Promise<'none' | 'conflict' | 'same-entry'> {
	const wanted = targetName.normalize('NFC').toLowerCase();
	let sawSameEntry = false;
	for await (const entry of directory.values()) {
		if (entry.name.normalize('NFC').toLowerCase() !== wanted) continue;
		if (isFile(entry) && (await isSameHandle(entry, sourceHandle))) {
			sawSameEntry = true;
			continue;
		}
		return 'conflict';
	}
	return sawSameEntry ? 'same-entry' : 'none';
}

async function streamCopyAndRemove(
	fromParent: FileSystemDirectoryHandle,
	fromHandle: FileSystemFileHandle,
	fromPath: string,
	targetParent: FileSystemDirectoryHandle,
	targetName: string,
	toPath: string,
	maxFallbackCopyBytes: number
): Promise<void> {
	const fromFile = await fromHandle.getFile();
	if (fromFile.size > maxFallbackCopyBytes) {
		throw new MoveExecutionError(
			'too_large_for_fallback',
			`"${fromPath}" is ${formatMegabytes(fromFile.size)} MB, above the ${formatMegabytes(maxFallbackCopyBytes)} MB copy fallback limit while native move() is unavailable`
		);
	}

	const collision = await inspectTargetCollision(targetParent, targetName, fromHandle);
	if (collision === 'same-entry') {
		throw new MoveExecutionError(
			'move_failed',
			`Case-only rename of "${fromPath}" requires browser move() support`
		);
	}
	if (collision === 'conflict') {
		throw new MoveExecutionError(
			'target_exists',
			`"${toPath}" already exists; existing files are never overwritten`
		);
	}

	const targetHandle = await targetParent.getFileHandle(targetName, { create: true });
	if ((await targetHandle.getFile()).size > 0) {
		throw new MoveExecutionError(
			'target_exists',
			`"${toPath}" already exists; existing files are never overwritten`
		);
	}
	try {
		// A failed copy aborts the writer itself; only the file created above is left to remove.
		await fromFile.stream().pipeTo(await targetHandle.createWritable());
	} catch (error) {
		await targetParent.removeEntry(targetName).catch(() => undefined);
		const detail = errorDetail(error);
		throw new MoveExecutionError(
			'move_failed',
			`Failed copying "${fromPath}" to "${toPath}": ${detail}`
		);
	}

	const copiedHandle = await targetParent.getFileHandle(targetName, { create: false });
	const copiedFile = await copiedHandle.getFile();
	if (copiedFile.size !== fromFile.size) {
		await targetParent.removeEntry(targetName).catch(() => undefined);
		throw new MoveExecutionError(
			'copy_verification_failed',
			`Copied size (${copiedFile.size} bytes) did not match "${fromPath}" (${fromFile.size} bytes); original kept`
		);
	}

	const currentFile = await fromHandle.getFile();
	if (currentFile.size !== fromFile.size || currentFile.lastModified !== fromFile.lastModified) {
		await targetParent.removeEntry(targetName).catch(() => undefined);
		throw new MoveExecutionError(
			'move_failed',
			`"${fromPath}" changed while it was copied; original kept`
		);
	}

	try {
		await fromParent.removeEntry(fromHandle.name);
	} catch (error) {
		const detail = errorDetail(error);
		throw new MoveExecutionError(
			'move_failed',
			`Verified copy created at "${toPath}", but could not remove original "${fromPath}": ${detail}`
		);
	}
}

async function executeSingleMove(
	root: FileSystemDirectoryHandle,
	plan: PlannedMove,
	maxFallbackCopyBytes: number
): Promise<{ method: 'move' | 'copy'; nextHandle: FileSystemFileHandle; nextFile: File }> {
	const targetParent = await ensureDirectory(root, plan.toParentSegments);
	const collision = await inspectTargetCollision(targetParent, plan.toName, plan.fromHandle);
	if (collision === 'conflict') {
		throw new MoveExecutionError(
			'target_exists',
			`"${plan.toPath}" already exists; existing files are never overwritten`
		);
	}

	let method: 'move' | 'copy';
	if (hasNativeMove(plan.fromHandle)) {
		try {
			await plan.fromHandle.move(targetParent, plan.toName);
			method = 'move';
		} catch (error) {
			if (!isMoveUnsupportedError(error)) {
				const detail = errorDetail(error);
				throw new MoveExecutionError('move_failed', `Could not move "${plan.fromPath}": ${detail}`);
			}
			await streamCopyAndRemove(
				plan.fromParent,
				plan.fromHandle,
				plan.fromPath,
				targetParent,
				plan.toName,
				plan.toPath,
				maxFallbackCopyBytes
			);
			method = 'copy';
		}
	} else {
		await streamCopyAndRemove(
			plan.fromParent,
			plan.fromHandle,
			plan.fromPath,
			targetParent,
			plan.toName,
			plan.toPath,
			maxFallbackCopyBytes
		);
		method = 'copy';
	}

	const nextHandle = await targetParent.getFileHandle(plan.toName, { create: false });
	const nextFile = await nextHandle.getFile();
	return { method, nextHandle, nextFile };
}

/**
 * Validates and executes a list of file moves/renames inside the connected folder.
 * Returns `{ ok: false, problems }` without touching disk when any move fails validation.
 * Stops at the first runtime error during execution and reports done vs remaining moves.
 */
export async function organizeFolderFiles(
	moves: readonly FolderMoveInput[],
	options: OrganizeFolderOptions = {}
): Promise<FolderOrganizeResult> {
	// move() replaces an existing target, so two tabs must not check and move at the same time.
	return navigator.locks.request('openpost:organize-folder', () => organizeLocked(moves, options));
}

async function organizeLocked(
	moves: readonly FolderMoveInput[],
	options: OrganizeFolderOptions
): Promise<FolderOrganizeResult> {
	const root = connectedFolder();
	const maxFallbackCopyBytes = options.maxFallbackCopyBytes ?? MAX_FALLBACK_COPY_BYTES;

	const problems: FolderOrganizeProblem[] = [];
	const addProblem = (
		index: number,
		move: FolderMoveInput,
		code: FolderOrganizeProblemCode,
		message: string
	) => {
		problems.push({ index, from: move.from, to: move.to, code, message });
	};
	if (exportRunning() && moves[0]) {
		addProblem(0, moves[0], 'export_running', EXPORT_RUNNING_MESSAGE);
		return { ok: false, problems };
	}

	const [workspaceMedia, allMediaHandles] = await Promise.all([
		loadWorkspaceHandleMedia(),
		// Without this list a file another project uses could move unnoticed, so a failure stops here.
		listMediaHandles()
	]);
	const workspaceMediaIds = new Set(workspaceMedia.map((media) => media.id));
	const handleMedia = workspaceMedia.filter((media) => media.storageType === 'handle');
	const externalHandles = allMediaHandles.filter((record) => !workspaceMediaIds.has(record.id));

	interface CandidateMove {
		index: number;
		raw: FolderMoveInput;
		fromSegments: string[];
		toSegments: string[];
		fromPath: string;
		toPath: string;
		toKey: string;
		fromKey: string;
	}

	const candidates: CandidateMove[] = [];
	const seenFromKeys = new Set<string>();
	const seenTargetKeys = new Set<string>();

	for (let index = 0; index < moves.length; index += 1) {
		const raw = moves[index]!;
		const parsedFrom = parseMovePath(raw.from, 'from');
		const parsedTo = parseMovePath(raw.to, 'to');
		if (!parsedFrom.ok) {
			addProblem(index, raw, parsedFrom.code, parsedFrom.message);
		}
		if (!parsedTo.ok) {
			addProblem(index, raw, parsedTo.code, parsedTo.message);
		}
		if (!parsedFrom.ok || !parsedTo.ok) continue;

		const fromName = parsedFrom.segments.at(-1)!;
		const toSegments = parsedTo.endsWithSlash
			? [...parsedTo.segments, fromName]
			: parsedTo.segments;
		const toName = toSegments.at(-1)!;
		const fromPath = parsedFrom.segments.join('/');
		const toPath = toSegments.join('/');

		const fromExt = fileExtension(fromName);
		const toExt = fileExtension(toName);
		if (fromExt !== toExt) {
			addProblem(
				index,
				raw,
				'extension_changed',
				`Cannot change file extension from "${fromExt || '(none)'}" to "${toExt || '(none)'}"`
			);
			continue;
		}
		if (fromPath === toPath) {
			addProblem(index, raw, 'same_path', `"${fromPath}" is already at that path`);
			continue;
		}

		const fromKey = fromPath.toLowerCase();
		const toKey = toPath.toLowerCase();
		let hasBatchConflict = false;
		if (seenFromKeys.has(fromKey)) {
			addProblem(index, raw, 'duplicate_source', `"${fromPath}" appears more than once in moves`);
			hasBatchConflict = true;
		} else {
			seenFromKeys.add(fromKey);
		}
		if (seenTargetKeys.has(toKey)) {
			addProblem(index, raw, 'duplicate_target', `Two moves target "${toPath}"`);
			hasBatchConflict = true;
		} else {
			seenTargetKeys.add(toKey);
		}
		if (hasBatchConflict) continue;

		candidates.push({
			index,
			raw,
			fromSegments: parsedFrom.segments,
			toSegments,
			fromPath,
			toPath,
			toKey,
			fromKey
		});
	}

	const allTargetFileKeys = new Set(candidates.map((candidate) => candidate.toKey));
	const planned: PlannedMove[] = [];

	for (const candidate of candidates) {
		let prefixConflict = false;
		for (let depth = 1; depth < candidate.toSegments.length; depth += 1) {
			const ancestorKey = candidate.toSegments.slice(0, depth).join('/').toLowerCase();
			if (allTargetFileKeys.has(ancestorKey)) {
				addProblem(
					candidate.index,
					candidate.raw,
					'duplicate_target',
					`Target folder "${candidate.toSegments.slice(0, depth).join('/')}" collides with another move's target file`
				);
				prefixConflict = true;
				break;
			}
		}
		if (prefixConflict) continue;

		const fromParentSegments = candidate.fromSegments.slice(0, -1);
		const fromName = candidate.fromSegments.at(-1)!;
		const { dir: fromParent } = await resolveDirectory(root, fromParentSegments);
		const fromEntry = fromParent ? await childByNfc(fromParent, fromName) : null;
		if (!fromParent || !fromEntry) {
			addProblem(
				candidate.index,
				candidate.raw,
				'missing_source',
				`"${candidate.fromPath}" is not in the connected folder`
			);
			continue;
		}
		if (!isFile(fromEntry)) {
			addProblem(
				candidate.index,
				candidate.raw,
				'not_a_file',
				`"${candidate.fromPath}" is a folder; only files can be moved`
			);
			continue;
		}

		const toParentSegments = candidate.toSegments.slice(0, -1);
		const toName = candidate.toSegments.at(-1)!;
		const resolvedTargetParent = await resolveDirectory(root, toParentSegments);
		if (resolvedTargetParent.blockedByFile) {
			addProblem(
				candidate.index,
				candidate.raw,
				'target_exists',
				`Cannot create folder "${resolvedTargetParent.blockedByFile}" because a file already exists there`
			);
			continue;
		}
		if (resolvedTargetParent.dir) {
			const collision = await inspectTargetCollision(resolvedTargetParent.dir, toName, fromEntry);
			if (collision === 'conflict') {
				addProblem(
					candidate.index,
					candidate.raw,
					'target_exists',
					`"${candidate.toPath}" already exists; existing files are never overwritten`
				);
				continue;
			}
			if (collision === 'same-entry' && !hasNativeMove(fromEntry)) {
				addProblem(
					candidate.index,
					candidate.raw,
					'move_failed',
					`Case-only rename of "${candidate.fromPath}" requires browser move() support`
				);
				continue;
			}
		}

		const fromFile = await fromEntry.getFile();
		if (!hasNativeMove(fromEntry) && fromFile.size > maxFallbackCopyBytes) {
			addProblem(
				candidate.index,
				candidate.raw,
				'too_large_for_fallback',
				`"${candidate.fromPath}" is ${formatMegabytes(fromFile.size)} MB, above the ${formatMegabytes(maxFallbackCopyBytes)} MB copy fallback limit while native move() is unavailable`
			);
			continue;
		}

		let usedByExternal = false;
		for (const external of externalHandles) {
			if (await isSameHandle(external.handle, fromEntry)) {
				usedByExternal = true;
				break;
			}
		}
		if (usedByExternal) {
			addProblem(
				candidate.index,
				candidate.raw,
				'used_by_other_projects',
				`"${candidate.fromPath}" is linked by a project outside this folder whose metadata cannot be updated safely`
			);
			continue;
		}

		const matchedMedia: MediaMetadata[] = [];
		for (const media of handleMedia) {
			if (media.fileHandle) {
				if (await isSameHandle(media.fileHandle, fromEntry)) matchedMedia.push(media);
			} else if (
				media.sourcePath &&
				media.sourcePath.normalize('NFC') === candidate.fromPath &&
				(media.sourceFileSize ?? media.fileSize) === fromFile.size
			) {
				matchedMedia.push(media);
			}
		}

		const mediaIds = new Set(matchedMedia.map((media) => media.id));
		if (mediaTasks.list.some((task) => task.mediaId && mediaIds.has(task.mediaId))) {
			addProblem(
				candidate.index,
				candidate.raw,
				'file_in_use',
				`"${candidate.fromPath}" is still being prepared or analysed; try again shortly`
			);
			continue;
		}

		planned.push({
			index: candidate.index,
			fromPath: candidate.fromPath,
			toPath: candidate.toPath,
			fromParent,
			fromHandle: fromEntry,
			fromName: fromEntry.name.normalize('NFC'),
			toParentSegments,
			toName,
			matchedMedia
		});
	}

	if (problems.length > 0) {
		problems.sort((a, b) => a.index - b.index);
		return { ok: false, problems };
	}

	const moved: FolderMovedEntry[] = [];
	const updatedMediaIds = new Set<string>();
	const updatedOpenMediaIds = new Set<string>();

	const refreshRecoveryIfNeeded = async () => {
		if (
			updatedOpenMediaIds.size > 0 &&
			mediaRecovery.sourceIssues.some((issue) => updatedOpenMediaIds.has(issue.mediaId))
		) {
			await mediaRecovery.refresh();
		}
	};

	for (let i = 0; i < planned.length; i += 1) {
		const plan = planned[i]!;
		let movedOnDisk = false;
		try {
			if (exportRunning()) throw new MoveExecutionError('export_running', EXPORT_RUNNING_MESSAGE);
			const { method, nextHandle, nextFile } = await executeSingleMove(
				root,
				plan,
				maxFallbackCopyBytes
			);
			const movedEntry: FolderMovedEntry = { from: plan.fromPath, to: plan.toPath, method };
			moved.push(movedEntry);
			movedOnDisk = true;
			let linkError: unknown;
			for (const media of plan.matchedMedia) {
				const renamedOnDisk = plan.toName !== plan.fromName;
				const nextFileName =
					renamedOnDisk || media.fileName.normalize('NFC') === plan.fromName
						? plan.toName
						: media.fileName;
				const patch: Partial<MediaMetadata> = {
					fileHandle: nextHandle,
					fileName: nextFileName,
					sourcePath: plan.toPath,
					fileLastModified: nextFile.lastModified
				};
				if (media.sourceFileName !== undefined) patch.sourceFileName = nextFileName;
				try {
					const updated = await updateMedia(media.id, patch);
					updatedMediaIds.add(media.id);
					(movedEntry.media_ids ??= []).push(media.id);
					const poolEntry = mediaPool.entry(media.id);
					if (poolEntry) {
						refreshMediaObjectUrl(media.id);
						mediaPool.upsert(updated, poolEntry.status, poolEntry.progress);
						mediaPool.notifyThumbnailsChanged();
						updatedOpenMediaIds.add(media.id);
					}
				} catch (error) {
					// The file already moved: still update the other projects that use it.
					linkError ??= error;
				}
			}
			if (linkError !== undefined) throw linkError;
		} catch (error) {
			await refreshRecoveryIfNeeded();
			const detail = errorDetail(error);
			const code: FolderOrganizeProblemCode = movedOnDisk
				? 'link_update_failed'
				: error instanceof MoveExecutionError
					? error.code
					: 'move_failed';
			const message = movedOnDisk
				? `the file is now at "${plan.toPath}", but a project still looks for it at the old path: ${detail}`
				: detail;
			return {
				ok: true,
				completed: false,
				moved,
				failed: {
					index: plan.index,
					from: plan.fromPath,
					to: plan.toPath,
					code,
					message
				},
				remaining: planned.slice(i + 1).map((rest) => ({
					from: rest.fromPath,
					to: rest.toPath
				})),
				updated_media_ids: [...updatedMediaIds]
			};
		}
	}

	await refreshRecoveryIfNeeded();
	return {
		ok: true,
		completed: true,
		moved,
		remaining: [],
		updated_media_ids: [...updatedMediaIds]
	};
}

export function formatOrganizeProblems(problems: readonly FolderOrganizeProblem[]): string {
	return problems
		.map((problem) => `moves[${problem.index}] (${problem.code}): ${problem.message}`)
		.join('; ');
}
