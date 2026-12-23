import { abortError, isAbortError, throwIfAborted } from '#lib/errors.ts';
import { ignoreAsyncCleanupError, ignoreCleanupError } from '#lib/cleanup.ts';
import { isProfilingEnabled, startProfileSpan } from '#lib/performance/profiling.ts';
import type { Project } from '../project/types';
import { exportStorageRoot } from '../workspace-fs/export-storage';
import { mediaPool } from './pool.svelte';
import type {
	AudioExportOptions,
	RenderedExportArtifact,
	RenderExportOptions,
	RenderExportProgress,
	RenderExportResult
} from './render-export';
import { saveRenderedExportArtifact } from './persist-rendered-export';
import { planExport } from '../export/export-plan';
import { pageFontFaces } from '../typography/text-fonts.svelte';
import {
	encodeSegmentsInWorkers,
	segmentWorkerCount,
	type OpenSegmentWorker,
	type VideoSegmentEncoder
} from './render-segments';
import type {
	RenderExportWorkerRequest,
	RenderExportWorkerResponse,
	WorkerImageSequenceExportOptions,
	WorkerRenderStartBase
} from './render-export-worker.types';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ImageSequenceExportOptions, ImageSequenceResult } from './image-sequence-export';

export interface ImageSequenceExecutionJob {
	project: Project;
	options: WorkerImageSequenceExportOptions;
	destination?: 'workspace' | 'zip' | FileSystemDirectoryHandle;
	signal?: AbortSignal;
	onProgress?: (progress: RenderExportProgress) => void;
}

function isDirectoryDestination(
	destination: ImageSequenceExecutionJob['destination']
): destination is FileSystemDirectoryHandle {
	return destination !== undefined && destination !== 'workspace' && destination !== 'zip';
}

export interface RenderWorkerPort extends EventTarget {
	postMessage(message: RenderExportWorkerRequest): void;
	terminate(): void;
}

export interface RenderExecutionDependencies {
	workerAvailable: () => boolean;
	createWorker: () => RenderWorkerPort;
	workspaceRoot: (
		projectId: string
	) => FileSystemDirectoryHandle | null | Promise<FileSystemDirectoryHandle | null>;
	media: () => MediaMetadata[];
	renderImageSequenceMain: (
		project: Project,
		options: ImageSequenceExportOptions
	) => Promise<ImageSequenceResult>;
}

const defaultDependencies: RenderExecutionDependencies = {
	workerAvailable: () => typeof Worker !== 'undefined',
	createWorker: () =>
		new Worker(new URL('./render-export.worker.ts', import.meta.url), { type: 'module' }),
	workspaceRoot: exportStorageRoot,
	media: () => mediaPool.mediaList,
	renderImageSequenceMain: async (project, options) => {
		const { renderImageSequenceToWorkspace } = await import('./image-sequence-export');
		return renderImageSequenceToWorkspace(project, options);
	}
};

function cloneMedia(media: MediaMetadata): MediaMetadata {
	const { fileHandle, ...serializable } = media;
	return {
		// SAFETY: every metadata field except the separately restored file handle is JSON data.
		...(JSON.parse(JSON.stringify(serializable)) as Omit<MediaMetadata, 'fileHandle'>),
		fileHandle
	};
}

function fallbackReason(error: Error | string): string | null {
	const message = error instanceof Error ? error.message : String(error);
	return message.startsWith('WORKER_REQUIRES_MAIN_THREAD:') ||
		message.startsWith('WORKER_UNAVAILABLE:') ||
		message.startsWith('WORKER_RUNTIME_ERROR:') ||
		message.startsWith('WORKER_MESSAGE_ERROR:')
		? message
		: null;
}

function startMessage(
	requestId: string,
	project: Project,
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): WorkerRenderStartBase {
	return {
		type: 'start',
		requestId,
		project,
		media: dependencies.media().map(cloneMedia),
		fonts: pageFontFaces(),
		workspaceRoot,
		profiling: isProfilingEnabled()
	};
}

function createRenderWorker(dependencies: RenderExecutionDependencies): RenderWorkerPort {
	try {
		return dependencies.createWorker();
	} catch (error) {
		throw new Error(`WORKER_UNAVAILABLE:create:${String(error)}`);
	}
}

function segmentWorkerOpener(
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): OpenSegmentWorker {
	return (job, onEvent) => {
		const worker = createRenderWorker(dependencies);
		const requestId = crypto.randomUUID();
		const fail = (error: string): void => onEvent({ type: 'error', error });
		worker.addEventListener('message', (event) => {
			if (!(event instanceof MessageEvent)) return;
			const response: RenderExportWorkerResponse = event.data;
			if (response.requestId !== requestId) return;
			switch (response.type) {
				case 'segment-ready':
				case 'segment-frame':
				case 'segment-encoded':
				case 'error':
					onEvent(response);
			}
		});
		worker.addEventListener('messageerror', () =>
			fail('WORKER_RUNTIME_ERROR:message-deserialization')
		);
		worker.addEventListener('error', (event) =>
			fail(
				`WORKER_RUNTIME_ERROR:${event instanceof ErrorEvent ? event.message : 'unknown worker error'}`
			)
		);
		try {
			worker.postMessage({
				...startMessage(requestId, job.project, workspaceRoot, dependencies),
				mode: 'video-segments',
				settings: job.settings
			});
		} catch (error) {
			worker.terminate();
			throw new Error(`WORKER_MESSAGE_ERROR:${String(error)}`);
		}
		return {
			encode: (segment) => worker.postMessage({ type: 'encode-segment', requestId, segment }),
			terminate: () => worker.terminate()
		};
	};
}

/** Several workers when the computer has the cores for them, so the page itself stays free. */
async function workerSegmentEncoder(
	projectId: string,
	dependencies: RenderExecutionDependencies
): Promise<VideoSegmentEncoder> {
	if (!dependencies.workerAvailable()) throw new Error('WORKER_UNAVAILABLE:worker-api');
	const workspaceRoot = await dependencies.workspaceRoot(projectId);
	if (!workspaceRoot) throw new Error('WORKER_UNAVAILABLE:workspace-root');
	// SAFETY: Chromium reports deviceMemory; elsewhere it is missing and only the cores count.
	const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
	const workers = segmentWorkerCount(navigator.hardwareConcurrency, deviceMemory);
	const openWorker = segmentWorkerOpener(workspaceRoot, dependencies);
	return (job) => encodeSegmentsInWorkers(job, workers, openWorker);
}

/** Render or copy the timeline as the export plan says. Callers without a plan get the preflight's. */
export async function renderVideoExport(
	project: Project,
	options: RenderExportOptions = {}
): Promise<RenderExportResult> {
	const { signal } = options;
	const plan =
		options.plan ??
		(await planExport(
			project,
			{
				format: options.format ?? 'webm',
				codec: options.codec,
				width: options.width,
				height: options.height,
				range: options.range,
				subtitleMode: options.subtitleMode ?? (options.burnSubtitles === false ? 'none' : 'burn')
			},
			mediaPool.mediaList,
			signal
		));
	const finishProfile = startProfileSpan('Export', 'video');
	try {
		const { renderMultiTrackVideoArtifact } = await import('./render-export');
		const render = (encodeSegments?: VideoSegmentEncoder) =>
			renderMultiTrackVideoArtifact(project, { ...options, plan, encodeSegments });
		let artifact: RenderedExportArtifact;
		let threadFallbackReason: string | undefined;
		try {
			// The page mixes the sound and writes the file; workers draw and encode the picture.
			artifact = await render(await workerSegmentEncoder(project.id, defaultDependencies));
		} catch (cause) {
			const error = cause instanceof Error ? cause : String(cause);
			const reason = isAbortError(error) ? null : fallbackReason(error);
			if (!reason) throw cause;
			throwIfAborted(signal, 'Render cancelled');
			threadFallbackReason = reason;
			artifact = await render();
		}
		const saved = await saveRenderedExportArtifact(project.id, artifact);
		return { ...saved, threadFallbackReason };
	} finally {
		finishProfile?.();
	}
}

export async function renderAudioExport(
	project: Project,
	options: AudioExportOptions
): Promise<RenderExportResult> {
	const plan =
		options.plan ??
		(await planExport(
			project,
			{ format: options.format, range: options.range },
			mediaPool.mediaList,
			options.signal
		));
	const finishProfile = startProfileSpan('Export', 'audio');
	try {
		// Mixing needs OfflineAudioContext, which workers lack.
		const { renderTimelineAudioArtifact } = await import('./render-export');
		const artifact = await renderTimelineAudioArtifact(project, { ...options, plan });
		return await saveRenderedExportArtifact(project.id, artifact);
	} finally {
		finishProfile?.();
	}
}

export interface ImageSequenceExecutionOutcome {
	result: ImageSequenceResult;
	renderPath: 'worker' | 'main-thread';
	fallbackReason?: string;
}

async function renderImageSequenceInWorker(
	job: ImageSequenceExecutionJob,
	dependencies: RenderExecutionDependencies
): Promise<ImageSequenceResult> {
	if (!dependencies.workerAvailable()) {
		throw new Error('WORKER_UNAVAILABLE:worker-api');
	}
	const workspaceRoot = await dependencies.workspaceRoot(job.project.id);
	if (!workspaceRoot) {
		throw new Error('WORKER_UNAVAILABLE:workspace-root');
	}
	if (job.signal?.aborted) throw abortError('Render cancelled');
	const directoryDestination = isDirectoryDestination(job.destination) ? job.destination : null;
	const isDirectoryHandle = directoryDestination !== null;
	const useWorkspace = !isDirectoryHandle && job.destination !== 'zip';
	const worker = createRenderWorker(dependencies);
	const imageSequence = await import('./image-sequence-export');
	let workspaceAllocation: { dirName: string; dirSegments: string[] } | null = null;
	let externalAllocation: {
		directoryName: string;
		directoryHandle: FileSystemDirectoryHandle;
	} | null = null;
	try {
		const baseName = imageSequence.sanitizeSequenceBaseName(job.project.name);
		if (useWorkspace) {
			workspaceAllocation = await imageSequence.allocateUniqueWorkspaceSequenceDirectory(
				workspaceRoot,
				job.project.id,
				baseName
			);
		} else if (isDirectoryHandle) {
			externalAllocation = await imageSequence.allocateUniqueSequenceSubdirectory(
				directoryDestination,
				baseName
			);
		}
	} catch (error) {
		worker.terminate();
		throw error;
	}

	return await new Promise<ImageSequenceResult>((resolve, reject) => {
		const requestId = crypto.randomUUID();
		let settled = false;
		let finalizing = false;
		let activeWrite = Promise.resolve();
		let batchInFlight = false;
		let expectedBatchId = 0;
		const writtenFiles: string[] = [];
		let totalBytes = 0;
		let frameCount = 0;
		const directoryName = workspaceAllocation?.dirName ?? externalAllocation?.directoryName ?? '';
		const cleanup = (): void => {
			job.signal?.removeEventListener('abort', onAbort);
			worker.removeEventListener('message', onMessage);
			worker.removeEventListener('messageerror', onMessageError);
			worker.removeEventListener('error', onError);
			worker.terminate();
		};
		const finish = (fn: () => void): void => {
			if (settled || finalizing) return;
			settled = true;
			cleanup();
			fn();
		};
		const cleanupOwnedOutput = async (): Promise<void> => {
			await activeWrite.catch(() => undefined);
			if (workspaceAllocation) {
				const root = workspaceRoot;
				const { listDirectory, removeEntry } = await import('@openpost/editor-shared/workspace');
				for (const fileName of writtenFiles) {
					await ignoreAsyncCleanupError(() =>
						removeEntry(root, [...workspaceAllocation.dirSegments, fileName])
					);
				}
				await ignoreAsyncCleanupError(async () => {
					if ((await listDirectory(root, workspaceAllocation.dirSegments)).length === 0) {
						await removeEntry(root, workspaceAllocation.dirSegments);
					}
				});
				return;
			}
			if (externalAllocation && directoryDestination) {
				for (const fileName of writtenFiles) {
					await ignoreAsyncCleanupError(() =>
						externalAllocation.directoryHandle.removeEntry(fileName)
					);
				}
				await ignoreAsyncCleanupError(() =>
					directoryDestination.removeEntry(externalAllocation.directoryName)
				);
			}
		};
		const failWithCleanup = (error: Error): void => {
			if (settled || finalizing) return;
			finalizing = true;
			ignoreCleanupError(() =>
				worker.postMessage({ type: 'cancel', requestId } satisfies RenderExportWorkerRequest)
			);
			void cleanupOwnedOutput().finally(() => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(error);
			});
		};
		const onAbort = (): void => failWithCleanup(abortError('Render cancelled'));
		const handleBatch = async (
			frames: import('./render-export-worker.types').WorkerSequenceBatchFrame[]
		): Promise<void> => {
			if (frames.length === 0 || frames.length > imageSequence.IMAGE_SEQUENCE_BATCH_SIZE) {
				throw new Error(`Invalid image-sequence batch size: ${frames.length}`);
			}
			for (const frame of frames) {
				throwIfAborted(job.signal, 'Export cancelled.');
				writtenFiles.push(frame.fileName);
				if (externalAllocation) {
					const fileHandle = await externalAllocation.directoryHandle.getFileHandle(
						frame.fileName,
						{
							create: true
						}
					);
					const writable = await fileHandle.createWritable();
					try {
						await writable.write(frame.blob);
						await writable.close();
					} catch (error) {
						await ignoreAsyncCleanupError(() => writable.abort());
						throw error;
					}
				} else if (workspaceAllocation) {
					const { writeBlob } = await import('@openpost/editor-shared/workspace');
					const root = workspaceRoot;
					await writeBlob(root, [...workspaceAllocation.dirSegments, frame.fileName], frame.blob);
				} else {
					throw new Error('Image-sequence worker has no writable destination.');
				}
				totalBytes += frame.blob.size;
				frameCount += 1;
			}
		};
		const onMessage = (event: Event): void => {
			if (!(event instanceof MessageEvent) || settled || finalizing) return;
			const response: RenderExportWorkerResponse = event.data;
			if (response.requestId !== requestId) return;
			switch (response.type) {
				case 'progress':
					job.onProgress?.(response.progress);
					break;
				case 'sequence-batch': {
					if (batchInFlight || response.batchId !== expectedBatchId) {
						failWithCleanup(new Error('Image-sequence worker sent an out-of-order batch.'));
						break;
					}
					batchInFlight = true;
					activeWrite = handleBatch(response.frames);
					void activeWrite
						.then(() => {
							if (settled || finalizing) return;
							batchInFlight = false;
							expectedBatchId += 1;
							worker.postMessage({
								type: 'sequence-batch-ack',
								requestId,
								batchId: response.batchId
							} satisfies RenderExportWorkerRequest);
						})
						.catch((error) => {
							failWithCleanup(error instanceof Error ? error : new Error(String(error)));
						});
					break;
				}
				case 'sequence-complete':
					void activeWrite
						.then(() => {
							if (frameCount !== response.frameCount || totalBytes !== response.totalBytes) {
								throw new Error('Image-sequence worker output count did not match written output.');
							}
							if (workspaceAllocation) {
								finish(() =>
									resolve({
										kind: 'workspace-directory',
										directoryName,
										relPath: `projects/${job.project.id}/exports/${directoryName}`,
										frameCount,
										totalBytes
									})
								);
								return;
							}
							finish(() =>
								resolve({
									kind: 'directory-handle',
									directoryName,
									frameCount,
									totalBytes
								})
							);
						})
						.catch((error) => {
							failWithCleanup(error instanceof Error ? error : new Error(String(error)));
						});
					break;
				case 'cancelled':
					failWithCleanup(abortError('Render cancelled'));
					break;
				case 'error':
					failWithCleanup(new Error(response.error));
					break;
			}
		};
		const onError = (event: Event): void => {
			const message = event instanceof ErrorEvent ? event.message : 'unknown worker error';
			failWithCleanup(new Error(`WORKER_RUNTIME_ERROR:${message}`));
		};
		const onMessageError = (): void => {
			failWithCleanup(new Error('WORKER_RUNTIME_ERROR:message-deserialization'));
		};
		worker.addEventListener('message', onMessage);
		worker.addEventListener('messageerror', onMessageError);
		worker.addEventListener('error', onError);
		job.signal?.addEventListener('abort', onAbort, { once: true });
		const request: RenderExportWorkerRequest = {
			...startMessage(requestId, job.project, workspaceRoot, dependencies),
			mode: 'image-sequence',
			options: job.options
		};
		if (job.signal?.aborted) {
			onAbort();
			return;
		}
		try {
			worker.postMessage(request);
		} catch (error) {
			failWithCleanup(new Error(`WORKER_MESSAGE_ERROR:${String(error)}`));
		}
	});
}

export async function renderImageSequenceExport(
	job: ImageSequenceExecutionJob,
	dependencies: RenderExecutionDependencies = defaultDependencies
): Promise<ImageSequenceExecutionOutcome> {
	const destIsZip = job.destination === 'zip';
	if (destIsZip) {
		const { renderImageSequenceZip } = await import('./image-sequence-export');
		const result = await renderImageSequenceZip(job.project, {
			...job.options,
			signal: job.signal,
			onProgress: job.onProgress
		});
		return { result, renderPath: 'main-thread' };
	}
	try {
		const result = await renderImageSequenceInWorker(job, dependencies);
		return { result, renderPath: 'worker' };
	} catch (cause) {
		const error = cause instanceof Error ? cause : String(cause);
		if (isAbortError(error)) throw error;
		const reason = fallbackReason(error);
		if (!reason) throw error;
		if (job.signal?.aborted) throw abortError('Render cancelled');
		if (isDirectoryDestination(job.destination)) {
			const { renderImageSequenceToDirectoryHandle } = await import('./image-sequence-export');
			const dirResult = await renderImageSequenceToDirectoryHandle(job.destination, job.project, {
				...job.options,
				signal: job.signal,
				onProgress: job.onProgress
			});
			return { result: dirResult, renderPath: 'main-thread', fallbackReason: reason };
		}
		const result = await dependencies.renderImageSequenceMain(job.project, {
			...job.options,
			signal: job.signal,
			onProgress: job.onProgress
		});
		return { result, renderPath: 'main-thread', fallbackReason: reason };
	}
}
