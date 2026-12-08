import { createLogger } from '@openpost/editor-shared/workspace';
import { localAiRuntimeRegistry } from '../../../local-ai/runtime-registry';
import { importGeneratedVideo, rollbackNewGeneratedMedia } from '../../import.svelte';
import { mediaTasks } from '../../media-tasks.svelte';
import { resolveMediaBlob } from '../../resolve-media-blob';
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import { mediaPool } from '../../pool.svelte';
import { gpuMediaJobScheduler } from '../gpu-media-job-scheduler';
import { GpuWorkerJobRunner, type GpuWorkerJobDependencies } from '../gpu-worker-job-runner';
import type { UpscaleWorkerRequest } from '../workers/upscale-worker';
import {
	UPSCALED_MEDIA_TAG,
	UPSCALE_TMP_DIR,
	upscaledFileName,
	type UpscaleResult,
	type UpscaleStage
} from './constants';
import { canUpscale } from './upscale-size';

async function readTmpFile(jobId: string): Promise<File | null> {
	try {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle(UPSCALE_TMP_DIR, {
			create: true
		});
		return await (await dir.getFileHandle(`${jobId}.mp4`)).getFile();
	} catch {
		return null;
	}
}

async function removeTmpFile(jobId: string): Promise<void> {
	try {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle(UPSCALE_TMP_DIR, {
			create: true
		});
		await dir.removeEntry(`${jobId}.mp4`);
	} catch {
		// The worker may already have removed a partial result.
	}
}

const DEFAULT_DEPENDENCIES: GpuWorkerJobDependencies = {
	createWorker: () =>
		new Worker(new URL('../workers/upscale-worker.ts', import.meta.url), {
			type: 'module'
		}),
	resolveSource: resolveMediaBlob,
	importVideo: importGeneratedVideo,
	rollbackImport: rollbackNewGeneratedMedia,
	readScratch: readTmpFile,
	removeScratch: removeTmpFile
};

export class UpscaleService {
	private readonly runner: GpuWorkerJobRunner<null, UpscaleStage, UpscaleResult>;

	constructor(dependencies: GpuWorkerJobDependencies = DEFAULT_DEPENDENCIES) {
		this.runner = new GpuWorkerJobRunner(
			{
				taskKind: 'upscale',
				logger: createLogger('UpscaleService'),
				messages: {
					cancelled: 'Video upscaling was cancelled.',
					crashed: 'Upscale worker crashed.',
					emptyRender: 'Upscale render produced no file.',
					importCancelled: 'The upscaled video import was cancelled.'
				},
				buildRequest: (job, source): UpscaleWorkerRequest => ({
					type: 'upscale',
					jobId: job.jobId,
					source,
					sourceFps: job.media.fps || 30
				}),
				outputFileName: (job, result) =>
					upscaledFileName(job.media.fileName, result.width, result.height),
				outputTags: () => [UPSCALED_MEDIA_TAG]
			},
			dependencies,
			{
				acquireGpu: (signal) => gpuMediaJobScheduler.acquire(signal),
				tasks: mediaTasks,
				removePooledMedia: (mediaId) => mediaPool.remove(mediaId)
			}
		);
	}

	canUpscaleMedia(media: MediaMetadata): boolean {
		return media.mimeType.startsWith('video/') && canUpscale(media.width, media.height);
	}

	isGenerating(mediaId: string): boolean {
		return this.runner.isGenerating(mediaId);
	}

	generate(
		media: MediaMetadata,
		projectId: string,
		importAsset?: ProjectAssetImporter
	): Promise<MediaMetadata> {
		if (!this.canUpscaleMedia(media)) {
			return Promise.reject(
				new Error('This video is already too large for a safe 2x browser encode.')
			);
		}
		if (this.runner.isGenerating(media.id)) {
			return Promise.reject(new Error('This video already has an upscale job.'));
		}
		return this.runner.enqueue(media, projectId, null, importAsset);
	}

	cancel(mediaId: string): void {
		this.runner.cancel(mediaId);
	}

	cancelAll(): void {
		this.runner.cancelAll();
	}

	isLoaded(): boolean {
		return this.runner.isLoaded();
	}

	/** Cancel active work and release compiled Anime4K sessions held by the worker. */
	unload(): void {
		this.runner.unload();
	}
}

export const upscaleService = new UpscaleService();
localAiRuntimeRegistry.register({
	id: 'anime4k-upscale',
	label: 'Anime4K upscaling',
	isLoaded: () => upscaleService.isLoaded(),
	unload: () => upscaleService.unload()
});
