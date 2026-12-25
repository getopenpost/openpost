import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	MARKER_FILENAME,
	README_FILENAME,
	setWorkspaceRoot
} from '@openpost/editor-shared/workspace';
import { bootstrapWorkspace, sweepWorkspaceStrandedTmpFiles } from './bootstrap';
import { getMedia } from './media';
import { getMediaForProject } from './project-media';
import { createBlankProject } from '../project/defaults';

type FakeChild =
	| { kind: 'file'; content: string }
	| { kind: 'directory'; handle: FileSystemDirectoryHandle };

function fileEntry(content: string): FakeChild {
	return { kind: 'file', content };
}

function dirEntry(handle: FileSystemDirectoryHandle): FakeChild {
	return { kind: 'directory', handle };
}

class FakeWritable implements FileSystemWritableFileStream {
	readonly locked = false;
	constructor(private readonly onWrite: (text: string) => void) {}
	async write(data: FileSystemWriteChunkType): Promise<void> {
		if (data instanceof Blob) {
			this.onWrite(await data.text());
			return;
		}
		this.onWrite(String(data));
	}
	async seek(): Promise<void> {}
	async truncate(): Promise<void> {}
	async abort(): Promise<void> {}
	async close(): Promise<void> {}
	getWriter(): WritableStreamDefaultWriter<FileSystemWriteChunkType> {
		throw new Error('Not implemented in FakeWritable');
	}
}

class FakeFileHandle implements FileSystemFileHandle {
	readonly kind = 'file' as const;
	constructor(
		readonly name: string,
		private readonly readContent: () => string,
		private readonly writeContent: (next: string) => void,
		private readonly onRead?: (name: string) => void
	) {}
	async isSameEntry(other: FileSystemHandle): Promise<boolean> {
		return other === this;
	}
	async queryPermission(): Promise<PermissionState> {
		return 'granted';
	}
	async requestPermission(): Promise<PermissionState> {
		return 'granted';
	}
	async getFile(): Promise<File> {
		this.onRead?.(this.name);
		return new File([this.readContent()], this.name);
	}
	async createWritable(): Promise<FileSystemWritableFileStream> {
		return new FakeWritable(this.writeContent);
	}
	async createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle> {
		throw new Error('Not implemented in FakeFileHandle');
	}
}

class FakeDirectoryHandle implements FileSystemDirectoryHandle {
	readonly kind = 'directory' as const;
	private readonly entriesMap: Map<string, FakeChild>;

	constructor(
		readonly name: string,
		children: Record<string, FakeChild>,
		private readonly onDirAccess?: (name: string) => void,
		private readonly onFileRead?: (name: string) => void
	) {
		this.entriesMap = new Map(Object.entries(children));
	}

	async isSameEntry(other: FileSystemHandle): Promise<boolean> {
		return other === this;
	}
	async queryPermission(): Promise<PermissionState> {
		return 'granted';
	}
	async requestPermission(): Promise<PermissionState> {
		return 'granted';
	}
	async getDirectoryHandle(
		childName: string,
		opts?: FileSystemGetDirectoryOptions
	): Promise<FileSystemDirectoryHandle> {
		this.onDirAccess?.(childName);
		const existing = this.entriesMap.get(childName);
		if (existing?.kind === 'directory') return existing.handle;
		if (opts?.create) {
			const created = new FakeDirectoryHandle(childName, {}, this.onDirAccess, this.onFileRead);
			this.entriesMap.set(childName, dirEntry(created));
			return created;
		}
		throw new DOMException(`Directory not found: ${childName}`, 'NotFoundError');
	}
	async getFileHandle(
		childName: string,
		opts?: FileSystemGetFileOptions
	): Promise<FileSystemFileHandle> {
		const existing = this.entriesMap.get(childName);
		if (existing?.kind === 'file') {
			return new FakeFileHandle(
				childName,
				() => {
					const current = this.entriesMap.get(childName);
					return current?.kind === 'file' ? current.content : '';
				},
				(next) => void this.entriesMap.set(childName, fileEntry(next)),
				this.onFileRead
			);
		}
		if (opts?.create) {
			this.entriesMap.set(childName, fileEntry(''));
			return new FakeFileHandle(
				childName,
				() => {
					const current = this.entriesMap.get(childName);
					return current?.kind === 'file' ? current.content : '';
				},
				(next) => void this.entriesMap.set(childName, fileEntry(next)),
				this.onFileRead
			);
		}
		throw new DOMException(`File not found: ${childName}`, 'NotFoundError');
	}
	async removeEntry(childName: string): Promise<void> {
		this.entriesMap.delete(childName);
	}
	async resolve(): Promise<string[] | null> {
		return null;
	}
	async *entries(): FileSystemDirectoryHandleAsyncIterator<
		[string, FileSystemDirectoryHandle | FileSystemFileHandle]
	> {
		for (const [childName, value] of this.entriesMap) {
			yield [childName, this.handleFor(childName, value)];
		}
	}
	async *keys(): FileSystemDirectoryHandleAsyncIterator<string> {
		for (const childName of this.entriesMap.keys()) yield childName;
	}
	async *values(): FileSystemDirectoryHandleAsyncIterator<
		FileSystemDirectoryHandle | FileSystemFileHandle
	> {
		for (const [childName, value] of this.entriesMap) {
			yield this.handleFor(childName, value);
		}
	}
	[Symbol.asyncIterator](): FileSystemDirectoryHandleAsyncIterator<
		[string, FileSystemDirectoryHandle | FileSystemFileHandle]
	> {
		return this.entries();
	}
	private handleFor(
		childName: string,
		value: FakeChild
	): FileSystemFileHandle | FileSystemDirectoryHandle {
		if (value.kind === 'directory') return value.handle;
		return new FakeFileHandle(
			childName,
			() => value.content,
			(next) => void this.entriesMap.set(childName, fileEntry(next)),
			this.onFileRead
		);
	}
}

afterEach(() => {
	setWorkspaceRoot(null);
	vi.restoreAllMocks();
});

describe('video editor startup I/O', () => {
	it('does not crawl workspace subdirectories during bootstrapWorkspace', async () => {
		const accessedDirs: string[] = [];
		const projectsDir = new FakeDirectoryHandle(
			'projects',
			{ 'stale.tmp': fileEntry('partial') },
			(d) => accessedDirs.push(d)
		);
		const mediaDir = new FakeDirectoryHandle('media', { 'orphan.tmp': fileEntry('partial') }, (d) =>
			accessedDirs.push(d)
		);
		const root = new FakeDirectoryHandle(
			'workspace',
			{
				[README_FILENAME]: fileEntry('# OpenPost'),
				[MARKER_FILENAME]: fileEntry('{"schemaVersion":"1"}'),
				projects: dirEntry(projectsDir),
				media: dirEntry(mediaDir)
			},
			(d) => accessedDirs.push(d)
		);
		setWorkspaceRoot(root);

		await bootstrapWorkspace(root);
		expect(accessedDirs).toEqual([]);

		const swept = await sweepWorkspaceStrandedTmpFiles(root);
		expect(swept).toBe(2);
	});

	it('does not re-read project.json when getMediaForProject receives the loaded project', async () => {
		const readFiles: string[] = [];
		const project = createBlankProject('Startup Perf');
		const projectFolder = new FakeDirectoryHandle(
			project.id,
			{
				'project.json': fileEntry(JSON.stringify(project)),
				'media-links.json': fileEntry(JSON.stringify({ version: '1.0', mediaIds: [] }))
			},
			undefined,
			(file) => readFiles.push(file)
		);
		const root = new FakeDirectoryHandle(
			'workspace',
			{
				projects: dirEntry(
					new FakeDirectoryHandle('projects', { [project.id]: dirEntry(projectFolder) })
				)
			},
			undefined,
			(file) => readFiles.push(file)
		);
		setWorkspaceRoot(root);

		const media = await getMediaForProject(project.id, project);
		expect(media).toEqual([]);
		expect(readFiles).toEqual(['media-links.json']);
	});

	it('skips IndexedDB handle lookup when reading workspace-backed media metadata', async () => {
		const mediaMeta = {
			id: 'media-ws-1',
			storageType: 'workspace',
			fileName: 'clip.mp4',
			fileSize: 1024,
			mimeType: 'video/mp4',
			duration: 10,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'avc1',
			bitrate: 1000,
			tags: ['video'],
			createdAt: 1,
			updatedAt: 1
		};
		const root = new FakeDirectoryHandle('workspace', {
			media: dirEntry(
				new FakeDirectoryHandle('media', {
					'media-ws-1': dirEntry(
						new FakeDirectoryHandle('media-ws-1', {
							'metadata.json': fileEntry(JSON.stringify(mediaMeta))
						})
					)
				})
			)
		});
		setWorkspaceRoot(root);

		// In node/server test environment indexedDB is undefined; if getHandle were called it would throw.
		const loaded = await getMedia('media-ws-1');
		expect(loaded?.id).toBe('media-ws-1');
		expect(loaded?.storageType).toBe('workspace');
		expect(loaded?.fileHandle).toBeUndefined();
	});
});
