import { createLogger } from '@openpost/editor-shared/workspace';
import { localAiRuntimeRegistry } from '../../../local-ai/runtime-registry';
import { importGeneratedVideo, rollbackNewGeneratedMedia } from '../../import.svelte';
import { mediaTasks } from '../../media-tasks.svelte';
import { resolveMediaBlob } from '../../resolve-media-blob';
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import { mediaPool } from '../../pool.svelte';
import { gpuMediaJobScheduler } from '../gpu-media-job-scheduler';
import { GpuWorkerJobRunner, type GpuWorkerJobDependencies } from '../gpu-worker-job-runner';
import type { InterpolationWorkerRequest } from '../workers/frame-interpolation-worker';
import {
	INTERPOLATED_MEDIA_TAG,
	INTERPOLATION_TMP_DIR,
	interpolatedFileName,
	type InterpolationResult,
	type InterpolationStage
} from './constants';
import { isSupportedInterpolationFactor, type InterpolationFactor } from './interpolation-factor';

async function readTmpFile(jobId: string): Promise<File | null> {
	try {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle(INTERPOLATION_TMP_DIR, {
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
		const dir = await root.getDirectoryHandle(INTERPOLATION_TMP_DIR, {
			create: true
		});
		await dir.removeEntry(`${jobId}.mp4`);
	} catch {
		// The worker may already have removed a partial result.
	}
}

export type FrameInterpolationServiceDependencies = GpuWorkerJobDependencies;

const DEFAULT_DEPENDENCIES: FrameInterpolationServiceDependencies = {
	createWorker: () =>
		new Worker(new URL('../workers/frame-interpolation-worker.ts', import.meta.url), {
			type: 'module'
		}),
	resolveSource: resolveMediaBlob,
	importVideo: importGeneratedVideo,
	rollbackImport: rollbackNewGeneratedMedia,
	readScratch: readTmpFile,
	removeScratch: removeTmpFile
};

export class FrameInterpolationService {
	private readonly runner: GpuWorkerJobRunner<
		InterpolationFactor,
		InterpolationStage,
		InterpolationResult
	>;

	constructor(dependencies: FrameInterpolationServiceDependencies = DEFAULT_DEPENDENCIES) {
		this.runner = new GpuWorkerJobRunner(
			{
				taskKind: 'frame-interpolation',
				logger: createLogger('FrameInterpolationService'),
				messages: {
					cancelled: 'Frame interpolation was cancelled.',
					crashed: 'Frame interpolation worker crashed.',
					emptyRender: 'Frame interpolation render produced no file.',
					importCancelled: 'The interpolated video import was cancelled.'
				},
				buildRequest: (job, source): InterpolationWorkerRequest => ({
					type: 'interpolate',
					jobId: job.jobId,
					source,
					sourceFps: job.media.fps || 30,
					factor: job.params
				}),
				outputFileName: (job, result) => interpolatedFileName(job.media.fileName, result.outputFps),
				outputTags: (job) => [INTERPOLATED_MEDIA_TAG, `interpolation-${job.params}x`]
			},
			dependencies,
			{
				acquireGpu: (signal) => gpuMediaJobScheduler.acquire(signal),
				tasks: mediaTasks,
				removePooledMedia: (mediaId) => mediaPool.remove(mediaId)
			}
		);
	}

	canInterpolateMedia(media: MediaMetadata): boolean {
		return media.mimeType.startsWith('video/') && media.fps > 0;
	}

	isGenerating(mediaId: string): boolean {
		return this.runner.isGenerating(mediaId);
	}

	generate(
		media: MediaMetadata,
		projectId: string,
		factor: InterpolationFactor,
		importAsset?: ProjectAssetImporter
	): Promise<MediaMetadata> {
		if (!this.canInterpolateMedia(media) || !isSupportedInterpolationFactor(factor)) {
			return Promise.reject(
				new Error('This video needs a known frame rate before it can be interpolated.')
			);
		}
		if (this.runner.isGenerating(media.id)) {
			return Promise.reject(new Error('This video already has a frame interpolation job.'));
		}
		return this.runner.enqueue(media, projectId, factor, importAsset);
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

	/** Release compiled RIFE sessions before its cached model bytes are removed. */
	unload(): void {
		this.runner.unload();
	}
}

export const frameInterpolationService = new FrameInterpolationService();
localAiRuntimeRegistry.register({
	id: 'rife-interpolation',
	label: 'Frame interpolation',
	isLoaded: () => frameInterpolationService.isLoaded(),
	unload: () => frameInterpolationService.unload()
});
