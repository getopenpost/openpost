/** Pure export readiness checks shared by the dialog and render queue. */

import type { VideoCodec } from 'mediabunny';
import type { Project, TimelineItem, TimelineTrack, TimelineTransition } from '../project/types';
import { effectiveMediaTracks } from '../timeline/utils/track-groups';
import type { MediaPreparationStatus } from './pool.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { InstantPlan, InstantPlanKind } from '../export/instant-plan';
import { renderVideoBitrate } from '../export/render-bitrate';
import { findAudioTail } from '../timeline/audio-tail';

export type ExportPreflightSeverity = 'ok' | 'info' | 'warning' | 'error';
export type ExportPreflightCheckId =
	| 'empty-range'
	| 'export-range-ready'
	| 'no-renderable-content'
	| 'no-audible-content'
	| 'missing-media'
	| 'media-ready'
	| 'video-codec-checking'
	| 'video-codec-supported'
	| 'video-codec-unavailable'
	| 'video-codec-fallback'
	| 'image-encode-unavailable'
	| 'image-encode-checking'
	| 'subtitle-burn-fallback'
	| 'instant-checking'
	| 'instant-export'
	| 'instant-video'
	| 'audio-encoder-checking'
	| 'audio-encoder-unavailable'
	| 'worker-render'
	| 'worker-unavailable-fallback'
	| 'worker-animated-image-fallback'
	| 'worker-audio-context-fallback'
	| 'main-thread-render'
	| 'long-render'
	| 'output-too-large'
	| 'audio-past-picture';

export interface ExportPreflightCheck {
	id: ExportPreflightCheckId;
	severity: ExportPreflightSeverity;
	count?: number;
	frames?: number;
	seconds?: number;
	minutes?: number;
	sizeBytes?: number;
	fromCodec?: string;
	toCodec?: string;
	/** `audio-past-picture`: the picture ends at `pictureEnd`, audio plays to `audioEnd` (frames). */
	pictureEnd?: number;
	audioEnd?: number;
}

export interface ExportPreflightSettings {
	format:
		| 'webm'
		| 'mp4'
		| 'mov'
		| 'mkv'
		| 'mp3'
		| 'aac'
		| 'wav'
		| 'png-sequence'
		| 'jpeg-sequence'
		| 'webp-sequence';
	codec?: VideoCodec;
	quality: 'draft' | 'standard' | 'high';
	width: number;
	height: number;
	subtitleMode: 'none' | 'burn' | 'sidecar' | 'embedded';
	range?: { startFrame: number; endFrame: number };
	jpegQuality?: number;
	/** `fast` lets instant export start a cut at the previous keyframe. */
	cuts?: 'exact' | 'fast';
}

export interface ExportPreflightInput {
	settings: ExportPreflightSettings;
	fps: number;
	projectWidth?: number;
	projectHeight?: number;
	items: readonly TimelineItem[];
	tracks: readonly TimelineTrack[];
	transitions?: readonly TimelineTransition[];
	codecSupported: boolean | undefined;
	/** Whether the audio the export must encode can be encoded here; `undefined` while probing. */
	audioEncoderSupported?: boolean | undefined;
	webpSupported?: boolean | undefined;
	mediaStatuses: Readonly<Record<string, MediaPreparationStatus | undefined>>;
	media?: readonly MediaMetadata[];
	hasRenderableBackground?: boolean;
	workerAvailable?: boolean;
	offlineAudioContextAvailable?: boolean;
	/** Set when the dialog auto-switched codecs so the switch is announced, never silent. */
	codecFallback?: { from: VideoCodec; to: VideoCodec };
	/** The instant export plan for these settings; `undefined` while sources are probed. */
	plan?: InstantPlan;
	/** Output streams to browser storage, so instant exports have no in-memory size limit. */
	streamingOutputAvailable?: boolean;
}

export interface ExportPreflightRange {
	startFrame: number;
	endFrame: number;
	frameCount: number;
}

export interface ExportPreflightResult {
	canExport: boolean;
	pending: boolean;
	checks: ExportPreflightCheck[];
	range: ExportPreflightRange;
	/** Which export path the plan takes: copy everything, copy video only, or render. */
	exportPath: InstantPlanKind;
	/** Where the export runs. Instant paths copy on the main thread; packet copy is I/O-bound. */
	predictedRenderPath: 'worker' | 'main-thread';
	estimatedDurationSeconds: number;
	estimatedFileSizeBytes: number;
	/** The plan the export executes, so the dialog and the renderer cannot disagree. */
	plan?: InstantPlan;
}

const AUDIO_BITRATE = 192_000;
const WAV_BITRATE = 48_000 * 2 * 16;
const IN_MEMORY_OUTPUT_LIMIT = 2 * 1024 ** 3;
const LONG_RENDER_SECONDS = 30 * 60;

function isAudioFormat(format: ExportPreflightSettings['format']): boolean {
	return format === 'mp3' || format === 'aac' || format === 'wav';
}

function isImageSequenceFormat(format: ExportPreflightSettings['format']): boolean {
	return format === 'png-sequence' || format === 'jpeg-sequence' || format === 'webp-sequence';
}

function projectEnd(items: readonly TimelineItem[]): number {
	return items.reduce((maximum, item) => Math.max(maximum, item.from + item.durationInFrames), 0);
}

function resolveRange(
	items: readonly TimelineItem[],
	range: ExportPreflightSettings['range']
): ExportPreflightRange {
	const startFrame = Math.max(0, Math.floor(range?.startFrame ?? 0));
	const endFrame = Math.max(0, Math.floor(range?.endFrame ?? projectEnd(items)));
	return {
		startFrame,
		endFrame,
		frameCount: Math.max(0, endFrame - startFrame)
	};
}

function overlapsRange(item: TimelineItem, range: ExportPreflightRange): boolean {
	return item.from < range.endFrame && range.startFrame < item.from + item.durationInFrames;
}

function activeTrackIds(tracks: readonly TimelineTrack[]): Set<string> {
	const solo = tracks.filter((track) => track.solo);
	return new Set((solo.length > 0 ? solo : tracks).map((track) => track.id));
}

function visibleItems(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	range: ExportPreflightRange
): TimelineItem[] {
	const resolvedTracks = effectiveMediaTracks(tracks);
	const byId = new Map(resolvedTracks.map((track) => [track.id, track]));
	const activeIds = activeTrackIds(resolvedTracks);
	return items.filter((item) => {
		const track = byId.get(item.trackId);
		return Boolean(track && activeIds.has(track.id) && track.visible && overlapsRange(item, range));
	});
}

function hasRenderableContent(items: readonly TimelineItem[]): boolean {
	return items.some((item) => item.type !== 'adjustment');
}

function hasAudibleContent(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[]
): boolean {
	const byId = new Map(effectiveMediaTracks(tracks).map((track) => [track.id, track]));
	return items.some((item) => {
		if (item.type !== 'audio' && item.type !== 'video') return false;
		const track = byId.get(item.trackId);
		return Boolean(track && !track.muted && (track.volume ?? 1) > 0 && (item.volume ?? 1) > 0);
	});
}

function hasAnimatedImageContent(
	items: readonly TimelineItem[],
	media: readonly MediaMetadata[] | undefined
): boolean {
	if (!media || media.length === 0) return false;
	const animatedIds = new Set(
		media.filter((entry) => (entry.animationFrameCount ?? 0) > 1).map((entry) => entry.id)
	);
	if (animatedIds.size === 0) return false;
	return items.some(
		(item) => item.type === 'image' && item.mediaId !== undefined && animatedIds.has(item.mediaId)
	);
}

function needsSourceMedia(item: TimelineItem): boolean {
	return (
		item.type === 'video' ||
		item.type === 'audio' ||
		item.type === 'image' ||
		item.type === 'lottie'
	);
}

function referencedMediaIds(items: readonly TimelineItem[]): Set<string> {
	return new Set(
		items
			.filter((item) => needsSourceMedia(item) && Boolean(item.mediaId))
			.flatMap((item) => (item.mediaId ? [item.mediaId] : []))
	);
}

function estimateFileSize(
	settings: ExportPreflightSettings,
	durationSeconds: number,
	audible: boolean,
	videoBitrate: number,
	frameCount?: number
): number {
	if (isImageSequenceFormat(settings.format)) {
		const count = frameCount ?? Math.max(0, Math.round(durationSeconds * 30));
		const perPixel =
			settings.format === 'png-sequence' ? 0.55 : settings.format === 'webp-sequence' ? 0.28 : 0.18;
		return Math.ceil(settings.width * settings.height * perPixel * count);
	}
	let bitsPerSecond: number;
	if (settings.format === 'wav') bitsPerSecond = WAV_BITRATE;
	else if (isAudioFormat(settings.format)) bitsPerSecond = AUDIO_BITRATE;
	else bitsPerSecond = videoBitrate + (audible ? AUDIO_BITRATE : 0);
	return Math.ceil((bitsPerSecond * durationSeconds) / 8);
}

export function assessExportPreflight(input: ExportPreflightInput): ExportPreflightResult {
	const checks: ExportPreflightCheck[] = [];
	const range = resolveRange(input.items, input.settings.range);
	const estimatedDurationSeconds = range.frameCount / Math.max(1, input.fps);
	const activeItems = visibleItems(input.items, input.tracks, range);
	const audioFormat = isAudioFormat(input.settings.format);
	const audible = hasAudibleContent(activeItems, input.tracks);
	const plan = isImageSequenceFormat(input.settings.format) ? undefined : input.plan;
	const instant = plan !== undefined && plan.kind !== 'render';
	const videoCopied = instant && !audioFormat;

	if (range.frameCount === 0) {
		checks.push({ id: 'empty-range', severity: 'error' });
	} else {
		checks.push({
			id: 'export-range-ready',
			severity: 'ok',
			frames: range.frameCount,
			seconds: estimatedDurationSeconds
		});
	}

	if (
		!audioFormat &&
		range.frameCount > 0 &&
		!input.hasRenderableBackground &&
		!hasRenderableContent(activeItems)
	) {
		checks.push({ id: 'no-renderable-content', severity: 'error' });
	}
	if (audioFormat && range.frameCount > 0 && !audible) {
		checks.push({ id: 'no-audible-content', severity: 'error' });
	}

	// A music bed longer than the cut leaves black frames at the end of the file.
	if (!audioFormat && !isImageSequenceFormat(input.settings.format) && range.frameCount > 0) {
		const tail = findAudioTail(input.items, input.tracks, input.fps);
		if (tail && range.startFrame < tail.pictureEnd && range.endFrame > tail.pictureEnd) {
			checks.push({
				id: 'audio-past-picture',
				severity: 'warning',
				pictureEnd: tail.pictureEnd,
				audioEnd: Math.min(tail.audioEnd, range.endFrame)
			});
		}
	}

	const mediaIds = referencedMediaIds(input.items);
	const missingCount = [...mediaIds].filter((id) => input.mediaStatuses[id] !== 'ready').length;
	if (missingCount > 0) {
		checks.push({
			id: 'missing-media',
			severity: 'error',
			count: missingCount
		});
	} else if (mediaIds.size > 0) {
		checks.push({ id: 'media-ready', severity: 'ok', count: mediaIds.size });
	}

	let pending = false;
	const imageSequence = isImageSequenceFormat(input.settings.format);
	if (!imageSequence && plan === undefined && range.frameCount > 0) {
		pending = true;
		checks.push({ id: 'instant-checking', severity: 'info' });
	}
	if (imageSequence && input.settings.format === 'webp-sequence') {
		if (input.webpSupported === undefined) {
			pending = true;
			checks.push({ id: 'image-encode-checking', severity: 'info' });
		} else if (input.webpSupported === false) {
			checks.push({ id: 'image-encode-unavailable', severity: 'error' });
		}
	}
	if (!audioFormat && !imageSequence && !videoCopied) {
		if (input.codecSupported === undefined) {
			pending = true;
			checks.push({ id: 'video-codec-checking', severity: 'info' });
		} else if (!input.codecSupported) {
			checks.push({ id: 'video-codec-unavailable', severity: 'error' });
		} else {
			checks.push({ id: 'video-codec-supported', severity: 'ok' });
		}
		if (
			input.settings.subtitleMode === 'embedded' &&
			input.settings.format !== 'webm' &&
			input.settings.format !== 'mkv'
		) {
			checks.push({ id: 'subtitle-burn-fallback', severity: 'warning' });
		}
	}

	if (input.codecFallback && !audioFormat && !imageSequence && !videoCopied) {
		checks.push({
			id: 'video-codec-fallback',
			severity: 'warning',
			fromCodec: input.codecFallback.from.toUpperCase(),
			toCodec: input.codecFallback.to.toUpperCase()
		});
	}

	const encodesAudio =
		!imageSequence && (audioFormat || audible) && !(instant && plan.audioPlan.mode !== 'encode');
	if (encodesAudio && input.audioEncoderSupported === undefined) {
		pending = true;
		checks.push({ id: 'audio-encoder-checking', severity: 'info' });
	} else if (encodesAudio && input.audioEncoderSupported === false) {
		checks.push({ id: 'audio-encoder-unavailable', severity: 'error' });
	}

	if (plan?.kind === 'instant') checks.push({ id: 'instant-export', severity: 'ok' });
	else if (plan?.kind === 'instant-video') checks.push({ id: 'instant-video', severity: 'info' });

	let predictedRenderPath: 'worker' | 'main-thread';
	if (instant) {
		predictedRenderPath = 'main-thread';
	} else if (input.workerAvailable === false) {
		predictedRenderPath = 'main-thread';
		checks.push({ id: 'worker-unavailable-fallback', severity: 'info' });
	} else if (!audioFormat && !imageSequence && hasAnimatedImageContent(input.items, input.media)) {
		predictedRenderPath = 'main-thread';
		checks.push({ id: 'worker-animated-image-fallback', severity: 'warning' });
	} else if (audible && input.offlineAudioContextAvailable === false) {
		predictedRenderPath = 'main-thread';
		checks.push({ id: 'worker-audio-context-fallback', severity: 'info' });
	} else {
		predictedRenderPath = 'worker';
		checks.push({ id: 'worker-render', severity: 'ok' });
	}
	const videoBitrate = renderVideoBitrate({
		quality: input.settings.quality,
		width: input.settings.width,
		height: input.settings.height,
		startFrame: range.startFrame,
		endFrame: range.endFrame,
		items: activeItems,
		media: input.media ?? []
	});
	const estimatedFileSizeBytes = instant
		? plan.estimatedBytes +
			(plan.audioPlan.mode === 'encode' ? Math.ceil((AUDIO_BITRATE * plan.durationSeconds) / 8) : 0)
		: estimateFileSize(
				input.settings,
				estimatedDurationSeconds,
				audible,
				videoBitrate,
				range.frameCount
			);
	if (estimatedDurationSeconds >= LONG_RENDER_SECONDS) {
		checks.push({
			id: 'long-render',
			severity: 'warning',
			minutes: Math.round(estimatedDurationSeconds / 60)
		});
	}
	if (
		estimatedFileSizeBytes >= IN_MEMORY_OUTPUT_LIMIT &&
		!(instant && input.streamingOutputAvailable)
	) {
		checks.push({
			id: 'output-too-large',
			severity: 'error',
			sizeBytes: estimatedFileSizeBytes
		});
	}

	return {
		canExport: !pending && !checks.some((check) => check.severity === 'error'),
		pending,
		checks,
		range,
		exportPath: plan?.kind ?? 'render',
		predictedRenderPath,
		estimatedDurationSeconds: instant ? plan.durationSeconds : estimatedDurationSeconds,
		plan,
		estimatedFileSizeBytes
	};
}

export function summarizePreflightSeverity(
	checks: readonly ExportPreflightCheck[]
): ExportPreflightSeverity {
	if (checks.some((check) => check.severity === 'error')) return 'error';
	if (checks.some((check) => check.severity === 'warning')) return 'warning';
	if (checks.some((check) => check.severity === 'info')) return 'info';
	return 'ok';
}
