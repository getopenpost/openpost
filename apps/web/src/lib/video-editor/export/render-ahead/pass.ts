/**
 * Lazy-loaded render-ahead worker pass.
 *
 * Kept separate from `controller.svelte.ts` so opening the editor never pulls `mediabunny` or
 * the export compositor until idle render-ahead or the Export dialog actually runs.
 */
import { canEncodeVideo, getFirstEncodableVideoCodec, type VideoCodec } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { throwIfAborted } from '@openpost/editor-shared/abort';
import type { Project } from '../../project/types';
import { mixDurationSeconds } from '../../audio/bounded-audio-mixer';
import {
	describeEncoderConfig,
	supportedExportVideoCodecs,
	timelineMixEntries
} from '../../media/render-export';
import {
	encodeSegmentsInWorkers,
	segmentWorkerLimits,
	type OpenSegmentWorker,
	type SegmentWorkerLimits,
	type VideoSegment,
	type VideoSegmentJob,
	type VideoSegmentSettings
} from '../../media/render-segments';
import { prepareSplices } from '../../media/splice-job';
import { projectOutputDurationFrames } from '../../media/render-plan';
import { defaultAudioCodecFor, isVideoContainer, type VideoContainer } from '../container-formats';
import { planExport, referencedMedia } from '../export-plan';
import { outcomeSettings } from '../export-presets';
import { decoderConfigKey, probeInstantSources } from '../instant-sources';
import { renderVideoBitrate, type RenderQuality } from '../render-bitrate';
import { sourceOutcome } from '../source-export';
import { prepareExportPiecePlan } from './cached-export';
import { backgroundWorkerCount } from './environment-guard';
import { fingerprintAudioJob } from './fingerprint';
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

	const plan = await planExport(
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
	let renderedVideoPieces = 0;
	let skippedVideoPieces = 0;
	let renderedAudio = false;
	let skippedAudio = false;

	const execMod =
		!options.openVideoWorker || !options.encodeAudio
			? await import('../../media/render-execution')
			: null;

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
		const codec = (await canEncodeVideo(requestedCodec, {
			width: target.width,
			height: target.height,
			bitrate
		}).catch(() => false))
			? requestedCodec
			: await getFirstEncodableVideoCodec(supported, {
					width: target.width,
					height: target.height,
					bitrate
				}).catch(() => null);
		if (!codec) {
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
		const settings: VideoSegmentSettings = {
			format: target.format,
			codec,
			bitrate,
			width: target.width,
			height: target.height,
			startFrame: range.startFrame,
			burnSubtitles: subtitleMode === 'burn'
		};

		const splices = await prepareSplices({
			project,
			media,
			settings,
			quality: target.quality,
			totalFrames,
			describeEncoder: async () =>
				(await describeEncoderConfig(settings, fps, true))?.description ?? null,
			signal
		}).catch(() => null);
		throwIfAborted(signal, 'Render-ahead cancelled');

		const piecePlan = await prepareExportPiecePlan({
			project,
			media,
			settings: { ...settings, join: splices?.join },
			quality: target.quality,
			totalFrames,
			pieces: splices?.pieces
		});
		throwIfAborted(signal, 'Render-ahead cancelled');

		const readyFlags = await Promise.all(
			piecePlan.segments.map((segment, idx) =>
				store.hasVideoSegment(
					scope,
					project.id,
					piecePlan.hashes[idx]!,
					segment.splice ? undefined : piecePlan.encoderConfigKey
				)
			)
		);
		throwIfAborted(signal, 'Render-ahead cancelled');

		const missingOrigIndices: number[] = [];
		const missingSegments: VideoSegment[] = [];
		const missingCosts: number[] = [];
		for (let i = 0; i < piecePlan.segments.length; i++) {
			if (readyFlags[i]) {
				skippedVideoPieces += 1;
			} else {
				missingOrigIndices.push(i);
				missingSegments.push({ ...piecePlan.segments[i]!, index: missingSegments.length });
				missingCosts.push(piecePlan.workCosts[i]!);
			}
		}

		if (missingSegments.length > 0) {
			const openWorker = options.openVideoWorker
				? await options.openVideoWorker(project.id)
				: await execMod!.createRenderAheadSegmentWorkerOpener(project.id, media);
			if (openWorker) {
				const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
				// SAFETY: Chromium reports deviceMemory; elsewhere it is absent and only cores count.
				const { deviceMemory } = (globalThis.navigator ?? {}) as Navigator & {
					deviceMemory?: number;
				};
				const hasSplices = missingSegments.some((s) => s.splice !== undefined);
				const videos = media.filter((entry) => entry.mimeType.startsWith('video/'));
				const fullLimits = segmentWorkerLimits(cores, deviceMemory, hasSplices, {
					width: target.width,
					height: target.height,
					hardware: piecePlan.hardware,
					sourcePixels: Math.max(0, ...videos.map((entry) => entry.width * entry.height))
				});
				let limits: SegmentWorkerLimits;
				if (mode === 'dialog') {
					limits = fullLimits;
				} else {
					const bg = backgroundWorkerCount(cores, fullLimits.encoding);
					limits = { total: bg, encoding: bg };
				}

				const workerJob: VideoSegmentJob = {
					project,
					settings: { ...settings, join: splices?.join, deferJoin: true },
					totalFrames,
					pieces: splices?.pieces,
					planned: { segments: missingSegments, workCosts: missingCosts },
					media,
					signal,
					onProgress: () => undefined
				};

				for await (const encoded of encodeSegmentsInWorkers(workerJob, limits, openWorker)) {
					throwIfAborted(signal, 'Render-ahead cancelled');
					const origIndex = missingOrigIndices[encoded.index]!;
					const segment = piecePlan.segments[origIndex]!;
					const isRaw = !segment.splice || encoded.encodedFrames > 0;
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
							joinedIndex: isRaw ? undefined : origIndex,
							encoderConfigKey: isRaw ? decoderConfigKey(encoded.decoderConfig) : undefined
						})
						.catch(() => false);
					if (saved) {
						renderedVideoPieces += 1;
						options.onPieceSaved?.();
					}
				}
			}
		}
	}

	throwIfAborted(signal, 'Render-ahead cancelled');
	const mixEntries = timelineMixEntries(project, range.startFrame, range.endFrame);
	if (mixEntries.length > 0 && isVideoContainer(target.format)) {
		const audioCodec = defaultAudioCodecFor(target.format);
		const audioJob = {
			entries: mixEntries,
			durationSeconds: mixDurationSeconds(mixEntries),
			codec: audioCodec,
			bitrate: 192_000
		};
		const audioHash = await fingerprintAudioJob({ job: audioJob, media });
		if (await store.hasAudio(scope, project.id, audioHash)) {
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
						.writeAudio(scope, project.id, audioHash, parts)
						.catch(() => false);
					if (saved) {
						renderedAudio = true;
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
}
