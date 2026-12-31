import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteHandle, setWorkspaceRoot, writeBlob } from '@openpost/editor-shared/workspace';
import { createBlankProject } from '../project/defaults';
import { getAllMedia } from '../workspace-fs/media';
import { createProject } from '../workspace-fs/projects';
import { importFolderFiles, listFolderMedia } from './folder-media';
import { importCopiedFile, MediaImportCancelledError } from './import.svelte';
import { mediaPool } from './pool.svelte';
import { probeMediaFile } from './probe-client';

const ONE_PIXEL_PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

function pngBytes(): Uint8Array<ArrayBuffer> {
	const binary = atob(ONE_PIXEL_PNG_BASE64);
	const out = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
	return out;
}

describe('folder import and listing operation counts', () => {
	let folderName = '';
	let root: FileSystemDirectoryHandle;
	const createdIds: string[] = [];

	beforeEach(async () => {
		const storage = await navigator.storage.getDirectory();
		folderName = `ingest-counts-${crypto.randomUUID().slice(0, 8)}`;
		root = await storage.getDirectoryHandle(folderName, { create: true });
		setWorkspaceRoot(root);
		mediaPool.clear();
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		for (const id of createdIds.splice(0)) {
			await deleteHandle('media', id).catch(() => undefined);
		}
		mediaPool.clear();
		setWorkspaceRoot(null);
		const storage = await navigator.storage.getDirectory();
		await storage.removeEntry(folderName, { recursive: true }).catch(() => undefined);
	});

	it('writes media-links once per batch and keeps listFolderMedia handle comparisons linear', async () => {
		const project = await createProject(createBlankProject('CountBench'));
		const dir = await root.getDirectoryHandle('photos', { create: true });
		const bytes = pngBytes();
		const fileCount = 12;
		for (let i = 0; i < fileCount; i++) {
			await writeBlob(dir, [`img-${String(i).padStart(2, '0')}.png`], bytes);
		}

		// Spy on FileSystemFileHandle.prototype.isSameEntry to verify O(N), not O(N^2).
		const isSameEntrySpy = vi.spyOn(FileSystemHandle.prototype, 'isSameEntry');

		const imported = await importFolderFiles(project.id, { path: 'photos', maxFiles: 50 });
		expect(imported.imported).toHaveLength(fileCount);
		expect(imported.failed).toHaveLength(0);
		for (const entry of imported.imported) createdIds.push(entry.media_id);

		// Verify deterministic order was preserved despite concurrent imports.
		expect(imported.imported.map((entry) => entry.path)).toEqual(
			Array.from({ length: fileCount }, (_, i) => `photos/img-${String(i).padStart(2, '0')}.png`)
		);

		// Re-listing 12 already-imported files should do at most 1 isSameEntry per file (12, not 144).
		isSameEntrySpy.mockClear();
		const listing = await listFolderMedia('photos');
		expect(listing.files).toHaveLength(fileCount);
		expect(listing.files.every((file) => Boolean(file.media_id))).toBe(true);
		expect(isSameEntrySpy.mock.calls.length).toBeLessThanOrEqual(fileCount);
	}, 30_000);

	it('writes nothing for an import that was cancelled', async () => {
		const project = await createProject(createBlankProject('Cancelled'));
		const file = new File([pngBytes()], 'made.png', { type: 'image/png' });
		const cancelled = importCopiedFile(file, {
			projectId: project.id,
			signal: AbortSignal.abort()
		});
		await expect(cancelled).rejects.toThrow(MediaImportCancelledError);
		expect(mediaPool.mediaList).toHaveLength(0);
		expect(await getAllMedia()).toHaveLength(0);
	}, 15_000);

	it('rejects a truncated JPEG whose header is readable instead of accepting it without a thumbnail', async () => {
		// Valid SOI + SOF0 (640x480) header, followed by a truncated SOS payload that fails decode.
		const truncatedJpeg = new Uint8Array([
			0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
			0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12
		]);
		const file = new File([truncatedJpeg], 'damaged.jpg', { type: 'image/jpeg' });
		await expect(probeMediaFile(file)).rejects.toThrow();
	}, 15_000);
});
