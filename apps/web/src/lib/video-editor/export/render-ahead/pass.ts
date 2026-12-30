/**
 * Lazy-loaded render-ahead worker pass.
 *
 * Kept separate from `controller.svelte.ts` so opening the editor never pulls `mediabunny` or
 * the export compositor until idle render-ahead or the Export dialog actually runs.
 */
import type { VideoCodec } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { throwIfAborted } from '@openpost/editor-shared/abort';
import type { Project } from '../../project/types';
import { mixDurationSeconds } from '../../audio/bounded-audio-mixer';
import { resolveSegmentEncoder } from '../../media/direct-video-encoder';
import {
	applyExecutionPlanToSettings,
	chooseExportExecutionPlan,
	inferCompositionBeforeProbe,
	inspectProjectEffects,
	measureGpuDrawMs,
	probeHardwareCapabilitiesInBackground,
	type ExportExecutionPlan
} from '../../media/hardware-export-probe';
import {
	describeEncoder,
	supportedExportVideoCodecs,
	timelineMixEntries
} from '../../media/render-export';
import {
	encodeSegmentsInWorkers,
	segmentWorkerLimits,
	type EncodedVideoSegment,
	type OpenSegmentWorker,
	type SegmentWorkerLimits,
	type VideoSegment,
	type VideoSegmentJob,
	type VideoSegmentSettings
} from '../../media/render-segments';
import { openRenderExportWorker, scheduleWarmExportRelease } from '../../media/export-warmup';
import { prepareDamageJob, type DamageJob } from '../../media/damage-job';
import { prepareSplices } from '../../media/splice-job';
import { projectOutputDurationFrames } from '../../media/render-plan';
import { defaultAudioCodecFor, isVideoContainer, type VideoContainer } from '../container-formats';
import { planExportForRender, referencedMedia } from '../export-plan';
import { outcomeSettings } from '../export-presets';
import { decoderConfigKey, probeInstantSources } from '../instant-sources';
import { renderVideoBitrate, type RenderQuality } from '../render-bitrate';
import { sourceOutcome } from '../source-export';
import { prepareExportPiecePlan } from './cached-export';
import { backgroundWorkerCount } from './environment-guard';
import { fingerprintAudioJob } from './fingerprint';
import {
	renderAheadTargetKey,
	type ActiveRenderAheadHandoff,
	type ClaimedInFlightPieces,
	type RenderAheadProgressSnapshot
} from './handoff-types';
import { readLastExportSettings, resolveRememberedResolution } from './last-export-settings';
import { renderAheadStore, type RenderAheadPieceStore } from './piece-store';
import { renderAheadScopeForWorkspace } from './version';

export interface RenderAheadTarget {
	project: Project;
	media: readonly MediaMetadata[];
	workspaceId?: string;
	format: VideoContainer;
	codec?: VideoCodec;
	quality: RenderQuality;
	width: number;
	height: number;
	range: { startFrame: number; endFrame: number };
	subtitleMode: 'none' | 'burn' | 'sidecar' | 'embedded';
}

export interface RenderAheadPassOptions {
	target: RenderAheadTarget;
	mode: 'idle' | 'dialog';
	signal: AbortSignal;
	/** Optional overrides for tests. */
	store?: RenderAheadPieceStore;
	openVideoWorker?: (projectId: string) => Promise<OpenSegmentWorker | null>;
	encodeAudio?: (
		project: Project,
		projectId: string,
		job: import('../../media/export-audio').AudioEncodeJob,
		signal: AbortSignal
	) => AsyncGenerator<import('../../media/export-audio').EncodedAudioPart>;
	onPieceSaved?: () => void;
	/** Called with live readiness counts after planning and after every saved piece (avoids re-planning). */
	onProgress?: (snapshot: RenderAheadProgressSnapshot) => void;
	/** Register an in-flight handoff controller so a matching Export takes over running pieces. */
	registerHandoff?: (handoff: ActiveRenderAheadHandoff | null) => void;
	/** Abort callback provided by the controller so Export can stop draining workers on cancel. */
	abortPass?: () => void;
}

export interface RenderAheadPassResult {
	renderedVideoPieces: number;
	skippedVideoPieces: number;
	renderedAudio: boolean;
	skippedAudio: boolean;
}

/** Resolve the export settings idle render-ahead should prepare: last used, else the default. */
export async function resolveDefaultRenderAheadTarget(
	project: Project,
	media: readonly MediaMetadata[],
	workspaceId: string | undefined,
	signal: AbortSignal
): Promise<RenderAheadTarget | null> {
	const totalFrames = projectOutputDurationFrames(project);
	if (totalFrames <= 0 || !project.timeline?.items?.length) return null;
	const range = { startFrame: 0, endFrame: totalFrames };
	const canvas = { width: project.metadata.width, height: project.metadata.height };
	const hasCaptions = (project.timeline?.items ?? []).some(
		(item) =>
			item.type === 'subtitle' &&
			!item.disabled &&
			item.from < range.endFrame &&
			item.from + item.durationInFrames > range.startFrame
	);

	const remembered = readLastExportSettings(project.id);
	if (remembered) {
		const size = resolveRememberedResolution(remembered.resolution, canvas);
		return {
			project,
			media,
			workspaceId,
			format: remembered.format,
			codec: remembered.codec,
			quality: remembered.quality,
			width: size.width,
			height: size.height,
			range,
			subtitleMode: hasCaptions ? remembered.subtitleMode : 'none'
		};
	}

	const sources = await probeInstantSources(referencedMedia(project, media), signal).catch(
		() => new Map()
	);
	throwIfAborted(signal, 'Render-ahead cancelled');
	const src = sourceOutcome({ project, media, sources, range, hasCaptions });
	const preset = outcomeSettings(src ? 'source' : 'recommended', {
		width: canvas.width,
		height: canvas.height,
		source: src
	});
	const size = resolveRememberedResolution(preset.resolution, canvas);
	return {
		project,
		media,
		workspaceId,
		format: preset.format,
		codec: preset.codec,
		quality: preset.quality,
		width: size.width,
		height: size.height,
		range,
		subtitleMode: hasCaptions ? 'burn' : 'none'
	};
}

/**
 * Render missing video pieces (and then audio) for `target` into the OPFS piece store.
 * Aborting `signal` terminates active workers immediately (within one frame's work).
 */
export async function runRenderAheadPass(
	options: RenderAheadPassOptions
): Promise<RenderAheadPassResult> {
	const { target, mode, signal } = options;
	const store = options.store ?? renderAheadStore;
	const scope = renderAheadScopeForWorkspace(target.workspaceId);
	throwIfAborted(signal, 'Render-ahead cancelled');

	const { project, media, range } = target;
	const totalFrames = Math.max(0, range.endFrame - range.startFrame);
	if (totalFrames <= 0 || !project.timeline?.items?.length) {
		return {
			renderedVideoPieces: 0,
			skippedVideoPieces: 0,
			renderedAudio: false,
			skippedAudio: true
		};
	}

	const plan = await planExportForRender(
		project,
		{
			format: target.format,
			codec: target.codec,
			width: target.width,
			height: target.height,
			range,
			subtitleMode: target.subtitleMode
		},
		media,
		signal
	);
	throwIfAborted(signal, 'Render-ahead cancelled');
	if (plan.kind === 'instant') {
		return {
			renderedVideoPieces: 0,
			skippedVideoPieces: 0,
			renderedAudio: false,
			skippedAudio: true
		};
	}

	const fps = project.metadata.fps;
	const targetKey = renderAheadTargetKey({
		projectId: project.id,
		workspaceId: target.workspaceId,
		format: target.format,
		codec: target.codec,
		quality: target.quality,
		width: target.width,
		height: target.height,
		range,
		subtitleMode: target.subtitleMode
	});
	const runId = crypto.randomUUID();
	let renderedVideoPieces = 0;
	let skippedVideoPieces = 0;
	let renderedAudio = false;
	let skippedAudio = false;
	let handedOff = false;

	const execMod =
		!options.openVideoWorker || !options.encodeAudio
			? await import('../../media/render-workers')
			: null;

	const mixEntries = timelineMixEntries(project, range.startFrame, range.endFrame);
	const hasAudioMix = mixEntries.length > 0 && isVideoContainer(target.format);
	const audioJob = hasAudioMix
		? {
				entries: mixEntries,
				durationSeconds: mixDurationSeconds(mixEntries),
				codec: defaultAudioCodecFor(target.format),
				bitrate: 192_000
			}
		: null;
	const audioHash = audioJob ? await fingerprintAudioJob({ job: audioJob, media }) : null;
	let audioReady = !audioJob || (await store.hasAudio(scope, project.id, audioHash!));
	throwIfAborted(signal, 'Render-ahead cancelled');

	let totalPieces = 0;
	let readyPieces = 0;
	let readyFrames = 0;
	const emitProgress = (): void => {
		options.onProgress?.({
			targetKey,
			totalPieces,
			readyPieces,
			totalFrames,
			readyFrames,
			audioReady
		});
	};

	try {
		if (plan.kind === 'render') {
			const bitrate = renderVideoBitrate({
				quality: target.quality,
				width: target.width,
				height: target.height,
				startFrame: range.startFrame,
				endFrame: range.endFrame,
				items: project.timeline?.items ?? [],
				media
			});
			const requestedCodec = target.codec ?? (target.format === 'webm' ? 'vp9' : 'avc');
			const supported = supportedExportVideoCodecs(target.format);
			const resolved = await resolveSegmentEncoder(requestedCodec, supported, {
				width: target.width,
				height: target.height,
				bitrate,
				fps
			}).catch(() => null);
			if (!resolved) {
				return {
					renderedVideoPieces: 0,
					skippedVideoPieces: 0,
					renderedAudio: false,
					skippedAudio: true
				};
			}
			throwIfAborted(signal, 'Render-ahead cancelled');

			const subtitleMode =
				target.subtitleMode === 'embedded' && target.format !== 'webm' && target.format !== 'mkv'
					? 'burn'
					: target.subtitleMode;
			const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
			// SAFETY: Chromium reports deviceMemory; elsewhere it is absent and only cores count.
			const { deviceMemory } = (globalThis.navigator ?? {}) as Navigator & {
				deviceMemory?: number;
			};
			const videos = media.filter((entry) => entry.mimeType.startsWith('video/'));
			const largestVideo = videos.reduce<(typeof videos)[number] | null>(
				(best, entry) =>
					!best || entry.width * entry.height > best.width * best.height ? entry : best,
				null
			);
			const sourcePixels = largestVideo ? largestVideo.width * largestVideo.height : 0;

			// Run the empirical hardware probe off-thread while idle or dialog-boosting so the
			// first real export avoids startup latency and preparing matches Export's encoder path.
			const probedCaps = resolved.hardware
				? await probeHardwareCapabilitiesInBackground(
						{
							codec: resolved.codec,
							width: target.width,
							height: target.height,
							bitrate,
							fps,
							cores,
							memoryGb: deviceMemory
						},
						{ signal, createWorker: openRenderExportWorker }
					).catch(() => null)
				: null;
			throwIfAborted(signal, 'Render-ahead cancelled');

			let settings: VideoSegmentSettings = {
				format: target.format,
				codec: resolved.codec,
				bitrate,
				width: target.width,
				height: target.height,
				startFrame: range.startFrame,
				burnSubtitles: subtitleMode === 'burn',
				quality: target.quality,
				encoderConfig:
					(probedCaps
						? probedCaps.hwSupported
							? probedCaps.hwConfig
							: probedCaps.swConfig
						: null) ??
					resolved.encoderConfig ??
					undefined,
				hardwareEncode: probedCaps ? probedCaps.hwSupported : resolved.hardware
			};

			let described: Promise<Uint8Array | null> | null = null;
			const describe = (): Promise<Uint8Array | null> =>
				(described ??= describeEncoder(settings, fps));
			const splices = await prepareSplices({
				project,
				media,
				settings,
				quality: target.quality,
				totalFrames,
				describeEncoder: describe,
				signal
			}).catch(() => null);
			throwIfAborted(signal, 'Render-ahead cancelled');

			const hasSplices = splices?.pieces.some((piece) => piece.splice !== undefined) ?? false;
			const effects = inspectProjectEffects(project, target.width, target.height);
			let hwPlan: ExportExecutionPlan | null = null;
			if (probedCaps) {
				const needsGpuDrawProbe =
					probedCaps.hwSupported &&
					target.width % 2 === 0 &&
					target.height % 2 === 0 &&
					!hasSplices &&
					!effects.hasPlanarEffects &&
					!effects.hasCanvasOnlyEffects;
				const gpuDrawMs = needsGpuDrawProbe
					? measureGpuDrawMs(
							largestVideo?.width ?? target.width,
							largestVideo?.height ?? target.height,
							target.width,
							target.height
						)
					: 0;
				hwPlan = chooseExportExecutionPlan(probedCaps, {
					codec: resolved.codec,
					width: target.width,
					height: target.height,
					fps,
					bitrate,
					totalFrames,
					cores,
					memoryGb: deviceMemory,
					sourcePixels,
					gpuDrawMs,
					hasSplices,
					hasPlanarEffects: effects.hasPlanarEffects,
					hasCanvasOnlyEffects: effects.hasCanvasOnlyEffects
				});
				settings = applyExecutionPlanToSettings(settings, hwPlan);
			} else {
				settings = {
					...settings,
					composition: inferCompositionBeforeProbe({
						hardwareEncode: settings.hardwareEncode === true,
						width: target.width,
						height: target.height,
						hasSplices,
						hasPlanarEffects: effects.hasPlanarEffects,
						hasCanvasOnlyEffects: effects.hasCanvasOnlyEffects
					})
				};
			}

			const plannedJob: DamageJob | null = await prepareDamageJob({
				project,
				media,
				settings,
				quality: target.quality,
				totalFrames,
				existing: splices,
				describeEncoder: describe
			}).catch(() => splices);
			throwIfAborted(signal, 'Render-ahead cancelled');

			const piecePlan = await prepareExportPiecePlan({
				project,
				media,
				settings: {
					...settings,
					join: plannedJob?.join,
					partialInput: plannedJob?.partialInput
				},
				quality: target.quality,
				totalFrames,
				pieces: plannedJob?.pieces,
				encoderDescription: hwPlan?.hwWorkers ? hwPlan.hwDescription : undefined
			});
			throwIfAborted(signal, 'Render-ahead cancelled');

			const readyFlags = await Promise.all(
				piecePlan.segments.map((segment, idx) =>
					store.hasVideoSegment(
						scope,
						project.id,
						piecePlan.hashes[idx]!,
						segment.splice || segment.damage ? undefined : piecePlan.encoderConfigKey
					)
				)
			);
			throwIfAborted(signal, 'Render-ahead cancelled');

			totalPieces = piecePlan.segments.length;
			const missingOrigIndices: number[] = [];
			const missingSegments: VideoSegment[] = [];
			const missingCosts: number[] = [];
			for (let i = 0; i < piecePlan.segments.length; i++) {
				if (readyFlags[i]) {
					skippedVideoPieces += 1;
					readyPieces += 1;
					readyFrames += piecePlan.segments[i]!.frameCount;
				} else {
					missingOrigIndices.push(i);
					missingSegments.push({
						...piecePlan.segments[i]!,
						index: missingSegments.length,
						joinIndex: piecePlan.joinNumbers[i]!
					});
					missingCosts.push(piecePlan.workCosts[i]!);
				}
			}
			emitProgress();

			if (missingSegments.length === 0) {
				// Nothing left to render: release any idle warm workers immediately.
				if (mode === 'dialog') scheduleWarmExportRelease(0);
			} else {
				const openWorker = options.openVideoWorker
					? await options.openVideoWorker(project.id)
					: await execMod!.createRenderAheadSegmentWorkerOpener(project.id, media);
				if (openWorker) {
					const hasMissingSplices = missingSegments.some((s) => s.splice !== undefined);
					const fullLimits = segmentWorkerLimits(cores, deviceMemory, hasMissingSplices, {
						width: target.width,
						height: target.height,
						hardware: piecePlan.hardware,
						sourcePixels
					});
					// Preparing uses at most one hardware encoder session so preview decoding on the
					// same chip stays responsive.
					let limits: SegmentWorkerLimits;
					if (piecePlan.hardware) {
						const total =
							mode === 'dialog' && hasMissingSplices ? Math.max(1, fullLimits.total) : 1;
						limits = { total, encoding: 1, hwEncoding: 1 };
					} else if (mode === 'dialog') {
						limits = fullLimits;
					} else {
						const bg = backgroundWorkerCount(cores, fullLimits.encoding);
						limits = { total: bg, encoding: bg };
					}

					const stopDispatch = new AbortController();
					const inFlightByOrigIndex = new Map<
						number,
						{
							hash: string;
							deferred: ReturnType<typeof Promise.withResolvers<EncodedVideoSegment | null>>;
						}
					>();
					const abortPass = () => {
						options.abortPass?.();
					};

					const handoff: ActiveRenderAheadHandoff = {
						scope,
						projectId: project.id,
						claimInFlight: (wanted): ClaimedInFlightPieces | null => {
							if (wanted.scope !== scope || wanted.projectId !== project.id) return null;
							if (
								wanted.encoderConfigKey &&
								piecePlan.encoderConfigKey &&
								wanted.encoderConfigKey !== piecePlan.encoderConfigKey
							) {
								return null;
							}
							const claimed = new Map<string, Promise<EncodedVideoSegment | null>>();
							for (const entry of inFlightByOrigIndex.values()) {
								if (wanted.hashes.has(entry.hash)) {
									claimed.set(entry.hash, entry.deferred.promise);
								}
							}
							if (claimed.size === 0) return null;
							handedOff = true;
							stopDispatch.abort();
							return {
								pieces: claimed,
								drainingWorkers: inFlightByOrigIndex.size,
								abortDraining: abortPass
							};
						},
						abort: abortPass
					};
					options.registerHandoff?.(handoff);

					const workerSettings = piecePlan.hardware
						? (index: number): VideoSegmentSettings =>
								index === 0
									? {
											...settings,
											join: plannedJob?.join,
											partialInput: plannedJob?.partialInput,
											deferJoin: true
										}
									: {
											...settings,
											join: plannedJob?.join,
											partialInput: plannedJob?.partialInput,
											deferJoin: true,
											hardwareEncode: false,
											acceleration: 'prefer-software',
											composition: 'memory',
											decoderHardwareAcceleration: 'no-preference',
											maxInFlight: 4,
											encoderConfig: hwPlan?.swConfig ?? settings.encoderConfig
										}
						: undefined;

					const workerJob: VideoSegmentJob = {
						project,
						settings: {
							...settings,
							join: plannedJob?.join,
							partialInput: plannedJob?.partialInput,
							deferJoin: true
						},
						totalFrames,
						pieces: plannedJob?.pieces,
						planned: { segments: missingSegments, workCosts: missingCosts },
						workerSettings,
						media,
						signal,
						stopDispatchSignal: stopDispatch.signal,
						onSegmentDispatched: (seg) => {
							const origIndex = missingOrigIndices[seg.index]!;
							const hash = piecePlan.hashes[origIndex]!;
							inFlightByOrigIndex.set(origIndex, {
								hash,
								deferred: Promise.withResolvers<EncodedVideoSegment | null>()
							});
						},
						onSegmentFinished: (encoded) => {
							const origIndex = missingOrigIndices[encoded.index]!;
							const entry = inFlightByOrigIndex.get(origIndex);
							if (entry) {
								inFlightByOrigIndex.delete(origIndex);
								entry.deferred.resolve({ ...encoded, index: origIndex });
							}
						},
						onProgress: () => undefined
					};

					try {
						for await (const encoded of encodeSegmentsInWorkers(workerJob, limits, openWorker)) {
							throwIfAborted(signal, 'Render-ahead cancelled');
							const origIndex = missingOrigIndices[encoded.index]!;
							const segment = piecePlan.segments[origIndex]!;
							const isRaw = !encoded.joined && (!segment.splice || encoded.encodedFrames > 0);
							if (handedOff) {
								// Export owns persisting handed-off pieces; just let draining finish.
								continue;
							}
							const saved = await store
								.writeVideoSegment({
									scope,
									projectId: project.id,
									hash: piecePlan.hashes[origIndex]!,
									segment: { ...encoded, index: origIndex },
									firstFrame: segment.firstFrame,
									frameCount: segment.frameCount,
									fps,
									raw: isRaw,
									kind: segment.splice && encoded.encodedFrames === 0 ? 'splice' : 'encode',
									joinedIndex: isRaw ? undefined : piecePlan.joinNumbers[origIndex]!,
									encoderConfigKey: isRaw ? decoderConfigKey(encoded.decoderConfig) : undefined,
									hardware: piecePlan.hardware,
									runId
								})
								.catch(() => false);
							if (saved) {
								renderedVideoPieces += 1;
								readyPieces += 1;
								readyFrames += segment.frameCount;
								emitProgress();
								options.onPieceSaved?.();
							} else {
								// Budget exhausted or write queue saturated for this run: stop rendering more pieces.
								stopDispatch.abort();
								break;
							}
						}
					} finally {
						options.registerHandoff?.(null);
						for (const entry of inFlightByOrigIndex.values()) {
							entry.deferred.resolve(null);
						}
						inFlightByOrigIndex.clear();
					}
				}
			}
		} else {
			readyFrames = totalFrames;
			emitProgress();
		}

		if (handedOff) {
			return { renderedVideoPieces, skippedVideoPieces, renderedAudio, skippedAudio };
		}

		throwIfAborted(signal, 'Render-ahead cancelled');
		if (audioJob && audioHash) {
			if (audioReady) {
				skippedAudio = true;
			} else {
				const audioGen = options.encodeAudio
					? options.encodeAudio(project, project.id, audioJob, signal)
					: await execMod!.createRenderAheadAudioStream(project, media, audioJob, signal);
				if (audioGen) {
					const parts: Array<{
						decoderConfig?: AudioDecoderConfig;
						packets: Array<{ data: Uint8Array<ArrayBuffer>; timestamp: number; duration: number }>;
					}> = [];
					for await (const part of audioGen) {
						throwIfAborted(signal, 'Render-ahead cancelled');
						parts.push({
							decoderConfig: part.decoderConfig,
							packets: part.packets.map((pkt) => ({
								data: pkt.data.slice(),
								timestamp: pkt.timestamp,
								duration: pkt.duration
							}))
						});
					}
					if (!signal.aborted && parts.length > 0) {
						const saved = await store
							.writeAudio(scope, project.id, audioHash, parts, runId)
							.catch(() => false);
						if (saved) {
							renderedAudio = true;
							audioReady = true;
							emitProgress();
							options.onPieceSaved?.();
						}
					}
				}
			}
		} else {
			skippedAudio = true;
		}

		await store.flush();
		return { renderedVideoPieces, skippedVideoPieces, renderedAudio, skippedAudio };
	} finally {
		store.endWriteRun(runId);
	}
}
