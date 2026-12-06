import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createBlankProject } from '../project/defaults';
import type { Project } from '../project/types';
import {
	PROJECT_BUNDLE_MANIFEST_PATH,
	type BundleMediaWriter,
	type BundleOutput,
	PROJECT_BUNDLE_SNAPSHOT_PATH,
	PROJECT_BUNDLE_VERSION,
	type ProjectBundleManifest,
	computeBundleManifestChecksum,
	sha256Hex
} from '@openpost/editor-shared/project-bundle';
import { createBundleExportService, type BundleExportRuntime } from './bundle-export';
import { createBundleImportService, type BundleImportRuntime } from './bundle-import';
import { PROJECT_SNAPSHOT_VERSION, type ProjectSnapshot } from './snapshot-types';
import { computeSnapshotChecksum } from './snapshot-utils';

describe('opening a bundle', () => {
	function media(id = 'source-media'): MediaMetadata {
		return {
			id,
			storageType: 'workspace',
			fileName: 'launch.mp4',
			fileSize: 11,
			mimeType: 'video/mp4',
			duration: 1,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'avc1',
			bitrate: 88,
			tags: ['video']
		};
	}

	async function sourceSnapshot(): Promise<ProjectSnapshot> {
		const project = createBlankProject('Launch');
		project.timeline!.items = [
			{
				id: 'clip',
				trackId: 'track-video-main',
				from: 0,
				durationInFrames: 30,
				label: 'launch.mp4',
				type: 'video',
				mediaId: 'source-media'
			}
		];
		const snapshot: ProjectSnapshot = {
			version: PROJECT_SNAPSHOT_VERSION,
			exportedAt: '2026-08-24T00:00:00.000Z',
			editorVersion: 'test',
			project,
			mediaReferences: [
				{
					id: 'source-media',
					fileName: 'launch.mp4',
					fileSize: 11,
					mimeType: 'video/mp4',
					duration: 1,
					width: 1920,
					height: 1080,
					fps: 30
				}
			]
		};
		snapshot.checksum = await computeSnapshotChecksum(snapshot);
		return snapshot;
	}

	async function bundleBytes(): Promise<Uint8Array<ArrayBuffer>> {
		const source = new Blob(['hello video'], { type: 'video/mp4' });
		const metadata = media();
		const runtime: BundleExportRuntime = {
			exportSnapshot: sourceSnapshot,
			getProjectMediaIds: async () => [metadata.id],
			getMedia: async () => metadata,
			resolveMediaBlob: async () => source,
			readProjectThumbnail: async () => null
		};
		const chunks: Uint8Array[] = [];
		const output: BundleOutput = {
			write: async (chunk) => {
				chunks.push(chunk.slice());
			},
			close: async () => undefined,
			abort: async () => undefined
		};
		await createBundleExportService(runtime).exportProjectBundle('project', output);
		const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	}

	function importRuntime(existingMedia: MediaMetadata[] = []) {
		const written = new Map<string, Uint8Array[]>();
		const created: MediaMetadata[] = [];
		const deleted: string[] = [];
		const aborted: string[] = [];
		let receivedMap: ReadonlyMap<string, string> | undefined;
		const openMediaWriter = vi.fn(async (mediaId: string): Promise<BundleMediaWriter> => {
			const chunks: Uint8Array[] = [];
			written.set(mediaId, chunks);
			return {
				write: async (chunk) => {
					chunks.push(chunk.slice());
				},
				close: async () => undefined,
				abort: async () => {
					aborted.push(mediaId);
				}
			};
		});
		const runtime: BundleImportRuntime = {
			getAllMedia: async () => existingMedia,
			resolveMediaBlob: async () => new Blob(['hello video'], { type: 'video/mp4' }),
			openMediaWriter,
			createMedia: async (metadata) => {
				created.push(metadata);
				return metadata;
			},
			deleteMedia: async (mediaId) => {
				deleted.push(mediaId);
			},
			importSnapshot: async (snapshot, options) => {
				receivedMap = options.mediaIdMap;
				const project: Project = {
					...snapshot.project,
					id: 'imported-project',
					name: options.name ?? `${snapshot.project.name} imported`
				};
				return {
					project,
					matchedMedia: options.mediaIdMap?.size ?? 0,
					unmatchedMedia: [],
					warnings: []
				};
			},
			deleteProject: async () => undefined,
			writeProjectThumbnail: async () => undefined
		};
		return {
			aborted,
			created,
			deleted,
			openMediaWriter,
			receivedMap: () => receivedMap,
			runtime,
			written
		};
	}

	function joined(chunks: Uint8Array[]): Uint8Array {
		const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	}

	function ownedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
		const owned = new Uint8Array(bytes.byteLength);
		owned.set(bytes);
		return owned;
	}

	function chunkedFile(bytes: Uint8Array<ArrayBuffer>, name: string, chunkSize: number): File {
		const file = new File([bytes], name, { type: 'application/zip' });
		Object.defineProperty(file, 'stream', {
			value: () =>
				new ReadableStream<Uint8Array>({
					start(controller) {
						for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
							controller.enqueue(bytes.slice(offset, offset + chunkSize));
						}
						controller.close();
					}
				})
		});
		return file;
	}

	describe('project bundle import', () => {
		it('streams verified media into fresh workspace records and links the exact id map', async () => {
			const bytes = await bundleBytes();
			const testRuntime = importRuntime();

			const result = await createBundleImportService(testRuntime.runtime).importProjectBundle(
				chunkedFile(ownedBytes(bytes), 'launch.openpost.zip', 7),
				{ name: 'Imported launch' }
			);

			expect(result).toEqual({
				projectId: 'imported-project',
				projectName: 'Imported launch',
				mediaImported: 1,
				mediaReused: 0
			});
			expect(testRuntime.created).toHaveLength(1);
			const importedMedia = testRuntime.created[0]!;
			expect(importedMedia.contentHash).toMatch(/^[a-f0-9]{64}$/);
			expect(joined(testRuntime.written.get(importedMedia.id)!)).toEqual(
				new TextEncoder().encode('hello video')
			);
			expect(testRuntime.receivedMap()?.get('source-media')).toBe(importedMedia.id);
		});

		it('verifies bundled bytes while reusing existing content by hash', async () => {
			const bytes = await bundleBytes();
			const files = unzipSync(bytes);
			// SAFETY: this manifest came from the typed bundle exporter above.
			const manifest = JSON.parse(
				new TextDecoder().decode(files[PROJECT_BUNDLE_MANIFEST_PATH])
			) as {
				media: Array<{ sha256: string }>;
			};
			const existing = media('existing-media');
			existing.contentHash = manifest.media[0]!.sha256;
			const testRuntime = importRuntime([existing]);

			const result = await createBundleImportService(testRuntime.runtime).importProjectBundle(
				new File([ownedBytes(bytes)], 'launch.openpost.zip')
			);

			expect(result.mediaReused).toBe(1);
			expect(result.mediaImported).toBe(0);
			expect(testRuntime.openMediaWriter).not.toHaveBeenCalled();
			expect(testRuntime.receivedMap()?.get('source-media')).toBe('existing-media');
		});

		it('rejects changed media and removes the allocated workspace folder', async () => {
			const files = unzipSync(await bundleBytes());
			// SAFETY: this manifest came from the typed bundle exporter above.
			const manifest = JSON.parse(
				new TextDecoder().decode(files[PROJECT_BUNDLE_MANIFEST_PATH])
			) as {
				media: Array<{ relativePath: string }>;
			};
			files[manifest.media[0]!.relativePath]![0] ^= 0xff;
			const corrupted = zipSync(files, { level: 0 });
			const testRuntime = importRuntime();

			await expect(
				createBundleImportService(testRuntime.runtime).importProjectBundle(
					new File([ownedBytes(corrupted)], 'corrupt.openpost.zip')
				)
			).rejects.toThrow('checksum does not match');
			expect(testRuntime.deleted).toHaveLength(1);
			expect(testRuntime.aborted).toHaveLength(1);
			expect(testRuntime.created).toEqual([]);
		});

		it('stops queued writes and removes partial media after a workspace write fails', async () => {
			const testRuntime = importRuntime();
			const writes = vi.fn(async () => {
				throw new Error('Workspace storage is full.');
			});
			testRuntime.runtime.openMediaWriter = vi.fn(async (mediaId) => ({
				write: writes,
				close: async () => undefined,
				abort: async () => {
					testRuntime.aborted.push(mediaId);
				}
			}));

			await expect(
				createBundleImportService(testRuntime.runtime).importProjectBundle(
					new File([ownedBytes(await bundleBytes())], 'write-failure.openpost.zip')
				)
			).rejects.toThrow('Workspace storage is full.');
			expect(writes).toHaveBeenCalledOnce();
			expect(testRuntime.aborted).toHaveLength(1);
			expect(testRuntime.created).toEqual([]);
		});

		it('rejects compressed media and bundles that omit declared media', async () => {
			const files = unzipSync(await bundleBytes());
			// SAFETY: this manifest came from the typed bundle exporter above.
			const manifest = JSON.parse(
				new TextDecoder().decode(files[PROJECT_BUNDLE_MANIFEST_PATH])
			) as {
				media: Array<{ relativePath: string }>;
			};
			const compressed = zipSync(files, { level: 9 });
			const compressedRuntime = importRuntime();
			await expect(
				createBundleImportService(compressedRuntime.runtime).importProjectBundle(
					new File([ownedBytes(compressed)], 'compressed.openpost.zip')
				)
			).rejects.toThrow('must be stored without ZIP compression');
			expect(compressedRuntime.created).toEqual([]);

			delete files[manifest.media[0]!.relativePath];
			const missingRuntime = importRuntime();
			await expect(
				createBundleImportService(missingRuntime.runtime).importProjectBundle(
					new File([ownedBytes(zipSync(files, { level: 0 }))], 'missing.openpost.zip')
				)
			).rejects.toThrow('missing media');
			expect(missingRuntime.created).toEqual([]);
		});

		it('cancels extraction and removes every partial media record', async () => {
			const bytes = await bundleBytes();
			const testRuntime = importRuntime();
			const controller = new AbortController();

			await expect(
				createBundleImportService(testRuntime.runtime).importProjectBundle(
					chunkedFile(ownedBytes(bytes), 'launch.openpost.zip', 11),
					{ signal: controller.signal },
					(progress) => {
						if (
							progress.stage === 'extracting' &&
							progress.currentFile === 'launch.mp4' &&
							progress.completedBytes
						) {
							controller.abort();
						}
					}
				)
			).rejects.toMatchObject({ name: 'AbortError' });
			expect(testRuntime.deleted).toHaveLength(1);
			expect(testRuntime.aborted).toHaveLength(1);
			expect(testRuntime.created).toEqual([]);
		});
	});
});

describe('saving a bundle', () => {
	function metadata(id: string, fileName: string): MediaMetadata {
		return {
			id,
			storageType: 'workspace',
			fileName,
			fileSize: 11,
			mimeType: 'video/mp4',
			duration: 1,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'avc1',
			bitrate: 88,
			tags: ['video']
		};
	}

	async function snapshot(): Promise<ProjectSnapshot> {
		const project = createBlankProject('Launch / final');
		const value: ProjectSnapshot = {
			version: PROJECT_SNAPSHOT_VERSION,
			exportedAt: '2026-08-24T00:00:00.000Z',
			editorVersion: 'test',
			project,
			mediaReferences: []
		};
		value.checksum = await computeSnapshotChecksum(value);
		return value;
	}

	function memoryOutput() {
		const chunks: Uint8Array[] = [];
		const abort = vi.fn(async () => undefined);
		const output: BundleOutput = {
			write: async (chunk) => {
				chunks.push(chunk.slice());
			},
			close: async () => undefined,
			abort
		};
		return {
			abort,
			bytes: () => {
				const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
				const bytes = new Uint8Array(size);
				let offset = 0;
				for (const chunk of chunks) {
					bytes.set(chunk, offset);
					offset += chunk.byteLength;
				}
				return bytes;
			},
			output
		};
	}

	describe('project bundle export', () => {
		it('streams a checksummed bundle and stores duplicate source bytes once', async () => {
			const source = new Blob(['hello video'], { type: 'video/mp4' });
			const media = [metadata('media-1', 'launch.mp4'), metadata('media-2', 'copy.mp4')];
			const runtime: BundleExportRuntime = {
				exportSnapshot: async () => snapshot(),
				getProjectMediaIds: async () => media.map((item) => item.id),
				getMedia: async (id) => media.find((item) => item.id === id),
				resolveMediaBlob: async () => source,
				readProjectThumbnail: async () => new Blob(['cover'], { type: 'image/jpeg' })
			};
			const memory = memoryOutput();
			const progress: string[] = [];

			const result = await createBundleExportService(runtime).exportProjectBundle(
				'project-1',
				memory.output,
				(update) => progress.push(update.stage)
			);

			const files = unzipSync(memory.bytes());
			// SAFETY: the export service created this manifest from a typed ProjectBundleManifest.
			const manifest = JSON.parse(
				new TextDecoder().decode(files[PROJECT_BUNDLE_MANIFEST_PATH])
			) as ProjectBundleManifest;
			expect(manifest.version).toBe(PROJECT_BUNDLE_VERSION);
			expect(manifest.checksum).toBe(computeBundleManifestChecksum(manifest));
			expect(manifest.project.sha256).toBe(sha256Hex(files[PROJECT_BUNDLE_SNAPSHOT_PATH]!));
			expect(manifest.media).toHaveLength(2);
			expect(manifest.media[0]?.relativePath).toBe(manifest.media[1]?.relativePath);
			expect(files[manifest.media[0]!.relativePath]).toEqual(
				new Uint8Array(await source.arrayBuffer())
			);
			expect(Object.keys(files).filter((path) => path.startsWith('media/'))).toHaveLength(1);
			expect(result.fileName).toBe('Launch _ final.openpost.zip');
			expect(result.mediaCount).toBe(2);
			expect(progress).toEqual(
				expect.arrayContaining(['collecting', 'hashing', 'packaging', 'complete'])
			);
		});

		it('aborts without producing a bundle when a linked source changed', async () => {
			const changed = metadata('media-1', 'launch.mp4');
			changed.fileSize = 100;
			const runtime: BundleExportRuntime = {
				exportSnapshot: async () => snapshot(),
				getProjectMediaIds: async () => [changed.id],
				getMedia: async () => changed,
				resolveMediaBlob: async () => new Blob(['changed']),
				readProjectThumbnail: async () => null
			};
			const memory = memoryOutput();

			await expect(
				createBundleExportService(runtime).exportProjectBundle('project-1', memory.output)
			).rejects.toThrow('Source changed since import');
			expect(memory.abort).toHaveBeenCalledOnce();
			expect(memory.bytes()).toHaveLength(0);
		});
	});
});
