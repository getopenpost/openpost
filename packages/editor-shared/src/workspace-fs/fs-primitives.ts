/**
 * Filesystem primitives over FileSystemDirectoryHandle.
 *
 * Every higher-level storage module in workspace-fs calls these. They:
 *  - resolve path segments via nested getDirectoryHandle({ create: true })
 *  - read/write JSON and binary blobs
 *  - write JSON atomically (tmp-file + replace) so index.json / project.json
 *    don't tear on crash
 *  - convert NotFoundError to typed null returns
 *  - detect NotAllowedError (permission revoked) and emit a signal so UI
 *    can prompt re-grant
 *
 * Ported from FreeCut (MIT) — fs-primitives.ts
 */

import { createLogger } from './logger';
import { notifyPermissionLost } from './root';
import { acquireKeyLock, withKeyLock } from './with-key-lock';

const logger = createLogger('WorkspaceFS');

/** A file exists but its content is not valid JSON. */
export class WorkspaceFileCorruptError extends Error {
	constructor(
		public readonly path: string,
		cause: unknown
	) {
		super(`Corrupt JSON at ${path}`);
		this.name = 'WorkspaceFileCorruptError';
		this.cause = cause;
	}
}

function isNotFound(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'NotFoundError';
}

function isNotAllowed(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'NotAllowedError';
}

function isNotSupported(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'NotSupportedError';
}

function isInvalidState(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'InvalidStateError';
}

function wrap<T>(operation: string, fn: () => Promise<T>): Promise<T> {
	return fn().catch((error) => {
		if (isNotAllowed(error)) {
			notifyPermissionLost();
		}
		logger.warn(`${operation} failed`, error);
		throw error;
	});
}

/**
 * Walk a path of directory segments, creating each if missing.
 // SAFETY: the stored value satisfies the target type here.
 * Last segment is returned as the directory handle.
 */
async function resolveDir(
	root: FileSystemDirectoryHandle,
	segments: string[],
	create: boolean
): Promise<FileSystemDirectoryHandle> {
	let dir = root;
	for (const segment of segments) {
		dir = await dir.getDirectoryHandle(segment, { create });
	}
	return dir;
}

/**
 * Resolve segments to (parent dir, file name). Segments must have length >= 1.
 */
async function resolveFileParent(
	root: FileSystemDirectoryHandle,
	segments: string[],
	create: boolean
): Promise<{ parent: FileSystemDirectoryHandle; fileName: string }> {
	if (segments.length === 0) {
		throw new Error('fs-primitives: empty path segments');
	}
	const parentSegments = segments.slice(0, -1);
	// SAFETY: length >= 1 checked above, so the last segment exists.
	// SAFETY: the stored value satisfies string here.
	const fileName = segments[segments.length - 1] as string;
	const parent = await resolveDir(root, parentSegments, create);
	return { parent, fileName };
}

/* ────────────────────────────── Read helpers ─────────────────────────── */

// File objects are snapshots. A replace from another tab or an external editor can
// invalidate one between getFile() and consuming its bytes, even with permission.
const MAX_SNAPSHOT_READ_ATTEMPTS = 3;

async function readFileContents<T>(
	root: FileSystemDirectoryHandle,
	segments: string[],
	consume: (file: File) => Promise<T>
): Promise<T | null> {
	for (let attempt = 1; ; attempt++) {
		try {
			const { parent, fileName } = await resolveFileParent(root, segments, false);
			const handle = await parent.getFileHandle(fileName, { create: false });
			return await consume(await handle.getFile());
		} catch (error) {
			if (isNotFound(error)) return null;
			if (
				!(error instanceof DOMException) ||
				error.name !== 'NotReadableError' ||
				attempt >= MAX_SNAPSHOT_READ_ATTEMPTS
			)
				throw error;
		}
	}
}

export async function readJson<T>(
	root: FileSystemDirectoryHandle,
	segments: string[]
): Promise<T | null> {
	return wrap('readJson', () =>
		withKeyLock(writeJsonAtomicLockKey(segments), async () => {
			const text = await readFileContents(root, segments, (file) => file.text());
			if (text === null || text.length === 0) return null;
			try {
				// SAFETY: persisted JSON is decoded at its owning repository boundary.
				return JSON.parse(text) as T;
			} catch (error) {
				throw new WorkspaceFileCorruptError(segments.join('/'), error);
			}
		})
	);
}

export async function readBlob(
	root: FileSystemDirectoryHandle,
	segments: string[]
): Promise<Blob | null> {
	return wrap('readBlob', async () => {
		try {
			const { parent, fileName } = await resolveFileParent(root, segments, false);
			const file = await parent.getFileHandle(fileName, { create: false });
			return await file.getFile();
		} catch (error) {
			if (isNotFound(error)) return null;
			throw error;
		}
	});
}

export async function readArrayBuffer(
	root: FileSystemDirectoryHandle,
	segments: string[]
): Promise<ArrayBuffer | null> {
	return wrap('readArrayBuffer', () =>
		readFileContents(root, segments, (file) => file.arrayBuffer())
	);
}

/* ────────────────────────────── Write helpers ────────────────────────── */

/**
 * Atomic JSON write: writes to `{name}.tmp`, then replaces the target.
 * Protects against torn writes on crash. Uses FileSystemFileHandle.move
 * (Chromium) when available, falls back to write-then-remove-tmp.
 *
 * Serialized per-path by an in-memory lock — two concurrent callers racing
 * on the same path can deadlock each other's move() otherwise.
 */
function writeJsonAtomicLockKey(segments: string[]): string {
	return `writeJsonAtomic:${segments.join('/')}`;
}

type MovableHandle = FileSystemFileHandle & {
	move?: (parent: FileSystemDirectoryHandle, newName: string) => Promise<void>;
};

/**
 // SAFETY: the stored value satisfies the target type here.
 * Workspace roots whose `FileSystemFileHandle.move()` rejected as unsupported
 * or stale (cloud-synced folders, network mounts, some browser handles). The only way to
 * find out is to call it; we remember the answer per root so at most one
 * doomed move() happens per workspace rather than one per write.
 */
const rootsRejectingMove = new WeakSet<FileSystemDirectoryHandle>();

/**
 * Replace `fileName` with the already-written `tmpName` in `parent`.
 * Prefers rename (truly atomic), degrades to copy + delete.
 */
async function commitTmpFile(
	root: FileSystemDirectoryHandle,
	parent: FileSystemDirectoryHandle,
	tmpHandle: FileSystemFileHandle,
	tmpName: string,
	fileName: string,
	payload: string | Uint8Array<ArrayBuffer>
): Promise<void> {
	// SAFETY: move is feature-detected below before any call.
	const movable = tmpHandle as MovableHandle;
	if (!rootsRejectingMove.has(root) && 'move' in movable && movable.move instanceof Function) {
		try {
			await movable.move(parent, fileName);
			return;
		} catch (error) {
			if (!isNotSupported(error) && !isInvalidState(error)) throw error;
			rootsRejectingMove.add(root);
			logger.warn(
				// SAFETY: the stored value satisfies the target type here.
				'writeJsonAtomic: FileSystemFileHandle.move() failed — ' +
					'falling back to a non-atomic copy+delete for this workspace',
				error
			);
		}
	}

	// Fallback: copy tmp -> target, then remove tmp. Not atomic - a crash between
	// the two closes leaves a torn target - but it is the only option available.
	const targetHandle = await parent.getFileHandle(fileName, { create: true });
	const targetWritable = await targetHandle.createWritable();
	await targetWritable.write(payload);
	await targetWritable.close();
	try {
		await parent.removeEntry(tmpName);
	} catch (error) {
		if (!isNotFound(error)) throw error;
	}
}

export async function writeJsonAtomic<Document>(
	root: FileSystemDirectoryHandle,
	segments: string[],
	data: Document
): Promise<number> {
	return wrap('writeJsonAtomic', () =>
		withKeyLock(writeJsonAtomicLockKey(segments), async () => {
			const { parent, fileName } = await resolveFileParent(root, segments, true);
			const tmpName = `${fileName}.tmp`;
			const json = JSON.stringify(data, null, '\t');

			const tmpHandle = await parent.getFileHandle(tmpName, { create: true });
			const writable = await tmpHandle.createWritable();
			await writable.write(json);
			await writable.close();

			await commitTmpFile(root, parent, tmpHandle, tmpName, fileName, json);

			return json.length;
		})
	);
}

/** Atomic write of pre-serialized UTF-8 JSON bytes (e.g. encoded on a background worker). */
export async function writeJsonBytesAtomic(
	root: FileSystemDirectoryHandle,
	segments: string[],
	bytes: Uint8Array<ArrayBuffer>
): Promise<number> {
	return wrap('writeJsonBytesAtomic', () =>
		withKeyLock(writeJsonAtomicLockKey(segments), async () => {
			const { parent, fileName } = await resolveFileParent(root, segments, true);
			const tmpName = `${fileName}.tmp`;

			const tmpHandle = await parent.getFileHandle(tmpName, { create: true });
			const writable = await tmpHandle.createWritable();
			await writable.write(bytes);
			await writable.close();

			await commitTmpFile(root, parent, tmpHandle, tmpName, fileName, bytes);

			return bytes.byteLength;
		})
	);
}

export async function writeBlob(
	root: FileSystemDirectoryHandle,
	segments: string[],
	data: Blob | ArrayBuffer | Uint8Array | string
): Promise<void> {
	// SAFETY: the stored value satisfies the target type here.
	// Serialized per-path for the same reason as writeJsonAtomic: two
	// concurrent writers on the same file race on the writable lock.
	return wrap('writeBlob', () =>
		withKeyLock(`writeBlob:${segments.join('/')}`, async () => {
			const { parent, fileName } = await resolveFileParent(root, segments, true);
			const fh = await parent.getFileHandle(fileName, { create: true });
			const writable = await fh.createWritable();
			try {
				// SAFETY: the union above is a subset of FileSystemWriteChunkType.
				await writable.write(data as FileSystemWriteChunkType);
				await writable.close();
			} catch (error) {
				await writable.abort().catch(() => undefined);
				throw error;
			}
		})
	);
}

export interface WorkspaceBlobWriter {
	write(chunk: Uint8Array): Promise<void>;
	close(): Promise<void>;
	abort(reason?: Error): Promise<void>;
}

/** Open one workspace file for ordered chunked writes without buffering the whole blob. */
export async function openBlobWriter(
	root: FileSystemDirectoryHandle,
	segments: string[]
): Promise<WorkspaceBlobWriter> {
	const release = await acquireKeyLock(`writeBlob:${segments.join('/')}`);
	try {
		return await wrap('openBlobWriter', async () => {
			const { parent, fileName } = await resolveFileParent(root, segments, true);
			const file = await parent.getFileHandle(fileName, { create: true });
			const writable = await file.createWritable();
			return {
				write: (chunk) => {
					// SAFETY: FileSystemWritableFileStream accepts Uint8Array bytes as a write chunk.
					return wrap('openBlobWriter.write', () =>
						writable.write(chunk as Uint8Array<ArrayBuffer>)
					);
				},
				close: () => wrap('openBlobWriter.close', () => writable.close()).finally(release),
				abort: (reason) =>
					wrap('openBlobWriter.abort', () => writable.abort(reason)).finally(release)
			};
		});
	} catch (error) {
		release();
		throw error;
	}
}

/* ────────────────────────────── Delete helpers ───────────────────────── */

/**
 * Remove a file or a whole subtree. No-op when missing.
 */
export async function removeEntry(
	root: FileSystemDirectoryHandle,
	segments: string[],
	options: { recursive?: boolean } = {}
): Promise<void> {
	if (segments.length === 0) {
		throw new Error('fs-primitives: refusing to remove empty path');
	}
	return wrap('removeEntry', async () => {
		try {
			const { parent, fileName } = await resolveFileParent(root, segments, false);
			await parent.removeEntry(fileName, { recursive: options.recursive ?? false });
		} catch (error) {
			if (isNotFound(error)) return;
			throw error;
		}
	});
}

/* ────────────────────────────── Enumeration ──────────────────────────── */

export interface DirectoryEntry {
	name: string;
	kind: 'file' | 'directory';
}

export async function listDirectory(
	root: FileSystemDirectoryHandle,
	segments: string[]
): Promise<DirectoryEntry[]> {
	return wrap('listDirectory', async () => {
		try {
			const dir = await resolveDir(root, segments, false);
			const entries: DirectoryEntry[] = [];
			for await (const entry of dir.values()) {
				entries.push({ name: entry.name, kind: entry.kind });
			}
			return entries;
		} catch (error) {
			if (isNotFound(error)) return [];
			throw error;
		}
	});
}

/**
 * List a directory and read all matching files in a single resolved-dir pass.
 * Avoids re-walking the segment path for every file.
 */
export async function readDirectoryFiles(
	root: FileSystemDirectoryHandle,
	segments: string[],
	filter?: (entry: DirectoryEntry) => boolean
): Promise<Array<{ name: string; blob: Blob }>> {
	return wrap('readDirectoryFiles', async () => {
		try {
			const dir = await resolveDir(root, segments, false);
			const fileHandles: Array<{ name: string; handle: FileSystemFileHandle }> = [];
			for await (const entry of dir.values()) {
				if (entry.kind !== 'file') continue;
				if (filter && !filter({ name: entry.name, kind: entry.kind })) continue;
				// SAFETY: entry.kind === 'file' narrows to FileSystemFileHandle.
				fileHandles.push({ name: entry.name, handle: entry as FileSystemFileHandle });
			}
			const results = await Promise.all(
				fileHandles.map(async ({ name, handle }) => {
					try {
						const file = await handle.getFile();
						// SAFETY: getFile() returns a File, which satisfies Blob.
						return { name, blob: file as Blob };
					} catch (error) {
						// A file can disappear between iterating and getFile().
						if (isNotFound(error)) return null;
						throw error;
					}
				})
			);
			return results.filter((r): r is { name: string; blob: Blob } => r !== null);
		} catch (error) {
			if (isNotFound(error)) return [];
			throw error;
		}
	});
}

export async function exists(
	root: FileSystemDirectoryHandle,
	segments: string[]
): Promise<boolean> {
	try {
		const { parent, fileName } = await resolveFileParent(root, segments, false);
		try {
			await parent.getFileHandle(fileName, { create: false });
			return true;
		} catch (error) {
			if (!isNotFound(error)) throw error;
		}
		try {
			await parent.getDirectoryHandle(fileName, { create: false });
			return true;
		} catch (error) {
			if (!isNotFound(error)) throw error;
		}
		return false;
	} catch (error) {
		if (isNotFound(error)) return false;
		throw error;
	}
}
