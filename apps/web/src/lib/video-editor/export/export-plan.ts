/**
 * The export preflight the dialog, the render queue and agents share: probe the
 * sources, plan the path, and check this device's encoders for that plan.
 */

import { canEncodeAudio, canEncodeVideo, type AudioCodec, type VideoCodec } from 'mediabunny';
import { ensureAudioEncoder } from '../media/audio-encoders';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import type { MediaPreparationStatus } from '../media/pool.svelte';
import {
	assessExportPreflight,
	type ExportPreflightResult,
	type ExportPreflightSettings
} from '../media/export-preflight';
import {
	planInstantExport,
	type InstantPlan,
	type InstantPlanSettings,
	type InstantSourceInfo
} from './instant-plan';
import { probeInstantSources, type ProbedSourceInfo } from './instant-sources';
import { diagnoseSplices, type SpliceDiagnosis } from './splice-reasons';
import {
	audioContainerCodec,
	defaultAudioCodecFor,
	isVideoContainer,
	type AudioContainer
} from './container-formats';

/** Media items the timeline plays: the only sources instant export may copy from. */
export function referencedMedia(
	project: Project,
	media: readonly MediaMetadata[]
): MediaMetadata[] {
	const ids = new Set(
		(project.timeline?.items ?? [])
			.filter((item) => (item.type === 'video' || item.type === 'audio') && item.mediaId)
			.map((item) => item.mediaId!)
	);
	return media.filter((entry) => ids.has(entry.id));
}

/** Probe the referenced sources and plan the export path. */
export async function planExport(
	project: Project,
	settings: InstantPlanSettings,
	media: readonly MediaMetadata[],
	signal?: AbortSignal
): Promise<InstantPlan> {
	const sources = await probeInstantSources(referencedMedia(project, media), signal);
	return planInstantExport({ project, media, sources, settings });
}

/**
 * Plan an export for execution: check structural rules first and skip packet-index probing when
 * the timeline or output size already requires rendering regardless of source stream details.
 */
export async function planExportForRender(
	project: Project,
	settings: InstantPlanSettings,
	media: readonly MediaMetadata[],
	signal?: AbortSignal
): Promise<InstantPlan> {
	const structural = planInstantExport({
		project,
		media,
		sources: new Map<string, InstantSourceInfo>(),
		settings
	});
	if (structural.blockers.some((blocker) => blocker.code !== 'source-unread')) {
		return structural;
	}
	if (isVideoContainer(settings.format)) {
		const canvas = project.metadata;
		if (
			(settings.width !== undefined && settings.width !== canvas.width) ||
			(settings.height !== undefined && settings.height !== canvas.height)
		) {
			return structural;
		}
		const firstId = structural.parts[0]?.mediaId;
		const firstMedia = firstId ? media.find((entry) => entry.id === firstId) : undefined;
		if (
			firstMedia &&
			firstMedia.width > 0 &&
			firstMedia.height > 0 &&
			(canvas.width !== firstMedia.width || canvas.height !== firstMedia.height)
		) {
			return structural;
		}
	}
	return planExport(project, settings, media, signal);
}

/** The audio codec an export must encode, or `null` when it copies or writes no audio. */
export function audioCodecToEncode(
	format: ExportPreflightSettings['format'],
	plan: InstantPlan | undefined
): AudioCodec | null {
	if (plan && plan.kind !== 'render' && plan.audioPlan.mode !== 'encode') return null;
	if (isVideoContainer(format)) return defaultAudioCodecFor(format);
	if (format === 'mp3' || format === 'aac' || format === 'wav') {
		return audioContainerCodec(format satisfies AudioContainer);
	}
	return null;
}

const videoEncoderProbeCache = new Map<string, Promise<boolean>>();
const audioEncoderProbeCache = new Map<AudioCodec, Promise<boolean>>();

/** Cached WebCodecs video encoder check per codec and output resolution. */
export function probeVideoEncoder(
	codec: VideoCodec,
	size: { width: number; height: number }
): Promise<boolean> {
	const key = `${codec}:${size.width}x${size.height}`;
	let pending = videoEncoderProbeCache.get(key);
	if (!pending) {
		pending = canEncodeVideo(codec, size).catch(() => false);
		videoEncoderProbeCache.set(key, pending);
	}
	return pending;
}

/** Whether this browser can encode the export's audio. PCM needs no encoder. */
export function probeAudioEncoder(codec: AudioCodec | null): Promise<boolean> {
	if (!codec || codec.startsWith('pcm-')) return Promise.resolve(true);
	let pending = audioEncoderProbeCache.get(codec);
	if (!pending) {
		pending = ensureAudioEncoder(codec)
			.catch(() => undefined)
			.then(() => canEncodeAudio(codec).catch(() => false));
		audioEncoderProbeCache.set(codec, pending);
	}
	return pending;
}

export interface PreflightExportOptions {
	media: readonly MediaMetadata[];
	mediaStatuses: Readonly<Record<string, MediaPreparationStatus | undefined>>;
	hasRenderableBackground?: boolean;
	signal?: AbortSignal;
	probeVideoCodec?: (
		codec: VideoCodec,
		size: { width: number; height: number }
	) => Promise<boolean>;
	probeAudio?: (codec: AudioCodec | null) => Promise<boolean>;
}

export interface PreflightExportResult extends ExportPreflightResult {
	plan: InstantPlan;
	/** Coded-picture retention diagnosis for rendered video exports. */
	splice?: SpliceDiagnosis;
}

/** One call for agents and tools: the same plan and checks the export dialog shows. */
export async function preflightExport(
	project: Project,
	settings: ExportPreflightSettings,
	options: PreflightExportOptions
): Promise<PreflightExportResult> {
	const sources: Map<string, ProbedSourceInfo> = await probeInstantSources(
		referencedMedia(project, options.media),
		options.signal
	);
	const plan = planInstantExport({
		project,
		media: options.media,
		sources,
		settings: {
			format: settings.format,
			codec: settings.codec,
			width: settings.width,
			height: settings.height,
			range: settings.range,
			subtitleMode: settings.subtitleMode,
			cuts: settings.cuts
		}
	});
	const codec = settings.codec ?? (settings.format === 'webm' ? 'vp9' : 'avc');
	const splice =
		isVideoContainer(settings.format) && plan.kind === 'render'
			? diagnoseSplices({
					project,
					media: options.media,
					sources,
					settings: {
						format: settings.format,
						codec,
						quality: settings.quality,
						width: settings.width,
						height: settings.height,
						burnSubtitles: settings.subtitleMode === 'burn',
						startFrame: plan.startFrame,
						totalFrames: Math.max(0, plan.endFrame - plan.startFrame)
					}
				})
			: undefined;
	const [codecSupported, audioEncoderSupported] = await Promise.all([
		isVideoContainer(settings.format) && plan.kind === 'render'
			? (options.probeVideoCodec ?? probeVideoEncoder)(codec, {
					width: settings.width,
					height: settings.height
				})
			: Promise.resolve(true),
		(options.probeAudio ?? probeAudioEncoder)(audioCodecToEncode(settings.format, plan))
	]);
	const timeline = project.timeline;
	return {
		...assessExportPreflight({
			settings,
			fps: project.metadata.fps,
			projectWidth: project.metadata.width,
			projectHeight: project.metadata.height,
			items: timeline?.items ?? [],
			tracks: timeline?.tracks ?? [],
			transitions: timeline?.transitions ?? [],
			codecSupported,
			audioEncoderSupported,
			mediaStatuses: options.mediaStatuses,
			media: options.media,
			hasRenderableBackground: options.hasRenderableBackground,
			workerAvailable: typeof Worker !== 'undefined',
			streamingOutputAvailable: Boolean(globalThis.navigator?.storage?.getDirectory),
			plan
		}),
		plan,
		splice
	};
}
