/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/require-safety-comment-for-type-assertion -- Agent receipts are JSON records; tests inspect the fields the MCP contract returns. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	deleteHandle,
	saveHandle,
	setWorkspaceRoot,
	writeBlob
} from '@openpost/editor-shared/workspace';
import { EditorAgentOperationError } from '#lib/editor-agent/browser-relay.ts';
import { handleVideoAgentRequest } from '#lib/editor-agent/video-executor.svelte.ts';
import { videoAgentRevision } from '#lib/editor-agent/video-revision.svelte.ts';
import { hasActiveEditorExport, startEditorExport } from '#lib/editor-agent/export-jobs.ts';
import { assemblyCommands } from '../commands/assembly-commands';
import { editorCommands } from '../commands/registry';
import { editorSession } from '../editor.svelte';
import { createBlankProject, createDefaultTracks } from '../project/defaults';
import type { Project } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { getMediaForProject } from '../workspace-fs/project-media';
import {
	getSourceTranscript,
	saveSourceTranscript,
	sourceTranscriptMatchesMedia
} from '../workspace-fs/source-transcripts';
import { createProject, updateProject } from '../workspace-fs/projects';
import { findFolderMediaMatches, importFolderFiles, listFolderMedia } from './folder-media';
import { MAX_FALLBACK_COPY_BYTES } from './folder-organize';
import { mediaTaskId, mediaTasks } from './media-tasks.svelte';
import { contentCommands } from '../commands/content-commands';
import { cutCommands } from '../commands/cut-commands';
import { mediaAnalysisCommands } from '../commands/media-analysis-commands';
import { placeTimelineCommand } from '../commands/place-commands';
import { reviewCommands } from '../commands/review-commands';
import { mediaRecovery } from './media-recovery.svelte';
import { watchProjectFiles } from './watch-files.svelte';
import { validateMediaSource } from './media-source-recovery';
import { mediaPool } from './pool.svelte';
import { refreshChangedMedia, refreshChangedMediaOnFocus } from './refresh-changed-media';
import { resolveMediaBlob } from './resolve-media-blob';
import { getMediaObjectUrl } from './media-source';
import { toast } from 'svelte-sonner';

const ONE_PIXEL_PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

function pngBytes(): Uint8Array<ArrayBuffer> {
	const binary = atob(ONE_PIXEL_PNG_BASE64);
	const out = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
	return out;
}

async function renderedPng(
	width: number,
	height: number,
	fill: string
): Promise<Uint8Array<ArrayBuffer>> {
	const canvas = new OffscreenCanvas(width, height);
	const ctx = canvas.getContext('2d')!;
	ctx.fillStyle = fill;
	ctx.fillRect(0, 0, width, height);
	const blob = await canvas.convertToBlob({ type: 'image/png' });
	return new Uint8Array(await blob.arrayBuffer());
}

function wavBytes(durationSeconds = 0.25, sampleRate = 8000): Uint8Array<ArrayBuffer> {
	const samples = Math.floor(durationSeconds * sampleRate);
	const dataSize = samples * 2;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);
	const writeAscii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
	};
	writeAscii(0, 'RIFF');
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, 'WAVE');
	writeAscii(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeAscii(36, 'data');
	view.setUint32(40, dataSize, true);
	for (let i = 0; i < samples; i += 1) {
		view.setInt16(
			44 + i * 2,
			Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000),
			true
		);
	}
	return new Uint8Array(buffer);
}

let folderName = '';
let root: FileSystemDirectoryHandle;
let project: Project;
let unregisterCommands: () => void = () => {};
const createdHandleIds = new Set<string>();

async function writeFile(path: string, data: Uint8Array<ArrayBuffer> | string): Promise<void> {
	await writeBlob(root, path.split('/'), data);
}

async function ensureDir(path: string): Promise<FileSystemDirectoryHandle> {
	let current = root;
	for (const segment of path.split('/').filter(Boolean)) {
		current = await current.getDirectoryHandle(segment, { create: true });
	}
	return current;
}

async function fileExists(path: string): Promise<boolean> {
	const segments = path.split('/');
	let current = root;
	try {
		for (const segment of segments.slice(0, -1)) {
			current = await current.getDirectoryHandle(segment, { create: false });
		}
		await current.getFileHandle(segments.at(-1)!, { create: false });
		return true;
	} catch {
		return false;
	}
}

async function readText(path: string): Promise<string> {
	const segments = path.split('/');
	let current = root;
	for (const segment of segments.slice(0, -1)) {
		current = await current.getDirectoryHandle(segment, { create: false });
	}
	const handle = await current.getFileHandle(segments.at(-1)!, { create: false });
	return (await handle.getFile()).text();
}

async function runVideoEdit(actions: Array<Record<string, unknown>>) {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation: 'video_edit',
		status: 'running',
		arguments: {
			project_id: project.id,
			expected_revision: await videoAgentRevision(),
			actions
		}
	});
}

async function runSingleCommand(
	kind: string,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
	const response = await runVideoEdit([{ kind, args }]);
	const results = response.results as Array<Record<string, unknown>>;
	return results[0]!;
}

async function expectRejected(
	kind: string,
	args: Record<string, unknown>
): Promise<EditorAgentOperationError> {
	try {
		await runVideoEdit([{ kind, args }]);
	} catch (error) {
		expect(error).toBeInstanceOf(EditorAgentOperationError);
		return error as EditorAgentOperationError;
	}
	throw new Error(`Expected ${kind} to fail`);
}

function trackMediaIds(ids: readonly string[]): void {
	for (const id of ids) createdHandleIds.add(id);
}

beforeEach(async () => {
	const storage = await navigator.storage.getDirectory();
	folderName = `folder-agent-${crypto.randomUUID()}`;
	root = await storage.getDirectoryHandle(folderName, { create: true });
	setWorkspaceRoot(root);

	unregisterCommands = editorCommands.register(assemblyCommands);
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	mediaPool.clear();
	mediaRecovery.reset();

	project = await createProject(createBlankProject('Folder Project'));
	editorSession.project = project;
	editorSession.loading = false;
	sequenceStore.load({ tracks: createDefaultTracks(), items: [] }, project.metadata);
});

afterEach(async () => {
	vi.restoreAllMocks();
	unregisterCommands();
	for (const id of createdHandleIds) {
		await deleteHandle('media', id).catch(() => undefined);
	}
	createdHandleIds.clear();
	editorSession.project = null;
	mediaPool.clear();
	mediaRecovery.reset();
	commandHistory.clearHistory();
	setWorkspaceRoot(null);
	const storage = await navigator.storage.getDirectory();
	await storage.removeEntry(folderName, { recursive: true }).catch(() => undefined);
});

describe('agent connected-folder commands via video_edit', () => {
	it('exposes media.listFolder, media.importFolder, and media.organizeFolder as exclusive commands', async () => {
		const response = await handleVideoAgentRequest({
			id: crypto.randomUUID(),
			operation: 'editor_commands',
			status: 'running',
			arguments: { query: 'folder', detail: 'full' }
		});
		const commands = response.commands as Array<{ id: string; exclusive: boolean }>;
		const byId = new Map(commands.map((entry) => [entry.id, entry]));
		expect(byId.get('media.listFolder')?.exclusive).toBe(true);
		expect(byId.get('media.importFolder')?.exclusive).toBe(true);
		expect(byId.get('media.organizeFolder')?.exclusive).toBe(true);
	});

	it('lists subfolders including empty ones, file kinds, modified dates, optional non-media files, and truncation', async () => {
		await writeFile('raw/clip.mp4', new Uint8Array([1, 2, 3, 4]));
		await writeFile('audio/theme.wav', wavBytes());
		await writeFile('thumbs/cover.png', pngBytes());
		await writeFile('notes/script.txt', 'hello world');
		await writeFile('.hidden.mp4', new Uint8Array([9]));
		await ensureDir('empty-dir');
		await ensureDir('raw/empty-nested');
		await ensureDir('content/proxies');
		await writeFile('content/proxies/cache.mp4', new Uint8Array([5]));

		const mediaOnly = await runSingleCommand('media.listFolder', {});
		expect(mediaOnly.truncated).toBe(false);
		expect(mediaOnly.folders).toEqual([
			'audio',
			'empty-dir',
			'notes',
			'raw',
			'raw/empty-nested',
			'thumbs'
		]);
		const mediaFiles = mediaOnly.files as Array<Record<string, unknown>>;
		expect(mediaFiles.map((file) => [file.path, file.kind])).toEqual([
			['audio/theme.wav', 'audio'],
			['raw/clip.mp4', 'video'],
			['thumbs/cover.png', 'image']
		]);
		for (const file of mediaFiles) {
			expect(file.modified_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
			expect(file.size_mb).toEqual(expect.any(Number));
		}

		const withOther = await runSingleCommand('media.listFolder', { include_other_files: true });
		const allFiles = withOther.files as Array<Record<string, unknown>>;
		expect(allFiles.map((file) => [file.path, file.kind])).toEqual([
			['audio/theme.wav', 'audio'],
			['notes/script.txt', 'other'],
			['raw/clip.mp4', 'video'],
			['thumbs/cover.png', 'image']
		]);

		// The first call of an agent already names the files it can use.
		const context = (storage: 'local' | 'cloud') =>
			handleVideoAgentRequest(
				{ id: crypto.randomUUID(), operation: 'editor_context', status: 'running', arguments: {} },
				{ storage }
			);
		expect((await context('local')).folder).toEqual({
			name: folderName,
			files: ['audio/theme.wav', 'raw/clip.mp4', 'thumbs/cover.png']
		});
		expect(await context('cloud')).not.toHaveProperty('folder');

		// Deep nesting past depth 6 triggers truncation through the real video_edit command.
		await writeFile('d1/d2/d3/d4/d5/d6/d7/deep.mp4', new Uint8Array([1]));
		const deepResult = await runSingleCommand('media.listFolder', {});
		expect(deepResult.truncated).toBe(true);
		expect(String(deepResult.truncated_reason)).toContain('depth');

		// File-count limit truncation via helper limit override.
		const bounded = await listFolderMedia('', { includeOtherFiles: true, maxFiles: 2 });
		expect(bounded.files).toHaveLength(2);
		expect(bounded.truncated).toBe(true);
		expect(bounded.truncated_reason).toContain('file limit');
	});

	it('moves into new subfolders (with trailing / keeping name) and renames files', async () => {
		await writeFile('take1.mp4', 'video-bytes-1');
		await writeFile('raw/notes.txt', 'shot-list');
		await writeFile('Treino: pernas?.mp4', 'video-bytes-2');

		const result = await runSingleCommand('media.organizeFolder', {
			moves: [
				{ from: 'take1.mp4', to: '2026/day-1/' },
				{ from: 'raw/notes.txt', to: 'docs/plan.txt' },
				{ from: 'Treino: pernas?.mp4', to: 'treino-pernas.mp4' }
			]
		});

		expect(result.completed).toBe(true);
		expect(result.remaining).toEqual([]);
		expect(result.moved).toEqual([
			{ from: 'take1.mp4', to: '2026/day-1/take1.mp4', method: 'move' },
			{ from: 'raw/notes.txt', to: 'docs/plan.txt', method: 'move' },
			{ from: 'Treino: pernas?.mp4', to: 'treino-pernas.mp4', method: 'move' }
		]);
		expect(await fileExists('take1.mp4')).toBe(false);
		expect(await fileExists('raw/notes.txt')).toBe(false);
		expect(await readText('2026/day-1/take1.mp4')).toBe('video-bytes-1');
		expect(await readText('docs/plan.txt')).toBe('shot-list');
		expect(await readText('treino-pernas.mp4')).toBe('video-bytes-2');
	});

	it('refuses collisions, paths outside the folder, reserved/hidden paths, and extension changes with nothing touched', async () => {
		await writeFile('a.mp4', 'alpha');
		await writeFile('b.mp4', 'beta');
		await writeFile('taken.mp4', 'existing');
		await ensureDir('folder-source');

		const error = await expectRejected('media.organizeFolder', {
			moves: [
				{ from: 'a.mp4', to: 'taken.mp4' },
				{ from: 'b.mp4', to: 'new-dir/same.mp4' },
				{ from: 'missing.mp4', to: 'new-dir/same.mp4' },
				{ from: '../outside.mp4', to: 'safe.mp4' },
				{ from: 'a.mp4', to: 'projects/stolen.mp4' },
				{ from: '.secret.mp4', to: 'visible.mp4' },
				{ from: 'a.mp4', to: 'renamed.mov' },
				{ from: 'folder-source', to: 'moved-folder' }
			]
		});

		expect(error.code).toBe('rejected');
		expect(error.message).toContain('target_exists');
		expect(error.message).toContain('duplicate_target');
		expect(error.message).toContain('path_outside_folder');
		expect(error.message).toContain('reserved_folder');
		expect(error.message).toContain('hidden_path');
		expect(error.message).toContain('extension_changed');
		expect(error.message).toContain('not_a_file');

		// Nothing changed on disk and no new subfolders were created.
		expect(await readText('a.mp4')).toBe('alpha');
		expect(await readText('b.mp4')).toBe('beta');
		expect(await readText('taken.mp4')).toBe('existing');
		const listed = await runSingleCommand('media.listFolder', {});
		expect(listed.folders).toEqual(['folder-source']);
	});

	it('stops on a partial failure and reports moved, failed, and remaining moves', async () => {
		await writeFile('one.mp4', 'first');
		await writeFile('two.mp4', 'second');
		await writeFile('three.mp4', 'third');

		const originalMove = FileSystemFileHandle.prototype.move;
		let callCount = 0;
		const spy = vi.spyOn(FileSystemFileHandle.prototype, 'move').mockImplementation(async function (
			this: FileSystemFileHandle,
			parent: FileSystemDirectoryHandle,
			newName: string
		) {
			callCount += 1;
			if (callCount === 2) {
				throw new DOMException('File is locked by another app', 'NoModificationAllowedError');
			}
			return originalMove!.call(this, parent, newName);
		});

		try {
			const result = await runSingleCommand('media.organizeFolder', {
				moves: [
					{ from: 'one.mp4', to: 'sorted/one.mp4' },
					{ from: 'two.mp4', to: 'sorted/two.mp4' },
					{ from: 'three.mp4', to: 'sorted/three.mp4' }
				]
			});

			expect(result.completed).toBe(false);
			expect(result.moved).toEqual([{ from: 'one.mp4', to: 'sorted/one.mp4', method: 'move' }]);
			expect(result.failed).toMatchObject({
				index: 1,
				from: 'two.mp4',
				to: 'sorted/two.mp4',
				code: 'move_failed'
			});
			expect(result.remaining).toEqual([{ from: 'three.mp4', to: 'sorted/three.mp4' }]);

			expect(await readText('sorted/one.mp4')).toBe('first');
			expect(await readText('two.mp4')).toBe('second');
			expect(await readText('three.mp4')).toBe('third');
			expect(await fileExists('sorted/two.mp4')).toBe(false);
			expect(await fileExists('sorted/three.mp4')).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});

	it('falls back to verified stream copy when move() is unavailable and refuses files over the copy limit', async () => {
		await writeFile('small.png', pngBytes());
		await writeFile('huge.mp4', 'placeholder-for-size-check');

		const descriptor = Object.getOwnPropertyDescriptor(FileSystemFileHandle.prototype, 'move');
		Object.defineProperty(FileSystemFileHandle.prototype, 'move', {
			value: undefined,
			configurable: true,
			writable: true
		});

		try {
			// Small file succeeds via verified stream copy + original removal.
			const copied = await runSingleCommand('media.organizeFolder', {
				moves: [{ from: 'small.png', to: 'archive/cover.png' }]
			});
			expect(copied.completed).toBe(true);
			expect(copied.moved).toEqual([
				{ from: 'small.png', to: 'archive/cover.png', method: 'copy' }
			]);
			expect(await fileExists('small.png')).toBe(false);
			expect(await fileExists('archive/cover.png')).toBe(true);

			// Oversized file is refused cleanly instead of copying gigabytes silently.
			const originalSizeGetter = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')!.get!;
			const sizeSpy = vi.spyOn(Blob.prototype, 'size', 'get').mockImplementation(function (
				this: Blob
			) {
				if (this instanceof File && this.name === 'huge.mp4') return MAX_FALLBACK_COPY_BYTES + 1;
				return originalSizeGetter.call(this);
			});
			try {
				const error = await expectRejected('media.organizeFolder', {
					moves: [{ from: 'huge.mp4', to: 'archive/huge.mp4' }]
				});
				expect(error.message).toContain('too_large_for_fallback');
				expect(await fileExists('huge.mp4')).toBe(true);
				expect(await fileExists('archive/huge.mp4')).toBe(false);
			} finally {
				sizeSpy.mockRestore();
			}
		} finally {
			if (descriptor) Object.defineProperty(FileSystemFileHandle.prototype, 'move', descriptor);
		}
	});

	it('keeps imported clips valid after move/rename and reload, updates other workspace projects, and refuses external handles', async () => {
		const originalAudio = wavBytes(0.5);
		await writeFile('inbox/voice.wav', originalAudio);

		// Import into the open project via video_edit.
		const imported = await runSingleCommand('media.importFolder', {
			paths: ['inbox/voice.wav']
		});
		const importedItems = imported.imported as Array<{ path: string; media_id: string }>;
		expect(importedItems).toHaveLength(1);
		const mediaId = importedItems[0]!.media_id;
		trackMediaIds([mediaId]);

		// Also create a second project in the SAME connected folder importing the same file.
		const secondProject = await createProject(createBlankProject('Second Project'));
		const savedProject = editorSession.project;
		const savedMedia = [...mediaPool.mediaList];
		editorSession.project = secondProject;
		mediaPool.clear();
		const secondImport = await handleVideoAgentRequest({
			id: crypto.randomUUID(),
			operation: 'video_edit',
			status: 'running',
			arguments: {
				project_id: secondProject.id,
				expected_revision: await videoAgentRevision(),
				actions: [{ kind: 'media.importFolder', args: { paths: ['inbox/voice.wav'] } }]
			}
		});
		const secondMediaId = (
			(secondImport.results as Array<Record<string, unknown>>)[0]!.imported as Array<{
				media_id: string;
			}>
		)[0]!.media_id;
		trackMediaIds([secondMediaId]);

		// Switch back to the first open project (so mediaPool only holds mediaId, not secondMediaId).
		editorSession.project = savedProject;
		mediaPool.loadAll(savedMedia);

		// Move and rename the imported file through media.organizeFolder.
		const organized = await runSingleCommand('media.organizeFolder', {
			moves: [{ from: 'inbox/voice.wav', to: 'audio/intro-voice.wav' }]
		});
		expect(organized.completed).toBe(true);
		expect(organized.updated_media_ids).toEqual(expect.arrayContaining([mediaId, secondMediaId]));

		// Immediately in the open project: handle, name, sourcePath, validation, blob read, and assemble-by-name work.
		const liveMedia = mediaPool.get(mediaId)!;
		expect(liveMedia.fileName).toBe('intro-voice.wav');
		expect(liveMedia.sourcePath).toBe('audio/intro-voice.wav');
		expect(await validateMediaSource(liveMedia)).toBeNull();
		const liveBlob = await resolveMediaBlob(liveMedia);
		expect(liveBlob.size).toBe(originalAudio.byteLength);

		// Simulate reloading the pool from disk + IndexedDB handles for BOTH projects.
		mediaPool.clear();
		const reloadedFirst = await getMediaForProject(project.id);
		mediaPool.loadAll(reloadedFirst);
		expect(reloadedFirst).toHaveLength(1);
		expect(reloadedFirst[0]!.fileName).toBe('intro-voice.wav');
		expect(reloadedFirst[0]!.sourcePath).toBe('audio/intro-voice.wav');
		expect(await validateMediaSource(reloadedFirst[0]!)).toBeNull();
		expect((await resolveMediaBlob(reloadedFirst[0]!)).size).toBe(originalAudio.byteLength);

		const reloadedSecond = await getMediaForProject(secondProject.id);
		expect(reloadedSecond).toHaveLength(1);
		expect(reloadedSecond[0]!.id).toBe(secondMediaId);
		expect(reloadedSecond[0]!.fileName).toBe('intro-voice.wav');
		expect(reloadedSecond[0]!.sourcePath).toBe('audio/intro-voice.wav');
		expect(await validateMediaSource(reloadedSecond[0]!)).toBeNull();
		expect((await resolveMediaBlob(reloadedSecond[0]!)).size).toBe(originalAudio.byteLength);

		// media.listFolder recognizes the moved file's media_id at its new path.
		const listed = await runSingleCommand('media.listFolder', { path: 'audio' });
		expect(listed.files).toEqual([
			expect.objectContaining({ path: 'audio/intro-voice.wav', media_id: mediaId, kind: 'audio' })
		]);

		// Now register an external media handle in IndexedDB (not in this folder's media/) pointing to the same file.
		const audioDir = await root.getDirectoryHandle('audio');
		const movedHandle = await audioDir.getFileHandle('intro-voice.wav');
		const externalId = `quick-cut:ext-${crypto.randomUUID()}`;
		createdHandleIds.add(externalId);
		await saveHandle({
			kind: 'media',
			id: externalId,
			handle: movedHandle,
			name: movedHandle.name,
			pickedAt: Date.now()
		});

		const blocked = await expectRejected('media.organizeFolder', {
			moves: [{ from: 'audio/intro-voice.wav', to: 'archive/intro-voice.wav' }]
		});
		expect(blocked.message).toContain('used_by_other_projects');
		expect(await fileExists('audio/intro-voice.wav')).toBe(true);
		expect(await fileExists('archive/intro-voice.wav')).toBe(false);
	});

	it('refuses to move files while an export or a media task reads them, then moves them', async () => {
		await writeFile('inbox/voice.wav', wavBytes(0.5));
		const imported = await runSingleCommand('media.importFolder', { path: 'inbox' });
		const mediaId = (imported.imported as Array<{ media_id: string }>)[0]!.media_id;
		trackMediaIds([mediaId]);
		const moves = [{ from: 'inbox/voice.wav', to: 'audio/' }];
		await vi.waitFor(() => expect(mediaTasks.count).toBe(0));

		let finishExport: () => void = () => {};
		startEditorExport(project.id, 'revision', async () => {
			await new Promise<void>((resolve) => (finishExport = resolve));
			return {};
		});
		expect((await expectRejected('media.organizeFolder', { moves })).message).toContain(
			'export_running'
		);
		finishExport();
		await vi.waitFor(() => expect(hasActiveEditorExport()).toBe(false));

		const taskId = mediaTaskId('transcription', mediaId);
		mediaTasks.start({ id: taskId, kind: 'transcription', mediaId, label: 'voice.wav' });
		expect((await expectRejected('media.organizeFolder', { moves })).message).toContain(
			'file_in_use'
		);
		mediaTasks.finish(taskId);
		expect(await fileExists('inbox/voice.wav')).toBe(true);
		expect(await fileExists('audio/voice.wav')).toBe(false);

		expect((await runSingleCommand('media.organizeFolder', { moves })).completed).toBe(true);
		expect(await fileExists('audio/voice.wav')).toBe(true);
	});

	it('takes a recording, subtitles and a cut list that other programs saved in the folder', async () => {
		const unregister = editorCommands.register([
			...contentCommands,
			...cutCommands,
			...mediaAnalysisCommands
		]);
		try {
			await writeFile('talk.wav', wavBytes(4));
			await writeFile('out/talk-clean.wav', wavBytes(3.99, 16_000));
			await writeFile('out/half.wav', wavBytes(2));
			await writeFile('out/cuts.csv', 'start,end\n0.5,1.5\n2,3.5\n');
			await writeFile('out/talk.vtt', 'WEBVTT\n\n00:00.500 --> 00:01.500\nOlá a todos\n');
			const folder = await importFolderFiles(project.id, {
				paths: ['talk.wav', 'out/talk-clean.wav', 'out/half.wav']
			});
			trackMediaIds(folder.imported.map((entry) => entry.media_id));

			await runSingleCommand('cutList.import', {
				path: 'out/cuts.csv',
				format: 'csv-seconds',
				mediaId: folder.imported.find((entry) => entry.path === 'talk.wav')!.media_id
			});
			const moments = () =>
				timelineStore.items
					.filter((item) => item.type === 'audio')
					.map((item) => [item.label, item.from, item.sourceStart! / item.sourceFps!]);
			expect(moments()).toEqual([
				['talk.wav', 0, 0.5],
				['talk.wav', 30, 2]
			]);

			const refused = await expectRejected('media.useVersion', {
				media: 'talk.wav',
				version: 'out/half.wav'
			});
			expect(refused.message).toContain('2.0 s shorter');
			await runSingleCommand('media.useVersion', {
				media: 'talk.wav',
				version: 'out/talk-clean.wav'
			});
			expect(moments()).toEqual([
				['talk-clean.wav', 0, 0.5],
				['talk-clean.wav', 30, 2]
			]);

			const { itemId } = await runSingleCommand('captions.import_srt', { path: 'out/talk.vtt' });
			const captions = timelineStore.items.find((item) => item.id === itemId)!;
			expect(captions.label).toBe('talk');
			expect(captions.cues!.map((cue) => cue.text)).toEqual(['Olá a todos']);
			for (const kind of ['captions.import_srt', 'cutList.import'])
				expect((await expectRejected(kind, { path: 'out/gone.srt' })).message).toContain(
					'out/gone.srt'
				);
		} finally {
			unregister();
		}
	});

	it('continues a long folder import when the same call is repeated', async () => {
		for (const name of ['a.png', 'b.png', 'c.png']) await writeFile(`day1/${name}`, pngBytes());
		const first = await importFolderFiles(project.id, { path: 'day1', maxFiles: 2 });
		trackMediaIds(first.imported.map((entry) => entry.media_id));
		expect(first.imported.map((entry) => entry.path)).toEqual(['day1/a.png', 'day1/b.png']);
		expect(first.truncated).toBe(true);
		const second = await importFolderFiles(project.id, { path: 'day1', maxFiles: 2 });
		trackMediaIds(second.imported.map((entry) => entry.media_id));
		expect(second.imported).toHaveLength(3);
		expect(second.truncated).toBeUndefined();
	});

	it('imports a whole folder with one broken file, returning good media_ids and per-path failures', async () => {
		await writeFile('day1/good.png', pngBytes());
		await writeFile('day1/sound.wav', wavBytes(0.3));
		await writeFile('day1/broken.mp4', 'not a valid mp4 container');
		await writeFile('day1/readme.txt', 'ignored non-media file');

		const result = await runSingleCommand('media.importFolder', { path: 'day1' });
		const imported = result.imported as Array<{
			path: string;
			media_id: string;
			duration_seconds?: number;
		}>;
		const failed = result.failed as Array<{ path: string; message: string }>;

		trackMediaIds(imported.map((entry) => entry.media_id));
		expect(imported.map((entry) => entry.path)).toEqual(['day1/good.png', 'day1/sound.wav']);
		for (const entry of imported) {
			expect(entry.media_id).toEqual(expect.any(String));
			expect(entry.media_id.length).toBeGreaterThan(0);
		}
		expect(failed).toHaveLength(1);
		expect(failed[0]!.path).toBe('day1/broken.mp4');
		expect(failed[0]!.message.length).toBeGreaterThan(0);

		// Calling again reuses the already-imported good files.
		const secondRun = await runSingleCommand('media.importFolder', {
			paths: ['day1/good.png', 'day1/missing.mp4']
		});
		expect(secondRun.imported).toEqual([
			expect.objectContaining({ path: 'day1/good.png', media_id: imported[0]!.media_id })
		]);
		expect(secondRun.failed).toEqual([expect.objectContaining({ path: 'day1/missing.mp4' })]);
	});

	it('hints to call media.importFolder when timeline.assemble names an unimported file in the connected folder', async () => {
		await writeFile('raw/opening.png', pngBytes());

		const error = await expectRejected('timeline.assemble', {
			segments: [{ name: 'Intro', media: 'opening.png', seconds: 3 }]
		});

		expect(error.message).toContain('raw/opening.png');
		expect(error.message).toContain('media.importFolder');
	});

	it('skips node_modules folders everywhere during folder scans', async () => {
		await writeFile('graphics/card.png', pngBytes());
		await writeFile('graphics/node_modules/pkg/asset.png', pngBytes());
		await writeFile('node_modules/top/ignored.png', pngBytes());

		const listed = await runSingleCommand('media.listFolder', { include_other_files: true });
		expect(listed.folders).toEqual(['graphics']);
		expect((listed.files as Array<{ path: string }>).map((entry) => entry.path)).toEqual([
			'graphics/card.png'
		]);

		const imported = await runSingleCommand('media.importFolder', { path: '' });
		const importedFiles = imported.imported as Array<{ path: string; media_id: string }>;
		trackMediaIds(importedFiles.map((entry) => entry.media_id));
		expect(importedFiles.map((entry) => entry.path)).toEqual(['graphics/card.png']);

		const matches = await findFolderMediaMatches(['asset.png', 'ignored.png', 'card.png']);
		expect(matches.get('asset.png')).toBeUndefined();
		expect(matches.get('ignored.png')).toBeUndefined();
		expect(matches.get('card.png')).toEqual(['graphics/card.png']);
	});

	it('refreshes overwritten files three times end to end while keeping edits and updating clips across sequences', async () => {
		// Graphic image: start at 160x90 (16:9).
		await writeFile('graphics/lower-third.png', await renderedPng(160, 90, '#ff0000'));
		// Audio graphic/cue: start at 1.0 s.
		await writeFile('graphics/cue.wav', wavBytes(1.0));

		const initialImport = await runSingleCommand('media.importFolder', { path: 'graphics' });
		const initialList = initialImport.imported as Array<{ path: string; media_id: string }>;
		const imgId = initialList.find((entry) => entry.path === 'graphics/lower-third.png')!.media_id;
		const wavId = initialList.find((entry) => entry.path === 'graphics/cue.wav')!.media_id;
		trackMediaIds([imgId, wavId]);

		const tracks = createDefaultTracks().map((track) =>
			track.id === 'track-video-main' ? { ...track, locked: true } : track
		);
		sequenceStore.load(
			{
				tracks,
				items: [
					{
						id: 'clip-img',
						type: 'image',
						trackId: 'track-video-main',
						label: 'lower-third.png',
						mediaId: imgId,
						from: 15,
						durationInFrames: 90,
						sourceStart: 0,
						sourceDuration: 90,
						sourceWidth: 160,
						sourceHeight: 90,
						transform: { x: 40, y: 25, width: 320, height: 180, rotation: 7, opacity: 0.85 },
						crop: { top: 10, right: 10, bottom: 10, left: 10 },
						fadeIn: 0.25,
						blendMode: 'screen',
						effects: [
							{ id: 'fx-1', type: 'gpu', effectId: 'blur', enabled: true, params: { amount: 3 } }
						],
						keyframes: {
							opacity: {
								ids: ['k1', 'k2'],
								frames: [0, 30],
								values: [0, 0.85],
								easings: ['linear', 'linear']
							}
						}
					},
					{
						id: 'clip-wav',
						type: 'audio',
						trackId: 'track-audio-main',
						label: 'cue.wav',
						mediaId: wavId,
						from: 0,
						durationInFrames: 30,
						speed: 1,
						sourceStart: 0,
						sourceEnd: 30,
						sourceDuration: 30,
						sourceFps: 30
					},
					{
						id: 'clip-wav-blocker',
						type: 'audio',
						trackId: 'track-audio-main',
						label: 'next.wav',
						mediaId: 'other-audio',
						from: 45,
						durationInFrames: 30,
						sourceStart: 0,
						sourceEnd: 30,
						sourceDuration: 30,
						sourceFps: 30
					}
				],
				compositions: [
					{
						id: 'nested-seq',
						name: 'Overlay Comp',
						fps: 30,
						width: 1920,
						height: 1080,
						durationInFrames: 30,
						tracks: createDefaultTracks(),
						items: [
							{
								id: 'nested-wav',
								type: 'audio',
								trackId: 'track-audio-main',
								label: 'cue.wav',
								mediaId: wavId,
								from: 0,
								durationInFrames: 30,
								speed: 1,
								sourceStart: 0,
								sourceEnd: 30,
								sourceDuration: 30,
								sourceFps: 30
							}
						],
						transitions: []
					}
				]
			},
			project.metadata
		);

		const firstObjectUrl = await getMediaObjectUrl(mediaPool.get(imgId)!);

		// Iteration 1: a larger picture and a longer sound (1 s to 2 s), imported again.
		await writeFile('graphics/lower-third.png', await renderedPng(320, 180, '#00ff00'));
		await writeFile('graphics/cue.wav', wavBytes(2.0));
		const again = { paths: ['graphics/lower-third.png', 'graphics/cue.wav'] };
		const refresh1 = await runSingleCommand('media.importFolder', again);
		expect(refresh1.imported).toEqual([
			expect.objectContaining({ media_id: imgId, refreshed: true, clip_ids: ['clip-img'] }),
			expect.objectContaining({
				media_id: wavId,
				refreshed: true,
				clip_ids: ['clip-wav', 'nested-wav'],
				duration_seconds: 2
			})
		]);

		// Object URL was dropped and regenerated for the new file.
		const secondObjectUrl = await getMediaObjectUrl(mediaPool.get(imgId)!);
		expect(secondObjectUrl).not.toBe(firstObjectUrl);

		// Image edits survived and same-aspect scale kept the exact on-screen box.
		expect(timelineStore.itemById.get('clip-img')).toMatchObject({
			from: 15,
			durationInFrames: 90,
			sourceWidth: 320,
			sourceHeight: 180,
			transform: { x: 40, y: 25, width: 320, height: 180, rotation: 7, opacity: 0.85 },
			crop: { top: 20, right: 20, bottom: 20, left: 20 },
			fadeIn: 0.25,
			blendMode: 'screen'
		});
		expect(timelineStore.itemById.get('clip-img')?.effects).toHaveLength(1);
		expect(timelineStore.itemById.get('clip-img')?.keyframes?.opacity?.values).toEqual([0, 0.85]);
		// The clip played to the end of its file, so it grows until the next clip at frame 45.
		expect(timelineStore.itemById.get('clip-wav')?.durationInFrames).toBe(45);

		// Iteration 2: a square picture. The sound is not imported again and stays as it is.
		await writeFile('graphics/lower-third.png', await renderedPng(200, 200, '#0000ff'));
		await runSingleCommand('media.importFolder', { paths: ['graphics/lower-third.png'] });
		// Square image fitted inside old 320x180 box -> 180x180.
		expect(timelineStore.itemById.get('clip-img')).toMatchObject({
			sourceWidth: 200,
			sourceHeight: 200,
			transform: { x: 40, y: 25, width: 180, height: 180, rotation: 7, opacity: 0.85 },
			fadeIn: 0.25,
			blendMode: 'screen'
		});
		// Nested wav clip had no blocker, so it plays all 2 s.
		expect(sequenceStore.compositionById.get('nested-seq')?.items[0]?.durationInFrames).toBe(60);

		// Iteration 3: overwrite wav to a shorter 0.5s file and import it again.
		await writeFile('graphics/cue.wav', wavBytes(0.5));
		const reimport = await runSingleCommand('media.importFolder', {
			paths: ['graphics/cue.wav']
		});
		expect(reimport.imported).toEqual([
			expect.objectContaining({
				path: 'graphics/cue.wav',
				media_id: wavId,
				refreshed: true,
				shortened_clip_ids: ['clip-wav', 'nested-wav']
			})
		]);
		expect(timelineStore.itemById.get('clip-wav')?.durationInFrames).toBe(15);
		expect(sequenceStore.compositionById.get('nested-seq')?.items[0]?.durationInFrames).toBe(15);
		expect(timelineStore.itemById.get('clip-img')?.fadeIn).toBe(0.25);
		expect(timelineStore.itemById.get('clip-img')?.blendMode).toBe('screen');
	});

	it('reports still_writing when size or mtime changes during settle check and leaves old clips untouched', async () => {
		await writeFile('live/cue.wav', wavBytes(1.0));
		const initial = await runSingleCommand('media.importFolder', { path: 'live' });
		const mediaId = (initial.imported as Array<{ media_id: string }>)[0]!.media_id;
		trackMediaIds([mediaId]);

		const media = mediaPool.get(mediaId)!;
		let statCall = 0;
		const spy = vi.spyOn(media.fileHandle!, 'getFile').mockImplementation(async () => {
			statCall += 1;
			if (statCall === 1) {
				return new File([wavBytes(1.5)], 'cue.wav', { type: 'audio/wav', lastModified: 2000 });
			}
			return new File([wavBytes(2.0)], 'cue.wav', { type: 'audio/wav', lastModified: 2400 });
		});

		try {
			const result = await refreshChangedMedia({ mediaIds: [mediaId], settleDelayMs: 20 });
			expect(result.refreshed).toEqual([]);
			expect(result.failed).toEqual([]);
			expect(result.still_writing).toEqual([{ id: mediaId, path: 'live/cue.wav' }]);
			expect(mediaPool.get(mediaId)?.duration).toBeCloseTo(1.0, 1);
		} finally {
			spy.mockRestore();
		}
	});

	it('auto-refreshes same-kind changed files on project open, keeps recovery dialog for missing and kind-changed files, and handles focus refresh', async () => {
		await writeFile('open/good.png', await renderedPng(80, 45, '#112233'));
		await writeFile('open/wrong-kind.png', await renderedPng(80, 45, '#445566'));
		await writeFile('open/gone.png', await renderedPng(80, 45, '#778899'));

		const imported = await runSingleCommand('media.importFolder', { path: 'open' });
		const entries = imported.imported as Array<{ path: string; media_id: string }>;
		const goodId = entries.find((e) => e.path === 'open/good.png')!.media_id;
		const wrongKindId = entries.find((e) => e.path === 'open/wrong-kind.png')!.media_id;
		const goneId = entries.find((e) => e.path === 'open/gone.png')!.media_id;
		trackMediaIds([goodId, wrongKindId, goneId]);

		// Overwrite good.png with a larger PNG (same kind), wrong-kind.png with WAV bytes (different kind), and remove gone.png.
		await writeFile('open/good.png', await renderedPng(160, 90, '#abcdef'));
		await writeFile('open/wrong-kind.png', wavBytes(0.5));
		const openDir = await root.getDirectoryHandle('open');
		await openDir.removeEntry('gone.png');

		let stopWatching = $effect.root(() => watchProjectFiles(() => project.id));
		await expect.poll(() => mediaRecovery.open).toBe(true);
		stopWatching();
		// good.png refreshed automatically and left sourceIssues; wrong-kind and gone stayed in the recovery dialog.
		expect(mediaPool.get(goodId)?.width).toBe(160);
		expect(mediaPool.get(goodId)?.height).toBe(90);
		expect(mediaRecovery.open).toBe(true);
		expect(mediaRecovery.sourceIssues.map((issue) => [issue.mediaId, issue.kind])).toEqual([
			[goneId, 'missing'],
			[wrongKindId, 'changed']
		]);

		// Focus refresh skips while playing and while an export is running, then updates with one toast when idle.
		await writeFile('open/good.png', await renderedPng(240, 135, '#fedcba'));
		const playSpy = vi.spyOn(editorSession, 'isPlaying', 'get').mockReturnValue(true);
		expect(await refreshChangedMediaOnFocus({ settleDelayMs: 10 })).toBeNull();
		expect(mediaPool.get(goodId)?.width).toBe(160);
		playSpy.mockRestore();

		let finishExport: () => void = () => {};
		startEditorExport(project.id, 'rev', async () => {
			await new Promise<void>((resolve) => (finishExport = resolve));
			return {};
		});
		expect(await refreshChangedMediaOnFocus({ settleDelayMs: 10 })).toBeNull();
		expect(mediaPool.get(goodId)?.width).toBe(160);
		finishExport();
		await vi.waitFor(() => expect(hasActiveEditorExport()).toBe(false));

		// Concurrent focus + visibility triggers coalesce into one run and one toast.
		const toastInfoSpy = vi.spyOn(toast, 'info').mockImplementation(() => '');
		try {
			const [firstRun, secondRun] = await Promise.all([
				refreshChangedMediaOnFocus({ settleDelayMs: 20 }),
				refreshChangedMediaOnFocus({ settleDelayMs: 20 })
			]);
			expect(firstRun).toBe(secondRun);
			expect(firstRun?.refreshed.map((entry) => entry.id)).toEqual([goodId]);
			expect(mediaPool.get(goodId)?.width).toBe(240);
			expect(toastInfoSpy).toHaveBeenCalledTimes(1);
			expect(toastInfoSpy).toHaveBeenCalledWith('Updated 1 file that changed', expect.any(Object));

			// Updating two files reports the plural count in one toast.
			toastInfoSpy.mockClear();
			await writeFile('open/second.png', await renderedPng(64, 64, '#123456'));
			const secondImp = await runSingleCommand('media.importFolder', {
				paths: ['open/second.png']
			});
			const secondId = (secondImp.imported as Array<{ media_id: string }>)[0]!.media_id;
			trackMediaIds([secondId]);
			await writeFile('open/good.png', await renderedPng(320, 180, '#111111'));
			await writeFile('open/second.png', await renderedPng(128, 128, '#222222'));
			editorSession.loading = true;
			stopWatching = $effect.root(() => watchProjectFiles(() => project.id));
			window.dispatchEvent(new Event('focus'));
			expect(mediaRecovery.scanning).toBe(false);
			const scan = vi.spyOn(mediaRecovery, 'scan').mockResolvedValue();
			editorSession.loading = false;
			await expect.poll(() => scan.mock.calls.length).toBe(1);
			window.dispatchEvent(new Event('focus'));
			await expect
				.poll(() => [mediaPool.get(goodId)?.width, mediaPool.get(secondId)?.width])
				.toEqual([320, 128]);
			await expect.poll(() => toastInfoSpy.mock.calls.length).toBe(1);
			expect(toastInfoSpy).toHaveBeenCalledTimes(1);
			expect(toastInfoSpy).toHaveBeenCalledWith('Updated 2 files that changed', expect.any(Object));
		} finally {
			stopWatching();
			toastInfoSpy.mockRestore();
		}
	});

	it('shows a file an agent saved again before anyone looks at it', async () => {
		const unregisterMore = editorCommands.register([placeTimelineCommand, ...reviewCommands]);
		vi.spyOn(toast, 'info').mockImplementation(() => '');
		try {
			await writeFile('graphics/price.png', await renderedPng(80, 45, '#112233'));
			const imported = await runSingleCommand('media.importFolder', { path: 'graphics' });
			const mediaId = (imported.imported as Array<{ media_id: string }>)[0]!.media_id;
			trackMediaIds([mediaId]);
			await runSingleCommand('timeline.place', {
				entries: [{ media: 'graphics/price.png', at: 0, seconds: 2 }]
			});

			// Nothing changed on disk, so importing it again says so.
			const again = await runSingleCommand('media.importFolder', { path: 'graphics' });
			expect(again.imported).toMatchObject([{ media_id: mediaId, refreshed: false }]);

			// The person may be playing the video when the agent asks them to look.
			const playing = vi.spyOn(editorSession, 'isPlaying', 'get').mockReturnValue(true);
			await writeFile('graphics/price.png', await renderedPng(160, 90, '#445566'));
			await runSingleCommand('review.request', { stage: 'storyboard' });
			expect(mediaPool.get(mediaId)?.width).toBe(160);
			playing.mockRestore();

			await writeFile('graphics/price.png', await renderedPng(320, 180, '#778899'));
			await handleVideoAgentRequest({
				id: crypto.randomUUID(),
				operation: 'preview_render',
				status: 'running',
				arguments: { project_id: project.id, frame: 10 }
			});
			expect(mediaPool.get(mediaId)?.width).toBe(320);
		} finally {
			unregisterMore();
		}
	});

	it('keeps corrected words when a recording is only saved again, and drops them when it changes', async () => {
		await writeFile('voice/take.wav', wavBytes(1.0));
		const imported = await runSingleCommand('media.importFolder', { path: 'voice' });
		const mediaId = (imported.imported as Array<{ media_id: string }>)[0]!.media_id;
		trackMediaIds([mediaId]);
		await saveSourceTranscript({
			media: mediaPool.get(mediaId)!,
			selection: { model: 'whisper-tiny', language: 'en', quantization: 'q8' } as never,
			resolvedModel: 'whisper-tiny' as never,
			words: [{ text: 'OpenPost', startSeconds: 0, endSeconds: 0.5 }]
		});
		const usableWords = async () => {
			const transcript = await getSourceTranscript(mediaId);
			return transcript && sourceTranscriptMatchesMedia(transcript, mediaPool.get(mediaId)!)
				? transcript.words.map((word) => word.text)
				: null;
		};

		await new Promise((resolve) => setTimeout(resolve, 15));
		await writeFile('voice/take.wav', wavBytes(1.0));
		expect((await refreshChangedMedia({ settleDelayMs: 10 })).refreshed).toHaveLength(1);
		expect(await usableWords()).toEqual(['OpenPost']);

		// A second take of the same length has the same size, but other words.
		const secondTake = wavBytes(1.0);
		secondTake.fill(0, 8000, 10_000);
		await writeFile('voice/take.wav', secondTake);
		expect((await refreshChangedMedia({ settleDelayMs: 10 })).refreshed).toHaveLength(1);
		expect(await usableWords()).toBeNull();
	});

	it('updates the clips even when playback starts while a changed file is being read', async () => {
		await writeFile('voice/short.wav', wavBytes(2.0));
		const imported = await runSingleCommand('media.importFolder', { path: 'voice' });
		const mediaId = (imported.imported as Array<{ media_id: string }>)[0]!.media_id;
		trackMediaIds([mediaId]);
		const track = createDefaultTracks().find((entry) => entry.kind === 'audio')!;
		timelineStore._setTracks([track]);
		timelineStore._setItems([
			{
				id: 'voice-clip',
				trackId: track.id,
				type: 'audio',
				label: 'Voice',
				mediaId,
				from: 0,
				durationInFrames: 60,
				sourceFps: 30,
				sourceDuration: 60,
				sourceStart: 0,
				sourceEnd: 60
			}
		]);

		await writeFile('voice/short.wav', wavBytes(1.0));
		const swapped = () => mediaPool.get(mediaId)!.duration < 1.5;
		await refreshChangedMedia({ settleDelayMs: 10, shouldAbort: swapped });
		expect(swapped()).toBe(true);
		expect(timelineStore.itemById.get('voice-clip')?.durationInFrames).toBe(30);
	});

	describe('while a changed file is being read', () => {
		/** A 2 s sound on the timeline whose file on disk just became 1 s long. */
		async function changedVoice(): Promise<string> {
			await writeFile('voice/line.wav', wavBytes(2.0));
			const imported = await runSingleCommand('media.importFolder', { path: 'voice' });
			const mediaId = (imported.imported as Array<{ media_id: string }>)[0]!.media_id;
			trackMediaIds([mediaId]);
			const track = createDefaultTracks().find((entry) => entry.kind === 'audio')!;
			timelineStore._setTracks([track]);
			timelineStore._setItems([
				{
					id: 'voice-clip',
					trackId: track.id,
					type: 'audio',
					label: 'Voice',
					mediaId,
					from: 0,
					durationInFrames: 60,
					sourceFps: 30,
					sourceDuration: 60,
					sourceStart: 0,
					sourceEnd: 60
				}
			]);
			await writeFile('voice/line.wav', wavBytes(1.0));
			return mediaId;
		}

		/** Runs `act` between the two looks at the file. */
		function onSecondLook(mediaId: string, act: () => void) {
			const handle = mediaPool.get(mediaId)!.fileHandle!;
			const read = handle.getFile.bind(handle);
			let looks = 0;
			return vi.spyOn(handle, 'getFile').mockImplementation(async () => {
				looks += 1;
				if (looks === 2) act();
				return read();
			});
		}

		const askToLook = async (expected_revision: string) =>
			handleVideoAgentRequest({
				id: crypto.randomUUID(),
				operation: 'video_edit',
				status: 'running',
				arguments: {
					project_id: project.id,
					expected_revision,
					actions: [{ kind: 'review.request', args: { stage: 'cut' } }]
				}
			});

		it('opens a project saved before that with clips that fit the new file', async () => {
			await changedVoice();
			await updateProject(project.id, { timeline: sequenceStore.projectTimeline() });
			await refreshChangedMedia({ settleDelayMs: 10 });

			await editorSession.load(project.id);
			try {
				expect(editorSession.loadError).toBe('');
				expect(timelineStore.itemById.get('voice-clip')).toMatchObject({
					durationInFrames: 30,
					sourceEnd: 30
				});
				expect(editorSession.hasUnsavedWork).toBe(true);
			} finally {
				await editorSession.flushAutosave();
				editorSession.stopAutosaveTimers();
			}
		});

		it('uses the version it checked, not one saved a moment later', async () => {
			const mediaId = await changedVoice();
			const handle = mediaPool.get(mediaId)!.fileHandle!;
			const checked = await handle.getFile();
			const later = new File([wavBytes(3.0)], 'line.wav', { lastModified: 9 });
			let looks = 0;
			vi.spyOn(handle, 'getFile').mockImplementation(async () => {
				looks += 1;
				return looks <= 2 ? checked : later;
			});
			await refreshChangedMedia({ settleDelayMs: 10 });
			expect(mediaPool.get(mediaId)).toMatchObject({
				fileLastModified: checked.lastModified,
				fileSize: checked.size
			});
			expect(mediaPool.get(mediaId)!.duration).toBeCloseTo(1, 1);
		});

		it('leaves another project alone when the person opens it meanwhile', async () => {
			const mediaId = await changedVoice();
			const other = await createProject(createBlankProject('Other'));
			onSecondLook(mediaId, () => {
				editorSession.project = other;
				mediaPool.clear();
				sequenceStore.load({ tracks: createDefaultTracks(), items: [] }, other.metadata);
			});
			const result = await refreshChangedMedia({ settleDelayMs: 10 });
			expect(result).toMatchObject({ refreshed: [], failed: [] });
			expect(mediaPool.mediaList).toEqual([]);
			expect(timelineStore.items).toEqual([]);
		});

		it('tells the agent when the person edited the video meanwhile', async () => {
			const unregister = editorCommands.register(reviewCommands);
			vi.spyOn(toast, 'info').mockImplementation(() => '');
			try {
				const mediaId = await changedVoice();
				const known = await videoAgentRevision();
				onSecondLook(mediaId, () =>
					timelineStore._updateItems([{ id: 'voice-clip', patch: { volume: 0.5 } }])
				);
				await expect(askToLook(known)).rejects.toMatchObject({ code: 'stale_revision' });
				expect(timelineStore.itemById.get('voice-clip')).toMatchObject({
					volume: 0.5,
					durationInFrames: 30
				});

				// Without an edit of theirs the agent's own file does not get in its way.
				vi.restoreAllMocks();
				vi.spyOn(toast, 'info').mockImplementation(() => '');
				await writeFile('voice/line.wav', wavBytes(0.5));
				await askToLook(await videoAgentRevision());
				expect(editorSession.project?.review?.requests).toHaveLength(1);
			} finally {
				unregister();
			}
		});

		it('does not ask the person to look at a file that is still being written', async () => {
			const unregister = editorCommands.register(reviewCommands);
			try {
				const mediaId = await changedVoice();
				const handle = mediaPool.get(mediaId)!.fileHandle!;
				let looks = 0;
				vi.spyOn(handle, 'getFile').mockImplementation(async () => {
					looks += 1;
					return new File([wavBytes(looks)], 'line.wav', { lastModified: looks });
				});
				const revision = await videoAgentRevision();
				await expect(askToLook(revision)).rejects.toMatchObject({
					code: 'file_still_changing',
					message: expect.stringContaining('voice/line.wav')
				});
				expect(editorSession.project?.review).toBeUndefined();

				// A file that arrived broken stops the question too, instead of showing the old one.
				vi.spyOn(handle, 'getFile').mockResolvedValue(
					new File(['half'], 'line.wav', { lastModified: 50 })
				);
				await expect(askToLook(revision)).rejects.toMatchObject({ code: 'file_unreadable' });

				// Nothing uses it any more, so it cannot get in the way.
				timelineStore._setItems([]);
				await expect(askToLook(await videoAgentRevision())).rejects.toThrow(/nothing to review/);
			} finally {
				unregister();
			}
		});
	});
});
