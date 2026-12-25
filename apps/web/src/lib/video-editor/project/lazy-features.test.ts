import { afterEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { createBlankProject } from '../project/defaults';
import { createProjectPosterService } from '../project/project-poster-service';
import { sweepWorkspaceStrandedTmpFiles } from '../workspace-fs/bootstrap';
import { mediaRecovery } from '../media/media-recovery.svelte';
import * as mediaSourceRecovery from '../media/media-source-recovery';
import { createStorageMaintenance } from '../settings/storage-maintenance';
import type { MediaMetadata } from '@openpost/editor-shared/media';

function makeLottieMedia(id: string): MediaMetadata {
	return {
		id,
		storageType: 'workspace',
		fileName: 'anim.lottie',
		fileSize: 512,
		mimeType: 'application/json',
		duration: 3,
		width: 400,
		height: 400,
		fps: 30,
		codec: 'lottie',
		bitrate: 0,
		tags: ['lottie']
	};
}

afterEach(() => {
	setWorkspaceRoot(null);
	mediaRecovery.reset();
	vi.restoreAllMocks();
});

describe('lazy-loaded video editor features: first use and failed download recovery', () => {
	it('project poster service works on first use and recovers cleanly if lazy render module fails', async () => {
		const project = createBlankProject('Poster Test');
		project.timeline = {
			...project.timeline!,
			items: [
				{
					id: 'txt-1',
					type: 'text',
					trackId: project.timeline!.tracks[0]!.id,
					from: 0,
					durationInFrames: 90,
					label: 'Hello',
					text: 'Hello',
					fontSize: 48,
					color: '#ffffff'
				}
			]
		};

		// First-use success path
		const written: Blob[] = [];
		const signatures = new Map<string, string>();
		const pendingTasks: Array<() => void> = [];
		const okService = createProjectPosterService({
			render: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
			mediaReady: () => true,
			readSignature: (k) => signatures.get(k) ?? null,
			writeSignature: (k, s) => void signatures.set(k, s),
			defer: (task) => pendingTasks.push(task)
		});
		okService.request(
			{
				key: 'local:ok',
				read: async () => null,
				write: async (blob) => void written.push(blob)
			},
			project
		);
		expect(pendingTasks).toHaveLength(1);
		pendingTasks.shift()!();
		await vi.waitFor(() => expect(written).toHaveLength(1));

		// Failed module download path: does not throw unhandled rejection or poison state
		let attempts = 0;
		const failTasks: Array<() => void> = [];
		const failService = createProjectPosterService({
			render: async () => {
				attempts += 1;
				if (attempts === 1) throw new TypeError('Failed to fetch dynamically imported module');
				return new Blob(['jpeg'], { type: 'image/jpeg' });
			},
			mediaReady: () => true,
			readSignature: () => null,
			writeSignature: () => undefined,
			defer: (task) => failTasks.push(task)
		});
		const target = {
			key: 'local:fail',
			read: async () => null,
			write: async (blob: Blob) => void written.push(blob)
		};
		failService.request(target, project);
		failTasks.shift()!();
		await vi.waitFor(() => expect(attempts).toBe(1));
		// Subsequent retry after transient download failure succeeds
		failService.request(target, project);
		failTasks.shift()!();
		await vi.waitFor(() => expect(written).toHaveLength(2));
	});

	it('storage maintenance handles first-use Lottie thumbnail and failed module download cleanly', async () => {
		const media = [makeLottieMedia('lot-1')];
		let calls = 0;
		const ok = createStorageMaintenance({
			clearPreviewFrames: () => undefined,
			clearWaveform: async () => undefined,
			clearFilmstrip: async () => undefined,
			clearAnimatedImages: async () => undefined,
			makeThumbnail: async () => {
				calls += 1;
				return new Blob(['thumb'], { type: 'image/webp' });
			},
			writeThumbnail: async () => undefined,
			notifyThumbnailsChanged: () => undefined,
			isProxyCandidate: () => false,
			proxy: () => null,
			generateProxy: async () => new Blob(),
			clearProxy: () => false
		});
		const okRes = await ok.regenerateProjectThumbnails(media);
		expect(okRes).toEqual({ total: 1, succeeded: 1, failedMediaIds: [] });
		expect(calls).toBe(1);

		const failed = createStorageMaintenance({
			clearPreviewFrames: () => undefined,
			clearWaveform: async () => undefined,
			clearFilmstrip: async () => undefined,
			clearAnimatedImages: async () => undefined,
			makeThumbnail: async () => {
				throw new TypeError('Failed to fetch dynamically imported module: dotlottie');
			},
			writeThumbnail: async () => undefined,
			notifyThumbnailsChanged: () => undefined,
			isProxyCandidate: () => false,
			proxy: () => null,
			generateProxy: async () => new Blob(),
			clearProxy: () => false
		});
		const failRes = await failed.regenerateProjectThumbnails(media);
		expect(failRes).toEqual({ total: 1, succeeded: 0, failedMediaIds: ['lot-1'] });
	});

	it('background mediaRecovery.scan works on first use and records errors without sticking busy', async () => {
		const scanSpy = vi.spyOn(mediaSourceRecovery, 'scanMediaSourceIssues');
		scanSpy.mockResolvedValueOnce([{ mediaId: 'm1', fileName: 'clip.mp4', kind: 'missing' }]);
		await mediaRecovery.scan([], []);
		expect(mediaRecovery.scanning).toBe(false);
		expect(mediaRecovery.sourceIssues).toHaveLength(1);
		expect(mediaRecovery.open).toBe(true);

		mediaRecovery.reset();
		scanSpy.mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
		await mediaRecovery.scan([], []);
		expect(mediaRecovery.scanning).toBe(false);
		expect(mediaRecovery.error).toContain('Failed to fetch');
	});

	it('background sweepWorkspaceStrandedTmpFiles catches filesystem errors and respects root changes', async () => {
		class StubDirectoryHandle implements FileSystemDirectoryHandle {
			readonly kind = 'directory' as const;
			constructor(
				readonly name: string,
				private readonly onGetDirectory: (name: string) => Promise<FileSystemDirectoryHandle>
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
			getDirectoryHandle(childName: string): Promise<FileSystemDirectoryHandle> {
				return this.onGetDirectory(childName);
			}
			async getFileHandle(): Promise<FileSystemFileHandle> {
				throw new DOMException('Not found', 'NotFoundError');
			}
			async removeEntry(): Promise<void> {}
			async resolve(): Promise<string[] | null> {
				return null;
			}
			async *entries(): FileSystemDirectoryHandleAsyncIterator<
				[string, FileSystemDirectoryHandle | FileSystemFileHandle]
			> {}
			async *keys(): FileSystemDirectoryHandleAsyncIterator<string> {}
			async *values(): FileSystemDirectoryHandleAsyncIterator<
				FileSystemDirectoryHandle | FileSystemFileHandle
			> {}
			[Symbol.asyncIterator](): FileSystemDirectoryHandleAsyncIterator<
				[string, FileSystemDirectoryHandle | FileSystemFileHandle]
			> {
				return this.entries();
			}
		}

		const throwingRoot = new StubDirectoryHandle('broken', async () => {
			throw new DOMException('Permission denied', 'NotAllowedError');
		});
		setWorkspaceRoot(throwingRoot);
		const removed = await sweepWorkspaceStrandedTmpFiles(throwingRoot);
		expect(removed).toBe(0);

		// Switching workspace root aborts sweep immediately before touching stale handle
		const spy = vi.fn(async () => throwingRoot);
		const staleRoot = new StubDirectoryHandle('stale', spy);
		setWorkspaceRoot(throwingRoot);
		expect(await sweepWorkspaceStrandedTmpFiles(staleRoot)).toBe(0);
		expect(spy).not.toHaveBeenCalled();
	});

	it('dynamic imports for render-export and lottie frame-provider resolve on first use', async () => {
		const renderExport = await import('../media/render-export');
		expect(renderExport.TimelineFrameRenderer).toBeTypeOf('function');
		expect(renderExport.renderTimelineFrame).toBeTypeOf('function');

		const lottieProvider = await import('../lottie/frame-provider');
		expect(lottieProvider.LottieFrameProvider).toBeTypeOf('function');
		expect(lottieProvider.LottieRenderer).toBeTypeOf('function');
		expect(lottieProvider.renderLottieThumbnail).toBeTypeOf('function');
	}, 30_000);
});
