import { abortError, throwIfAborted } from '#lib/errors.ts';
import { isProfilingEnabled } from '#lib/performance/profiling.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import { loadProjectBundledTextFonts, pageFontFaces } from '../typography/text-fonts.svelte';
import { isAudioEqStageActive } from '../audio/audio-eq';
import { isNoiseReductionActive } from '../audio/audio-noise-reduction';
import { prepareVoiceMix } from '../audio/bounded-audio-mixer';
import { resolveEntriesRecordingLevelsParallel } from '../audio/mix-check-pool';
import { vettedDefinitions } from '../definitions/runtime';
import { exportStorageRoot } from '../workspace-fs/export-storage';
import { ensureAudioEncoder } from './audio-encoders';
import { audioPacketRanges } from './audio-ranges';
import type { AudioEncodeJob, AudioEncoder, EncodedAudioPart } from './export-audio';
import {
	emptySegmentTimingStats,
	mergeSegmentTimingStats,
	type SegmentTimingStats
} from './export-timing-report';
import { acquireWarmRenderWorker, openRenderExportWorker } from './export-warmup';
import {
	chooseExportExecutionPlan,
	inspectProjectEffects,
	measureGpuDrawMs,
	probeHardwareCapabilitiesForExport,
	recordFirstSegmentHardwareMeasurement,
	resolveSupportedEncoderConfig,
	type ExportExecutionPlan,
	type HardwareCapabilities
} from './hardware-export-probe';
import type { ImageSequenceExportOptions, ImageSequenceResult } from './image-sequence-export';
import { mediaPool } from './pool.svelte';
import type {
	RenderExportWorkerRequest,
	RenderExportWorkerResponse,
	WorkerRenderStartBase
} from './render-export-worker.types';
import {
	encodeSegmentsInWorkers,
	type OpenSegmentWorker,
	type VideoSegmentEncoder,
	type VideoSegmentSettings
} from './render-segments';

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

/** Minimum cores before splitting audio export across multiple workers. */
const MIN_CORES_FOR_PARALLEL_SOUND = 4;
const MAX_AUDIO_EXPORT_WORKERS = 8;
const AUDIO_EXPORT_MIN_RANGE_SECONDS = 30;

export const defaultRenderExecutionDependencies: RenderExecutionDependencies = {
	workerAvailable: () => typeof Worker !== 'undefined',
	createWorker: openRenderExportWorker,
	workspaceRoot: exportStorageRoot,
	media: () => mediaPool.mediaList,
	renderImageSequenceMain: async (project, options) => {
		const { renderImageSequenceToWorkspace } = await import('./image-sequence-export');
		return renderImageSequenceToWorkspace(project, options);
	}
};

function cloneMedia(media: MediaMetadata, stripKeyframes = false): MediaMetadata {
	const { fileHandle, keyframeTimestamps, ...serializable } = media;
	const payload = stripKeyframes ? serializable : { ...serializable, keyframeTimestamps };
	return {
		// SAFETY: every metadata field except the separately restored file handle is JSON data.
		...(JSON.parse(JSON.stringify(payload)) as Omit<MediaMetadata, 'fileHandle'>),
		fileHandle
	};
}

function collectProjectMediaIds(project: Project): Set<string> {
	const ids = new Set<string>();
	const scanItems = (items: readonly import('../project/types').TimelineItem[] | undefined) => {
		if (!items) return;
		for (const item of items) {
			if (item.disabled) continue;
			if (item.mediaId) ids.add(item.mediaId);
			if (item.fontAssetId) ids.add(item.fontAssetId);
			if (item.textSpans) {
				for (const span of item.textSpans) {
					if (span.fontAssetId) ids.add(span.fontAssetId);
				}
			}
		}
	};
	scanItems(project.timeline?.items);
	for (const comp of project.timeline?.compositions ?? []) {
		scanItems(comp.items);
	}
	return ids;
}

/** Strip editor-only metadata and non-visual items before structured-cloning into video workers. */
function trimProjectForVideoWorker(project: Project): Project {
	const {
		review: _review,
		animationPresets: _presets,
		quickTrim: _quickTrim,
		rootFolderHandle: _rootHandle,
		rootFolderName: _rootName,
		timeline,
		...rest
	} = project;
	if (!timeline) return rest;
	const { markers: _markers, items, ...timelineRest } = timeline;
	return {
		...rest,
		timeline: {
			...timelineRest,
			items: items.filter((item) => !item.disabled && item.type !== 'audio')
		}
	};
}

function audioProjectStub(project: Project): Project {
	return {
		id: project.id,
		name: '',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: project.duration,
		metadata: project.metadata
	};
}

export function startRenderWorkerMessage(
	requestId: string,
	project: Project,
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): WorkerRenderStartBase {
	return {
		type: 'start',
		requestId,
		project,
		media: dependencies.media().map((entry) => cloneMedia(entry, false)),
		fonts: pageFontFaces(),
		workspaceRoot,
		vettedDefinitions: vettedDefinitions(project.definitions),
		profiling: isProfilingEnabled()
	};
}

export function createRenderWorker(
	dependencies: RenderExecutionDependencies,
	useWarmPool = true
): RenderWorkerPort {
	try {
		if (
			useWarmPool &&
			dependencies.createWorker === defaultRenderExecutionDependencies.createWorker
		) {
			const warm = acquireWarmRenderWorker();
			if (warm) return warm;
		}
		return dependencies.createWorker();
	} catch (error) {
		throw new Error(`WORKER_UNAVAILABLE:create:${String(error)}`);
	}
}

/** Starts a worker on one request and reports its answers and its crashes. */
export function openRenderWorker(
	dependencies: RenderExecutionDependencies,
	request: Extract<RenderExportWorkerRequest, { type: 'start' }>,
	onResponse: (response: RenderExportWorkerResponse) => void,
	useWarmPool = true
): RenderWorkerPort {
	const worker = createRenderWorker(dependencies, useWarmPool);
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

export function segmentWorkerOpener(
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): OpenSegmentWorker {
	let cachedSource: Project | null = null;
	let cachedTrimmedProject: Project | null = null;
	let cachedMedia: MediaMetadata[] | null = null;
	let cachedFonts: ReturnType<typeof pageFontFaces> | null = null;
	return (job, onEvent) => {
		if (cachedSource !== job.project || !cachedTrimmedProject || !cachedMedia || !cachedFonts) {
			cachedSource = job.project;
			cachedTrimmedProject = trimProjectForVideoWorker(job.project);
			const wantedMedia = collectProjectMediaIds(job.project);
			const sourceMedia = job.media ?? dependencies.media();
			const filtered =
				wantedMedia.size > 0
					? sourceMedia.filter((entry) => wantedMedia.has(entry.id))
					: sourceMedia;
			cachedMedia = filtered.map((entry) => cloneMedia(entry, true));
			cachedFonts = pageFontFaces();
		}
		const requestId = crypto.randomUUID();
		const worker = openRenderWorker(
			dependencies,
			{
				type: 'start',
				requestId,
				project: cachedTrimmedProject,
				media: cachedMedia,
				fonts: cachedFonts,
				workspaceRoot,
				vettedDefinitions: vettedDefinitions(cachedTrimmedProject.definitions),
				profiling: isProfilingEnabled(),
				mode: 'video-segments',
				settings: job.settings
			},
			(response) => {
				switch (response.type) {
					case 'segment-ready':
					case 'segment-frame':
					case 'segment-encoded':
					case 'segment-splice-fallback':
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
export function oneWorkerAudioEncoder(
	project: Project,
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): AudioEncoder {
	return async function* (job, signal) {
		throwIfAborted(signal, 'Render cancelled');
		const requestId = crypto.randomUUID();
		// Audio workers never read timeline visuals, fonts, or pre-warmed video modules.
		const audioMediaIds = new Set(
			job.entries.map((entry) => entry.mediaId).filter((id): id is string => Boolean(id))
		);
		const audioMedia = dependencies
			.media()
			.filter((entry) => audioMediaIds.size === 0 || audioMediaIds.has(entry.id))
			.map((entry) => cloneMedia(entry, true));
		// The worker waits for an answer to each part, so one response is under way at most.
		let arrival = Promise.withResolvers<RenderExportWorkerResponse>();
		const worker = openRenderWorker(
			dependencies,
			{
				type: 'start',
				requestId,
				project: audioProjectStub(project),
				media: audioMedia,
				fonts: [],
				workspaceRoot,
				profiling: isProfilingEnabled(),
				mode: 'audio',
				job
			},
			(response) => arrival.resolve(response),
			false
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
export function workerAudioEncoder(
	project: Project,
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies
): AudioEncoder {
	const encode = oneWorkerAudioEncoder(project, workspaceRoot, dependencies);
	return async function* (job, signal) {
		// Resolve enhanced-voice profiles + cut joins and any missing per-recording loudness ONCE
		// so every range worker skips Pass 1 and shares identical room fill and cut crossfades.
		const hasEnhancedVoice = job.entries.some((entry) => entry.voice !== undefined);
		const { entries: joinedEntries, voiceProfiles } = hasEnhancedVoice
			? await prepareVoiceMix(job.entries, signal)
			: { entries: job.entries, voiceProfiles: undefined };
		const needsLoudnessResolution = joinedEntries.some(
			(entry) => entry.loudness && entry.loudness.recordingLufs === undefined
		);
		const resolvedEntries = needsLoudnessResolution
			? await resolveEntriesRecordingLevelsParallel(joinedEntries, signal, voiceProfiles)
			: joinedEntries;
		const resolvedJob: AudioEncodeJob =
			resolvedEntries === job.entries && !hasEnhancedVoice
				? job
				: {
						...job,
						entries: resolvedEntries,
						voiceProfiles,
						cutsAlreadyJoined: hasEnhancedVoice || job.cutsAlreadyJoined
					};

		const cores = navigator.hardwareConcurrency || 4;
		const hasVoiceProcessing = resolvedEntries.some(
			(entry) =>
				Boolean(entry.voice) ||
				Boolean(entry.loudness) ||
				isNoiseReductionActive(entry.noiseReduction) ||
				entry.audioEqStages.some(isAudioEqStageActive) ||
				entry.audioEffects.length > 0
		);
		const bundledAac = await ensureAudioEncoder(resolvedJob.codec);
		const canSplit =
			resolvedJob.codec === 'aac' &&
			cores >= MIN_CORES_FOR_PARALLEL_SOUND &&
			(bundledAac || hasVoiceProcessing);
		const workerCount = Math.min(MAX_AUDIO_EXPORT_WORKERS, Math.max(2, Math.floor(cores / 2)));
		const ranges = canSplit
			? audioPacketRanges(resolvedEntries, resolvedJob.durationSeconds, workerCount, {
					minRangeSeconds: AUDIO_EXPORT_MIN_RANGE_SECONDS
				})
			: [];
		if (ranges.length < 2) {
			yield* encode(resolvedJob, signal);
			return;
		}
		const ending = new AbortController();
		const stop = signal ? AbortSignal.any([signal, ending.signal]) : ending.signal;
		const [first, ...later] = ranges.map((range) => encode({ ...resolvedJob, range }, stop));
		// Encoded AAC is ~24 KB/s, so later ranges finish in parallel and release as each is muxed.
		const waiting: Array<Promise<EncodedAudioPart[]> | null> = later.map(collect);
		for (const parts of waiting) parts?.catch(() => undefined);
		try {
			yield* first!;
			for (let i = 0; i < waiting.length; i++) {
				const parts = await waiting[i]!;
				waiting[i] = null;
				yield* parts;
			}
		} finally {
			ending.abort();
		}
	};
}

export async function workerRoot(
	projectId: string,
	dependencies: RenderExecutionDependencies
): Promise<FileSystemDirectoryHandle> {
	if (!dependencies.workerAvailable()) throw new Error('WORKER_UNAVAILABLE:worker-api');
	const workspaceRoot = await dependencies.workspaceRoot(projectId);
	if (!workspaceRoot) throw new Error('WORKER_UNAVAILABLE:workspace-root');
	return workspaceRoot;
}

export interface WorkerSegmentRunContext {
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

export function createWorkerSegmentRunContext(): WorkerSegmentRunContext {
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

export interface ResolvedExportWorkerPlan {
	plan: ExportExecutionPlan;
	capabilities: HardwareCapabilities;
	baseSettings: VideoSegmentSettings;
	workerSettings: (index: number) => VideoSegmentSettings;
	onTiming: (stats: SegmentTimingStats, totalSegments: number) => void;
}

export async function resolveExportWorkerPlan(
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
			copyOnly: true,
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
export function workerSegmentEncoder(
	workspaceRoot: FileSystemDirectoryHandle,
	dependencies: RenderExecutionDependencies,
	runContext: WorkerSegmentRunContext
): VideoSegmentEncoder {
	const openWorker = segmentWorkerOpener(workspaceRoot, dependencies);
	return async function* (job) {
		if (globalThis.document) await loadProjectBundledTextFonts(job.project);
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
		const root = await workerRoot(projectId, defaultRenderExecutionDependencies);
		return segmentWorkerOpener(root, {
			...defaultRenderExecutionDependencies,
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
	job: AudioEncodeJob,
	signal: AbortSignal
): Promise<AsyncGenerator<EncodedAudioPart> | null> {
	try {
		const root = await workerRoot(project.id, defaultRenderExecutionDependencies);
		return oneWorkerAudioEncoder(project, root, {
			...defaultRenderExecutionDependencies,
			media: () => [...media]
		})(job, signal);
	} catch {
		return null;
	}
}
