import { abortError, isAbortError, throwIfAborted } from '#lib/errors.ts';
import { ignoreAsyncCleanupError, ignoreCleanupError } from '#lib/cleanup.ts';
import { isProfilingEnabled, startProfileSpan } from '#lib/performance/profiling.ts';
import type { Project } from '../project/types';
import { exportStorageRoot, exportWorkspaceId } from '../workspace-fs/export-storage';
import {
	createCachedAudioEncoder,
	createCachedSegmentEncoder,
	type CachedSegmentExecutionPlan
} from '../export/render-ahead/cached-export';
import { renderAheadController } from '../export/render-ahead/controller.svelte';
import { renderAheadStore } from '../export/render-ahead/piece-store';
import { renderAheadScopeForWorkspace } from '../export/render-ahead/version';
import { mediaPool } from './pool.svelte';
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
import { acquireWarmRenderWorker } from './export-warmup';
import { pageFontFaces } from '../typography/text-fonts.svelte';
import {
	encodeSegmentsInWorkers,
	segmentWorkerLimits,
	SPLICE_FAILED,
	type OpenSegmentWorker,
	type VideoSegmentEncoder,
	type VideoSegmentSettings
} from './render-segments';
import {
	chooseExportExecutionPlan,
	inspectProjectEffects,
	markHardwareEncoderFailed,
	measureGpuDrawMs,
	probeHardwareCapabilitiesForExport,
	probeSummaryFromCapabilities,
	recordFirstSegmentHardwareMeasurement,
	resolveSupportedEncoderConfig,
	type ExportExecutionPlan,
	type HardwareCapabilities
} from './hardware-export-probe';
import {
	emptySegmentTimingStats,
	finalizeExportTimingReport,
	mergeSegmentTimingStats,
	recordExportTimingReport,
	type SegmentTimingStats
} from './export-timing-report';
import type {
	RenderExportWorkerRequest,
	RenderExportWorkerResponse,
	WorkerImageSequenceExportOptions,
	WorkerRenderStartBase
} from './render-export-worker.types';
import { ensureAudioEncoder } from './audio-encoders';
import { audioPacketRanges } from './audio-ranges';
import type { AudioEncoder } from './export-audio';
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

/** With fewer cores the picture takes longer than the sound. */
const MIN_CORES_FOR_TWO_SOUND_WORKERS = 8;

const defaultDependencies: RenderExecutionDependencies = {
	workerAvailable: () => typeof Worker !== 'undefined',
	createWorker: () =>
		new Worker(new URL('./render-export.worker.ts', import.meta.url), {
			type: 'module'
		}),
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
		if (dependencies.createWorker === defaultDependencies.createWorker) {
			const warm = acquireWarmRenderWorker();
			if (warm) return warm;
		}
		return dependencies.createWorker();
	} catch (error) {
		throw new Error(`WORKER_UNAVAILABLE:create:${String(error)}`);
	}
}

/** Starts a worker on one request and reports its answers and its crashes. */
function openRenderWorker(
	dependencies: RenderExecutionDependencies,
	request: Extract<RenderExportWorkerRequest, { type: 'start' }>,
	onResponse: (response: RenderExportWorkerResponse) => void
): RenderWorkerPort {
	const worker = createRenderWorker(dependencies);
	const { requestId } = request;
	const fail = (error: string): void => onResponse({ type: 'error', requestId, error });
	worker.addEventListener('message', (event) => {
		if (!(event instanceof MessageEvent)) return;
		const response: RenderExportWorkerResponse = event.data;
		if (response.requestId === requestId) onResponse(response);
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
		worker.postMessage(request);
	} catch (error) {
		worker.terminate();
		throw new Error(`WORKER_MESSAGE_ERROR:${String(error)}`);
	}
	return worker;
}

function segmentWorkerOpener(
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): OpenSegmentWorker {
	return (job, onEvent) => {
		const requestId = crypto.randomUUID();
		const worker = openRenderWorker(
			dependencies,
			{
				...startMessage(requestId, job.project, workspaceRoot, dependencies),
				mode: 'video-segments',
				settings: job.settings
			},
			(response) => {
				switch (response.type) {
					case 'segment-ready':
					case 'segment-frame':
					case 'segment-encoded':
					case 'error':
						onEvent(response);
				}
			}
		);
		return {
			encode: (segment) => worker.postMessage({ type: 'encode-segment', requestId, segment }),
			terminate: () => worker.terminate()
		};
	};
}

/** Mixes and encodes sound in a worker, which asks for the next part only when one is taken. */
function oneWorkerAudioEncoder(
	project: Project,
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): AudioEncoder {
	return async function* (job, signal) {
		throwIfAborted(signal, 'Render cancelled');
		const requestId = crypto.randomUUID();
		// The worker waits for an answer to each part, so one response is under way at most.
		let arrival = Promise.withResolvers<RenderExportWorkerResponse>();
		const worker = openRenderWorker(
			dependencies,
			{
				...startMessage(requestId, project, workspaceRoot, dependencies),
				mode: 'audio',
				job
			},
			(response) => arrival.resolve(response)
		);
		const onAbort = (): void => arrival.resolve({ type: 'cancelled', requestId });
		signal?.addEventListener('abort', onAbort, { once: true });
		try {
			for (;;) {
				const response = await arrival.promise;
				throwIfAborted(signal, 'Render cancelled');
				if (response.type === 'audio-complete') return;
				if (response.type === 'cancelled') throw abortError('Render cancelled');
				if (response.type === 'error') throw new Error(response.error);
				if (response.type !== 'audio-part')
					throw new Error(`WORKER_RUNTIME_ERROR:unexpected ${response.type}`);
				arrival = Promise.withResolvers();
				worker.postMessage({
					type: 'batch-ack',
					requestId,
					batchId: response.batchId
				});
				yield response.part;
				throwIfAborted(signal, 'Render cancelled');
			}
		} finally {
			signal?.removeEventListener('abort', onAbort);
			worker.terminate();
		}
	};
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
	const collected: T[] = [];
	for await (const item of items) collected.push(item);
	return collected;
}

/** Long sound is split across workers so finished video does not have to wait for it. */
function workerAudioEncoder(
	project: Project,
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): AudioEncoder {
	const encode = oneWorkerAudioEncoder(project, workspaceRoot, dependencies);
	return async function* (job, signal) {
		const cores = navigator.hardwareConcurrency;
		const splits =
			cores >= MIN_CORES_FOR_TWO_SOUND_WORKERS && (await ensureAudioEncoder(job.codec));
		const workerCount = job.durationSeconds >= 240 && cores >= 12 ? 4 : 2;
		const ranges = splits ? audioPacketRanges(job.entries, job.durationSeconds, workerCount) : [];
		if (ranges.length < 2) {
			yield* encode(job, signal);
			return;
		}
		const ending = new AbortController();
		const stop = signal ? AbortSignal.any([signal, ending.signal]) : ending.signal;
		const [first, ...later] = ranges.map((range) => encode({ ...job, range }, stop));
		// Encoded sound is small, so later ranges wait here instead of holding up their worker.
		const waiting = later.map(collect);
		for (const parts of waiting) parts.catch(() => undefined);
		try {
			yield* first!;
			for (const parts of waiting) yield* await parts;
		} finally {
			ending.abort();
		}
	};
}

async function workerRoot(
	projectId: string,
	dependencies: RenderExecutionDependencies
): Promise<FileSystemDirectoryHandle> {
	if (!dependencies.workerAvailable()) throw new Error('WORKER_UNAVAILABLE:worker-api');
	const workspaceRoot = await dependencies.workspaceRoot(projectId);
	if (!workspaceRoot) throw new Error('WORKER_UNAVAILABLE:workspace-root');
	return workspaceRoot;
}

interface WorkerSegmentRunContext {
	plan: ExportExecutionPlan | null;
	capabilities: HardwareCapabilities | null;
	codec: VideoSegmentSettings['codec'] | null;
	width: number;
	height: number;
	fps: number;
	bitrate: number;
	totalFrames: number;
	segments: number;
	stats: SegmentTimingStats;
	startedAt: number;
	finalizeMs: number;
	/** Called when the first real provisional hardware segment proves slower than software. */
	onSlowHardwareDetected?: () => void;
}

function createWorkerSegmentRunContext(): WorkerSegmentRunContext {
	return {
		plan: null,
		capabilities: null,
		codec: null,
		width: 0,
		height: 0,
		fps: 30,
		bitrate: 0,
		totalFrames: 0,
		segments: 0,
		stats: emptySegmentTimingStats(),
		startedAt: performance.now(),
		finalizeMs: 0
	};
}

interface ResolvedExportWorkerPlan {
	plan: ExportExecutionPlan;
	capabilities: HardwareCapabilities;
	baseSettings: VideoSegmentSettings;
	workerSettings: (index: number) => VideoSegmentSettings;
	onTiming: (stats: SegmentTimingStats, totalSegments: number) => void;
}

async function resolveExportWorkerPlan(
	job: Parameters<VideoSegmentEncoder>[0],
	dependencies: RenderExecutionDependencies,
	runContext: WorkerSegmentRunContext
): Promise<ResolvedExportWorkerPlan> {
	// SAFETY: Chromium reports deviceMemory; elsewhere it is missing and only the cores count.
	const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
	const hasSplices = job.pieces?.some((piece) => piece.splice) ?? false;
	const { codec, width, height, bitrate } = job.settings;
	const fps = job.project.metadata.fps;
	const cores = navigator.hardwareConcurrency;
	const media = job.media ?? dependencies.media();
	const videos = media.filter((entry) => entry.mimeType.startsWith('video/'));
	const largestVideo = videos.reduce<(typeof videos)[number] | null>(
		(best, entry) =>
			!best || entry.width * entry.height > best.width * best.height ? entry : best,
		null
	);
	const sourcePixels = largestVideo ? largestVideo.width * largestVideo.height : 0;

	const capabilities = await probeHardwareCapabilitiesForExport({
		codec,
		width,
		height,
		bitrate,
		fps,
		cores,
		memoryGb: deviceMemory,
		knownSoftwareConfig: job.settings.hardwareEncode ? null : (job.settings.encoderConfig ?? null),
		knownHardwareHint: job.settings.hardwareEncode
	});
	const effects = inspectProjectEffects(job.project, width, height);
	const needsGpuDrawProbe =
		capabilities.hwSupported &&
		width % 2 === 0 &&
		height % 2 === 0 &&
		!hasSplices &&
		!effects.hasPlanarEffects &&
		!effects.hasCanvasOnlyEffects;
	const gpuDrawMs = needsGpuDrawProbe
		? measureGpuDrawMs(largestVideo?.width ?? width, largestVideo?.height ?? height, width, height)
		: 0;
	const plan = chooseExportExecutionPlan(capabilities, {
		codec,
		width,
		height,
		fps,
		bitrate,
		totalFrames: job.totalFrames,
		cores,
		memoryGb: deviceMemory,
		sourcePixels,
		gpuDrawMs,
		hasSplices,
		hasPlanarEffects: effects.hasPlanarEffects,
		hasCanvasOnlyEffects: effects.hasCanvasOnlyEffects
	});

	runContext.plan = plan;
	runContext.capabilities = capabilities;
	runContext.codec = codec;
	runContext.width = width;
	runContext.height = height;
	runContext.fps = fps;
	runContext.bitrate = bitrate;
	runContext.totalFrames = job.totalFrames;
	runContext.segments = 0;
	runContext.stats = emptySegmentTimingStats();

	const useHw = plan.hwWorkers > 0;
	const resolvedSwConfig =
		plan.swConfig ??
		(useHw
			? null
			: await resolveSupportedEncoderConfig({
					codec,
					width,
					height,
					bitrate,
					fps,
					hardwareAcceleration: 'prefer-software'
				}));
	const baseSettings: VideoSegmentSettings = {
		...job.settings,
		hardwareEncode: useHw,
		acceleration: useHw ? 'prefer-hardware' : 'prefer-software',
		composition: plan.composition,
		decoderHardwareAcceleration:
			useHw && plan.composition === 'gpu' ? 'prefer-hardware' : 'no-preference',
		maxInFlight: useHw ? plan.hwMaxInFlight : plan.swMaxInFlight,
		encoderConfig: (useHw ? plan.hwConfig : resolvedSwConfig) ?? job.settings.encoderConfig
	};
	const workerSettings = (index: number): VideoSegmentSettings => {
		if (index < plan.hwWorkers) {
			return {
				...baseSettings,
				hardwareEncode: true,
				acceleration: 'prefer-hardware',
				composition: plan.composition,
				decoderHardwareAcceleration:
					plan.composition === 'gpu' ? 'prefer-hardware' : 'no-preference',
				maxInFlight: plan.hwMaxInFlight,
				encoderConfig: plan.hwConfig ?? baseSettings.encoderConfig
			};
		}
		if (index < plan.encodingWorkers) {
			return {
				...baseSettings,
				hardwareEncode: false,
				acceleration: 'prefer-software',
				composition: plan.composition,
				decoderHardwareAcceleration: 'no-preference',
				maxInFlight: plan.swMaxInFlight,
				encoderConfig: resolvedSwConfig ?? baseSettings.encoderConfig
			};
		}
		// Copy-only worker for spliced stretches: never opens an extra hardware session.
		return {
			...baseSettings,
			hardwareEncode: false,
			acceleration: 'prefer-software',
			composition: 'memory',
			decoderHardwareAcceleration: 'no-preference',
			maxInFlight: 4,
			encoderConfig: resolvedSwConfig ?? baseSettings.encoderConfig
		};
	};

	let measuredFirstHwSegment = false;
	const onTiming = (stats: SegmentTimingStats, totalSegments: number): void => {
		runContext.segments = totalSegments;
		mergeSegmentTimingStats(runContext.stats, stats);
		if (!measuredFirstHwSegment && capabilities.provisional && stats.hwEncodedFrames >= 30) {
			measuredFirstHwSegment = true;
			const verdict = recordFirstSegmentHardwareMeasurement(
				{ codec, width, height, fps, bitrate },
				capabilities,
				{
					encodedFrames: stats.hwEncodedFrames,
					encodeMs: stats.encodeSubmitMs + stats.encodeWaitMs,
					flushMs: stats.flushMs
				}
			);
			if (
				verdict === 'fallback' &&
				runContext.totalFrames > 0 &&
				runContext.stats.hwEncodedFrames < runContext.totalFrames * 0.5
			) {
				runContext.onSlowHardwareDetected?.();
			}
		}
	};

	return { plan, capabilities, baseSettings, workerSettings, onTiming };
}

/** Several workers when the computer has the cores for them, so the page itself stays free. */
function workerSegmentEncoder(
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies,
	runContext: WorkerSegmentRunContext
): VideoSegmentEncoder {
	const openWorker = segmentWorkerOpener(workspaceRoot, dependencies);
	return async function* (job) {
		const media = job.media ?? dependencies.media();
		const { plan, baseSettings, workerSettings, onTiming } = await resolveExportWorkerPlan(
			{ ...job, media },
			dependencies,
			runContext
		);
		const limits = {
			total: plan.totalWorkers,
			encoding: plan.encodingWorkers,
			hwEncoding: plan.hwWorkers
		};

		yield* encodeSegmentsInWorkers(
			{
				...job,
				settings: baseSettings,
				media,
				hardwareFlushCostFrames: plan.segmentFlushCostFrames,
				workerSettings,
				onTiming
			},
			limits,
			openWorker
		);
	};
}

/** Open segment workers for background render-ahead or dialog boost, or null if unavailable. */
export async function createRenderAheadSegmentWorkerOpener(
	projectId: string,
	media: readonly MediaMetadata[]
): Promise<OpenSegmentWorker | null> {
	try {
		const root = await workerRoot(projectId, defaultDependencies);
		return segmentWorkerOpener(root, {
			...defaultDependencies,
			media: () => [...media]
		});
	} catch {
		return null;
	}
}

/** Mix and encode audio in one worker for background render-ahead, or null if unavailable. */
export async function createRenderAheadAudioStream(
	project: Project,
	media: readonly MediaMetadata[],
	job: import('./export-audio').AudioEncodeJob,
	signal: AbortSignal
): Promise<AsyncGenerator<import('./export-audio').EncodedAudioPart> | null> {
	try {
		const root = await workerRoot(project.id, defaultDependencies);
		return oneWorkerAudioEncoder(project, root, {
			...defaultDependencies,
			media: () => [...media]
		})(job, signal);
	} catch {
		return null;
	}
}

/** Render or copy the timeline as the export plan says. Callers without a plan get the preflight's. */
export async function renderVideoExport(
	project: Project,
	options: RenderExportOptions = {}
): Promise<RenderExportResult> {
	const { signal } = options;
	const workspaceId = options.storageWorkspaceId ?? exportWorkspaceId(project.id);
	const usePieceStore = options.usePieceStore !== false;
	const renderAheadSession = renderAheadController.beginExport({
		projectId: project.id,
		workspaceId
	});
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
			const root = await workerRoot(project.id, defaultDependencies);
			const rawAudioEncoder = workerAudioEncoder(project, root, defaultDependencies);
			const openWorker = segmentWorkerOpener(root, defaultDependencies);
			// SAFETY: Chromium reports deviceMemory; elsewhere it is missing and only the cores count.
			const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
			const mediaList = defaultDependencies.media();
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
									defaultDependencies,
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
							media: defaultDependencies.media,
							onCachedFrames: (frames) => {
								cachedFrames += frames;
							},
							claimInFlight: renderAheadSession.claimInFlight,
							onNoClaim: renderAheadSession.abortRemaining
						}),
						encodeAudio: createCachedAudioEncoder({
							projectId: project.id,
							workspaceId,
							media: defaultDependencies.media,
							inner: rawAudioEncoder
						})
					}
				: {
						encodeSegments: workerSegmentEncoder(root, defaultDependencies, runContext),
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
		renderAheadSession.release();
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
			const root = await workerRoot(project.id, defaultDependencies);
			artifact = await render(workerAudioEncoder(project, root, defaultDependencies));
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
