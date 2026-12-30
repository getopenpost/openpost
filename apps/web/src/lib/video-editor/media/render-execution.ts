import { abortError, isAbortError, throwIfAborted } from '#lib/errors.ts';
import { ignoreAsyncCleanupError, ignoreCleanupError } from '#lib/cleanup.ts';
import { startProfileSpan } from '#lib/performance/profiling.ts';
import type { Project } from '../project/types';
import { exportWorkspaceId } from '../workspace-fs/export-storage';
import {
	createCachedAudioEncoder,
	createCachedSegmentEncoder,
	type CachedSegmentExecutionPlan
} from '../export/render-ahead/cached-export';
import {
	renderAheadController,
	type ExportRenderAheadSession
} from '../export/render-ahead/controller.svelte';
import { renderAheadStore } from '../export/render-ahead/piece-store';
import { renderAheadScopeForWorkspace } from '../export/render-ahead/version';
import { mediaPool } from './pool.svelte';
import { pauseProxies } from './proxy-client';
import type {
	AudioExportOptions,
	RenderedExportArtifact,
	RenderExportOptions,
	RenderExportProgress,
	RenderExportResult
} from './render-export';
import { saveRenderedExportArtifact } from './persist-rendered-export';
import { recordExportReceipt } from '../export/export-time-map';
import { planExportForRender } from '../export/export-plan';
import { segmentWorkerLimits, SPLICE_FAILED } from './render-segments';
import { markHardwareEncoderFailed, probeSummaryFromCapabilities } from './hardware-export-probe';
import { finalizeExportTimingReport, recordExportTimingReport } from './export-timing-report';
import type {
	RenderExportWorkerRequest,
	RenderExportWorkerResponse,
	WorkerImageSequenceExportOptions
} from './render-export-worker.types';
import { freeIdleTranscriptionWorkers } from '../transcript/engine/lib/transcription-worker-pool';
import type { AudioEncoder } from './export-audio';
import type { ImageSequenceResult } from './image-sequence-export';
import {
	createRenderWorker,
	createWorkerSegmentRunContext,
	defaultRenderExecutionDependencies,
	resolveExportWorkerPlan,
	segmentWorkerOpener,
	startRenderWorkerMessage,
	workerAudioEncoder,
	workerRoot,
	workerSegmentEncoder,
	type RenderExecutionDependencies,
	type RenderWorkerPort
} from './render-workers';

export type { RenderExecutionDependencies, RenderWorkerPort };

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

function fallbackReason(error: Error | string): string | null {
	const message = error instanceof Error ? error.message : String(error);
	return message.startsWith('WORKER_REQUIRES_MAIN_THREAD:') ||
		message.startsWith('WORKER_UNAVAILABLE:') ||
		message.startsWith('WORKER_RUNTIME_ERROR:') ||
		message.startsWith('WORKER_MESSAGE_ERROR:')
		? message
		: null;
}

/** Render or copy the timeline as the export plan says. Callers without a plan get the preflight's. */
export async function renderVideoExport(
	project: Project,
	options: RenderExportOptions = {}
): Promise<RenderExportResult> {
	const workspaceId = options.storageWorkspaceId ?? exportWorkspaceId(project.id);
	const renderAheadSession = renderAheadController.beginExport({
		projectId: project.id,
		workspaceId
	});
	const resumeProxies = pauseProxies();
	freeIdleTranscriptionWorkers();
	try {
		return await runVideoExport(project, options, workspaceId, renderAheadSession);
	} finally {
		resumeProxies();
		renderAheadSession.release();
	}
}

async function runVideoExport(
	project: Project,
	options: RenderExportOptions,
	workspaceId: string | undefined,
	renderAheadSession: ExportRenderAheadSession
): Promise<RenderExportResult> {
	const { signal } = options;
	const usePieceStore = options.usePieceStore !== false;
	if (!usePieceStore) renderAheadSession.abortRemaining();
	const plan =
		options.plan ??
		(await planExportForRender(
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
	if (plan.kind !== 'render') renderAheadSession.abortRemaining();
	const finishProfile = startProfileSpan('Export', 'video');
	const runContext = createWorkerSegmentRunContext();
	const slowHwAbort = new AbortController();
	let slowHwTriggered = false;
	runContext.onSlowHardwareDetected = () => {
		if (slowHwTriggered) return;
		slowHwTriggered = true;
		slowHwAbort.abort();
	};
	const firstAttemptSignal = signal
		? AbortSignal.any([signal, slowHwAbort.signal])
		: slowHwAbort.signal;
	try {
		const { renderMultiTrackVideoArtifact } = await import('./render-export');
		const render = (
			encoders: Pick<RenderExportOptions, 'encodeSegments' | 'encodeAudio' | 'copyPictures'>,
			attemptSignal: AbortSignal | undefined = signal
		): Promise<RenderedExportArtifact> =>
			renderMultiTrackVideoArtifact(project, {
				...options,
				signal: attemptSignal,
				plan,
				projectId: project.id,
				onFinalizeTiming: (finalizeMs) => {
					runContext.finalizeMs = finalizeMs;
				},
				...encoders
			});
		let artifact: RenderedExportArtifact;
		let threadFallbackReason: string | undefined;
		let cachedFrames = 0;
		try {
			// Workers make the picture and the sound; the page writes the file.
			const root = await workerRoot(project.id, defaultRenderExecutionDependencies);
			const rawAudioEncoder = workerAudioEncoder(project, root, defaultRenderExecutionDependencies);
			const openWorker = segmentWorkerOpener(root, defaultRenderExecutionDependencies);
			// SAFETY: Chromium reports deviceMemory; elsewhere it is missing and only the cores count.
			const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
			const mediaList = defaultRenderExecutionDependencies.media();
			const videoSources = mediaList.filter((entry) => entry.mimeType.startsWith('video/'));
			const sourcePixels = Math.max(0, ...videoSources.map((entry) => entry.width * entry.height));
			const width = options.width ?? project.metadata.width;
			const height = options.height ?? project.metadata.height;
			const encoders = usePieceStore
				? {
						encodeSegments: createCachedSegmentEncoder({
							workspaceId,
							quality: options.quality ?? 'standard',
							limitsFor: (splices, hardware) =>
								segmentWorkerLimits(navigator.hardwareConcurrency, deviceMemory, splices, {
									width,
									height,
									hardware,
									sourcePixels
								}),
							resolveExecution: async (job): Promise<CachedSegmentExecutionPlan> => {
								const resolved = await resolveExportWorkerPlan(
									job,
									defaultRenderExecutionDependencies,
									runContext
								);
								return {
									settings: resolved.baseSettings,
									limits: (hasMissingSplices) => ({
										total: hasMissingSplices
											? resolved.plan.totalWorkers
											: resolved.plan.encodingWorkers,
										encoding: resolved.plan.encodingWorkers,
										hwEncoding: resolved.plan.hwWorkers
									}),
									workerSettings: resolved.workerSettings,
									encoderDescription: resolved.plan.hwWorkers
										? resolved.plan.hwDescription
										: undefined,
									onTiming: resolved.onTiming
								};
							},
							openWorker,
							media: defaultRenderExecutionDependencies.media,
							onCachedFrames: (frames) => {
								cachedFrames += frames;
							},
							claimInFlight: renderAheadSession.claimInFlight,
							onNoClaim: renderAheadSession.abortRemaining
						}),
						encodeAudio: createCachedAudioEncoder({
							projectId: project.id,
							workspaceId,
							media: defaultRenderExecutionDependencies.media,
							inner: rawAudioEncoder
						})
					}
				: {
						encodeSegments: workerSegmentEncoder(
							root,
							defaultRenderExecutionDependencies,
							runContext
						),
						encodeAudio: rawAudioEncoder
					};
			artifact = await render(encoders, firstAttemptSignal).catch(async (error: Error) => {
				if (slowHwTriggered && !signal?.aborted) {
					slowHwTriggered = false;
					if (usePieceStore) {
						await renderAheadStore
							.clearHardwareVideoPieces(renderAheadScopeForWorkspace(workspaceId), project.id)
							.catch(() => undefined);
					}
					cachedFrames = 0;
					renderAheadSession.abortRemaining();
					return await render({ ...encoders, copyPictures: options.copyPictures }, signal);
				}
				if (error.message?.startsWith(SPLICE_FAILED)) {
					cachedFrames = 0;
					renderAheadSession.abortRemaining();
					return await render({ ...encoders, copyPictures: false }, signal);
				}
				// If a hardware encoder failed mid-export, mark this browser+settings bucket as
				// software-only, discard pieces that encoder produced, and retry cleanly.
				if (
					!isAbortError(error) &&
					!fallbackReason(error) &&
					runContext.plan &&
					runContext.plan.hwWorkers > 0 &&
					runContext.codec
				) {
					markHardwareEncoderFailed(
						runContext.codec,
						runContext.width,
						runContext.height,
						runContext.fps,
						runContext.capabilities?.swConfig ?? null,
						runContext.bitrate
					);
					if (usePieceStore) {
						await renderAheadStore
							.clearHardwareVideoPieces(renderAheadScopeForWorkspace(workspaceId), project.id)
							.catch(() => undefined);
					}
					cachedFrames = 0;
					renderAheadSession.abortRemaining();
					return await render({ ...encoders, copyPictures: options.copyPictures }, signal);
				}
				throw error;
			});
		} catch (cause) {
			renderAheadSession.abortRemaining();
			const error = cause instanceof Error ? cause : String(cause);
			const reason = isAbortError(error) ? null : fallbackReason(error);
			if (!reason) throw cause;
			throwIfAborted(signal, 'Render cancelled');
			threadFallbackReason = reason;
			cachedFrames = 0;
			artifact = await render({});
		}
		if (runContext.plan) {
			recordExportTimingReport(
				finalizeExportTimingReport({
					mode: runContext.plan.mode,
					composition: runContext.plan.composition,
					width: runContext.width,
					height: runContext.height,
					fps: runContext.fps,
					totalFrames: runContext.totalFrames,
					segments: runContext.segments,
					hwWorkers: runContext.plan.hwWorkers,
					swWorkers: runContext.plan.swWorkers,
					copyWorkers: Math.max(0, runContext.plan.totalWorkers - runContext.plan.encodingWorkers),
					probeMs: runContext.capabilities?.probeMs ?? 0,
					totalMs: performance.now() - runContext.startedAt,
					finalizeMs: runContext.finalizeMs,
					stats: runContext.stats,
					probe: runContext.capabilities
						? probeSummaryFromCapabilities(runContext.capabilities)
						: null
				})
			);
		}
		const saved = await saveRenderedExportArtifact(project.id, artifact);
		await recordExportReceipt(project.id, {
			project,
			sequenceId: options.sequenceId,
			revision: options.revision,
			fileName: saved.fileName,
			savedPath: saved.relPath,
			range: options.range,
			mediaList: mediaPool.mediaList
		});
		const cachedSeconds =
			cachedFrames > 0 ? cachedFrames / Math.max(1, project.metadata.fps) : undefined;
		return { ...saved, cachedSeconds, threadFallbackReason };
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
		(await planExportForRender(
			project,
			{ format: options.format, range: options.range },
			mediaPool.mediaList,
			options.signal
		));
	const finishProfile = startProfileSpan('Export', 'audio');
	try {
		const { renderTimelineAudioArtifact } = await import('./render-export');
		const render = (encodeAudio?: AudioEncoder): Promise<RenderedExportArtifact> =>
			renderTimelineAudioArtifact(project, {
				...options,
				plan,
				projectId: project.id,
				encodeAudio
			});
		let artifact: RenderedExportArtifact;
		let threadFallbackReason: string | undefined;
		try {
			const root = await workerRoot(project.id, defaultRenderExecutionDependencies);
			artifact = await render(
				workerAudioEncoder(project, root, defaultRenderExecutionDependencies)
			);
		} catch (cause) {
			const error = cause instanceof Error ? cause : String(cause);
			const reason = isAbortError(error) ? null : fallbackReason(error);
			if (!reason) throw cause;
			throwIfAborted(options.signal, 'Render cancelled');
			threadFallbackReason = reason;
			artifact = await render();
		}
		const saved = await saveRenderedExportArtifact(project.id, artifact);
		await recordExportReceipt(project.id, {
			project,
			sequenceId: options.sequenceId,
			revision: options.revision,
			fileName: saved.fileName,
			savedPath: saved.relPath,
			range: options.range,
			mediaList: mediaPool.mediaList
		});
		return { ...saved, threadFallbackReason };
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
				worker.postMessage({
					type: 'cancel',
					requestId
				} satisfies RenderExportWorkerRequest)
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
								type: 'batch-ack',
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
			...startRenderWorkerMessage(requestId, job.project, workspaceRoot, dependencies),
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
	dependencies: RenderExecutionDependencies = defaultRenderExecutionDependencies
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
			return {
				result: dirResult,
				renderPath: 'main-thread',
				fallbackReason: reason
			};
		}
		const result = await dependencies.renderImageSequenceMain(job.project, {
			...job.options,
			signal: job.signal,
			onProgress: job.onProgress
		});
		return { result, renderPath: 'main-thread', fallbackReason: reason };
	}
}
