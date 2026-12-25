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

interface FakeEntry {
	name: string;
	kind: 'file' | 'directory';
}

function makeFakeDir(
	name: string,
	children: Record<string, FakeDir | string>,
	onDirAccess?: (name: string) => void,
	onFileRead?: (name: string) => void
): FileSystemDirectoryHandle {
	const entries = new Map<string, FakeDir | string>(Object.entries(children));
	const dir: FileSystemDirectoryHandle = {
		kind: 'directory',
		name,
		isSameEntry: async (other) => other === dir,
		queryPermission: async () => 'granted',
		requestPermission: async () => 'granted',
		getDirectoryHandle: async (childName: string, opts?: { create?: boolean }) => {
			onDirAccess?.(childName);
			const existing = entries.get(childName);
			if (existing && typeof existing !== 'string') return existing;
			if (opts?.create) {
				const created = makeFakeDir(childName, {}, onDirAccess, onFileRead);
				entries.set(childName, created);
				return created;
			}
			throw new DOMException(`Directory not found: ${childName}`, 'NotFoundError');
		},
		getFileHandle: async (childName: string, opts?: { create?: boolean }) => {
			const existing = entries.get(childName);
			if (typeof existing === 'string') {
				return {
					kind: 'file',
					name: childName,
					getFile: async () => {
						onFileRead?.(childName);
						return new File([existing], childName);
					},
					createWritable: async () => ({
						write: async (data: BlobPart) => {
							entries.set(childName, typeof data === 'string' ? data : String(data));
						},
						close: async () => undefined
					})
				} as unknown as FileSystemFileHandle;
			}
			if (opts?.create) {
				entries.set(childName, '');
				return {
					kind: 'file',
					name: childName,
					getFile: async () => new File([entries.get(childName) as string], childName),
					createWritable: async () => ({
						write: async (data: BlobPart) => {
							entries.set(childName, typeof data === 'string' ? data : String(data));
						},
						close: async () => undefined
					})
				} as unknown as FileSystemFileHandle;
			}
			throw new DOMException(`File not found: ${childName}`, 'NotFoundError');
		},
		removeEntry: async (childName: string) => {
			entries.delete(childName);
		},
		resolve: async () => null,
		values: async function* () {
			for (const [childName, value] of entries) {
				const item: FakeEntry = {
					name: childName,
					kind: typeof value === 'string' ? 'file' : 'directory'
				};
				yield item as unknown as FileSystemHandle;
			}
		}
	} as unknown as FileSystemDirectoryHandle;
	return dir;
}

type FakeDir = FileSystemDirectoryHandle;

afterEach(() => {
	setWorkspaceRoot(null);
	vi.restoreAllMocks();
});

describe('video editor startup I/O', () => {
	it('does not crawl workspace subdirectories during bootstrapWorkspace', async () => {
		const accessedDirs: string[] = [];
		const projectsDir = makeFakeDir('projects', { 'stale.tmp': 'partial' }, (d) =>
			accessedDirs.push(d)
		);
		const mediaDir = makeFakeDir('media', { 'orphan.tmp': 'partial' }, (d) => accessedDirs.push(d));
		const root = makeFakeDir(
			'workspace',
			{
				[README_FILENAME]: '# OpenPost',
				[MARKER_FILENAME]: '{"schemaVersion":"1"}',
				projects: projectsDir,
				media: mediaDir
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
		const projectFolder = makeFakeDir(
			project.id,
			{
				'project.json': JSON.stringify(project),
				'media-links.json': JSON.stringify({ version: '1.0', mediaIds: [] })
			},
			undefined,
			(file) => readFiles.push(file)
		);
		const root = makeFakeDir(
			'workspace',
			{
				projects: makeFakeDir('projects', { [project.id]: projectFolder })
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
		const root = makeFakeDir('workspace', {
			media: makeFakeDir('media', {
				'media-ws-1': makeFakeDir('media-ws-1', {
					'metadata.json': JSON.stringify(mediaMeta)
				})
			})
		});
		setWorkspaceRoot(root);

		// In node/server test environment indexedDB is undefined; if getHandle were called it would throw.
		const loaded = await getMedia('media-ws-1');
		expect(loaded?.id).toBe('media-ws-1');
		expect(loaded?.storageType).toBe('workspace');
		expect(loaded?.fileHandle).toBeUndefined();
	});
});
