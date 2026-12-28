import { m } from '#lib/paraglide/messages.js';
import { UserFacingError } from '#lib/errors.ts';
import { isLottieFile, parseLottieFileBytes } from '../lottie/metadata';
import { readBlob, removeEntry, writeBlob } from '@openpost/editor-shared/workspace';
import {
	updateMedia,
	validateMediaHandle,
	type MediaHandleValidation
} from '../workspace-fs/media';
import { mediaSourceByFileName, mediaThumbnailPath } from '@openpost/editor-shared/workspace';
import { requireWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { filmstripCache } from './filmstrip-client';
import { prepareMediaImportFile } from './media-file-types';
import { mediaLibraryKind } from './library-view';
import { revokeMediaObjectUrl } from './media-source';
import { clearMediaPoster } from './media-thumbnail-source';
import type { MediaSourceIssue } from './media-recovery';
import { removeOpfsEntry } from './opfs-cache';
import { mediaPool } from './pool.svelte';
import { probeMediaFile } from './probe-client';
import { clearProxyCache } from './proxy-client';
import type { MediaMetadata, VideoFrameRateMetrics } from '@openpost/editor-shared/media';
import { clearAgentAnalysisCache } from '../../editor-agent/analysis-jobs';
import { clearWaveformCache } from './waveform-client';
import { clearSoundFeatures } from '../audio/sync/feature-cache';
import { deleteEmbeddedSubtitleCache } from '../workspace-fs/embedded-subtitles';
import { carrySourceTranscript } from '../workspace-fs/source-transcripts';

interface ReplacementProbe {
	kind: 'video' | 'audio' | 'image' | 'lottie';
	mimeType?: string;
	duration: number;
	width: number;
	height: number;
	rotation?: 90 | 180 | 270;
	recordedAt?: string;
	fps: number;
	frameRateMetrics?: VideoFrameRateMetrics;
	codec: string;
	color?: MediaMetadata['color'];
	videoCodecSupported?: boolean;
	audioCodec?: string;
	audioCodecSupported?: boolean;
	hasAudio?: boolean;
	keyframeTimestamps?: number[];
	gopInterval?: number;
	animationFrameCount?: number;
	lottieTotalFrames?: number;
	lottieMarkers?: MediaMetadata['lottieMarkers'];
	thumbnailBlob?: Blob;
}

export interface MediaSourceRecoveryRuntime {
	validateHandle(mediaId: string): Promise<MediaHandleValidation>;
	readWorkspaceSource(media: MediaMetadata): Promise<Blob | null>;
	prepareFile(file: File): Promise<File>;
	probeFile(file: File): Promise<ReplacementProbe>;
	writeWorkspaceSource(mediaId: string, file: File): Promise<void>;
	writeThumbnail(mediaId: string, thumbnail: Blob): Promise<void>;
	removeThumbnail?(mediaId: string): Promise<void>;
	update(mediaId: string, updates: Partial<MediaMetadata>): Promise<MediaMetadata>;
	removeWorkspaceSource(mediaId: string, fileName: string): Promise<void>;
	invalidate(previous: MediaMetadata, updated: MediaMetadata, file: File): Promise<void>;
	publish(media: MediaMetadata): void;
}

export interface RelinkOptions {
	/** Relative path from the folder the file was found in, when known. */
	sourcePath?: string;
	/** The version of the file the caller already checked. Read from the handle when absent. */
	file?: File;
	/** The same file was saved again, so clips in other projects have to catch up with it. */
	savedAgain?: boolean;
	/** False once another project is open. Nothing is written or shown there then. */
	isCurrent?: () => boolean;
}

const CORE_MEDIA_TAGS = new Set(['video', 'audio', 'image', 'lottie']);

export async function requestMediaSourceAccess(media: MediaMetadata): Promise<boolean> {
	const handle = media.fileHandle;
	if (!handle) return false;
	const current = await handle.queryPermission?.({ mode: 'read' });
	if (current === 'granted') return true;
	return (await handle.requestPermission?.({ mode: 'read' })) === 'granted';
}

async function probeReplacement(file: File): Promise<ReplacementProbe> {
	if (isLottieFile(file)) {
		const lottie = parseLottieFileBytes(new Uint8Array(await file.arrayBuffer()));
		if (!lottie) throw new Error('This file is not a valid Lottie animation.');
		const { renderLottieThumbnail } = await import('../lottie/frame-provider');
		return {
			kind: 'lottie',
			duration: lottie.durationSeconds,
			width: lottie.width,
			height: lottie.height,
			fps: lottie.frameRate,
			codec: 'lottie',
			lottieTotalFrames: lottie.totalFrames,
			lottieMarkers: lottie.markers,
			thumbnailBlob:
				(await renderLottieThumbnail(file, lottie.width, lottie.height, lottie.totalFrames)) ??
				undefined
		};
	}

	const probe = await probeMediaFile(file);
	return {
		kind: probe.kind,
		mimeType: probe.mimeType,
		duration: probe.durationSeconds,
		width: probe.width,
		height: probe.height,
		rotation: probe.rotation,
		recordedAt: probe.recordedAt,
		fps: probe.fps,
		frameRateMetrics: probe.frameRateMetrics,
		codec: probe.videoCodec ?? '',
		color: probe.color,
		videoCodecSupported: probe.videoCodecSupported,
		audioCodec: probe.audioCodec,
		audioCodecSupported: probe.audioCodecSupported,
		hasAudio: probe.hasAudio,
		keyframeTimestamps: probe.keyframeTimestamps,
		gopInterval: probe.gopInterval,
		animationFrameCount: probe.animationFrameCount,
		thumbnailBlob: probe.thumbnailBlob
	};
}

function replacementTags(media: MediaMetadata, kind: ReplacementProbe['kind']): string[] {
	return [...new Set([...media.tags.filter((tag) => !CORE_MEDIA_TAGS.has(tag)), kind])];
}

async function invalidateDerivedMedia(
	previous: MediaMetadata,
	updated: MediaMetadata,
	file: File
): Promise<void> {
	const mediaId = previous.id;
	revokeMediaObjectUrl(mediaId);
	clearProxyCache(mediaId);
	clearMediaPoster(mediaId);
	const [
		{ animatedImageCache },
		{ clearPreviewDecoderPrewarm },
		{ clearReverseConform },
		{ sceneBrowser },
		{ transcriptionService },
		{ renderAheadController }
	] = await Promise.all([
		import('./animated-image-client'),
		import('../preview/decoder-prewarm-client'),
		import('./reverse-conform-service'),
		import('./scene-search/scene-browser.svelte'),
		import('../transcript/transcription-service.svelte'),
		import('../export/render-ahead/controller.svelte')
	]);
	clearPreviewDecoderPrewarm();
	clearReverseConform(mediaId);
	sceneBrowser.clearMedia(mediaId);
	// Corrected words must survive a recording that was only saved or copied again.
	const keepsWords = await carrySourceTranscript(previous, updated, file).catch(() => false);
	if (!keepsWords) transcriptionService.cancelForMedia(mediaId);
	renderAheadController.noteContentChange();
	await Promise.allSettled([
		clearWaveformCache(mediaId),
		clearSoundFeatures(mediaId),
		filmstripCache.clearMedia(mediaId),
		animatedImageCache.clearMedia(mediaId),
		clearAgentAnalysisCache(mediaId),
		removeOpfsEntry('scene-analysis', mediaId),
		keepsWords ? undefined : transcriptionService.deleteMediaTranscript(mediaId),
		deleteEmbeddedSubtitleCache(mediaId)
	]);
}

export function createMediaSourceRecovery(runtime: MediaSourceRecoveryRuntime) {
	async function validateMediaSource(media: MediaMetadata): Promise<MediaSourceIssue | null> {
		// Cloud originals resolve through Project Assets, not the local workspace folder.
		if (media.storageType === 'cloud') return null;
		const sourceFileName = media.sourceFileName ?? media.fileName;
		if (media.storageType === 'handle') {
			const validation = await runtime.validateHandle(media.id);
			switch (validation.kind) {
				case 'ok':
					return null;
				case 'permission':
					return { mediaId: media.id, fileName: sourceFileName, kind: 'permission' };
				case 'changed':
					return { mediaId: media.id, fileName: sourceFileName, kind: 'changed' };
				default:
					return { mediaId: media.id, fileName: sourceFileName, kind: 'missing' };
			}
		}

		const source = await runtime.readWorkspaceSource(media);
		return source ? null : { mediaId: media.id, fileName: sourceFileName, kind: 'missing' };
	}

	async function scanMediaSourceIssues(
		media: readonly MediaMetadata[]
	): Promise<MediaSourceIssue[]> {
		const results = await Promise.all(media.map((entry) => validateMediaSource(entry)));
		return results.filter((issue): issue is MediaSourceIssue => issue !== null);
	}

	async function relinkMediaSource(
		media: MediaMetadata,
		handle: FileSystemFileHandle,
		{ sourcePath, file, savedAgain, isCurrent = () => true }: RelinkOptions = {}
	): Promise<MediaMetadata> {
		const assertCurrent = () => {
			if (!isCurrent()) throw new DOMException('Another project was opened', 'AbortError');
		};
		const selected = file ?? (await handle.getFile());
		const prepared = await runtime.prepareFile(selected);
		const probe = await runtime.probeFile(prepared);
		assertCurrent();
		if (mediaLibraryKind(media) !== probe.kind) {
			throw new UserFacingError(m.video_editor_media_kind_changed());
		}

		const converted = prepared.name !== selected.name;
		const storageType = media.storageType === 'workspace' || converted ? 'workspace' : 'handle';
		const nextHandle = storageType === 'handle' ? handle : undefined;

		if (storageType === 'workspace') {
			await runtime.writeWorkspaceSource(media.id, prepared);
		}
		if (probe.thumbnailBlob) {
			await runtime.writeThumbnail(media.id, probe.thumbnailBlob);
		} else {
			await runtime.removeThumbnail?.(media.id).catch(() => undefined);
		}
		assertCurrent();

		const updated = await runtime.update(media.id, {
			storageType,
			fileHandle: nextHandle,
			contentHash: undefined,
			sourceFileName: selected.name,
			sourceFileSize: selected.size,
			sourcePath,
			fileLastModified: selected.lastModified,
			...(savedAgain && { fileRefreshedAt: Date.now() }),
			fileName: prepared.name,
			fileSize: prepared.size,
			mimeType: probe.mimeType ?? (prepared.type || 'application/octet-stream'),
			duration: probe.duration,
			width: probe.width,
			height: probe.height,
			rotation: probe.rotation,
			recordedAt: probe.recordedAt,
			fps: probe.fps,
			frameRateMetrics: probe.frameRateMetrics,
			codec: probe.codec,
			color: probe.color,
			videoCodecSupported: probe.videoCodecSupported,
			audioCodec: probe.audioCodec,
			audioCodecSupported: probe.audioCodecSupported,
			hasAudio: probe.hasAudio,
			keyframeTimestamps: probe.keyframeTimestamps,
			gopInterval: probe.gopInterval,
			animationFrameCount: probe.animationFrameCount,
			lottieTotalFrames: probe.lottieTotalFrames,
			lottieMarkers: probe.lottieMarkers,
			bitrate: Math.round((prepared.size * 8) / Math.max(probe.duration, 1)),
			tags: replacementTags(media, probe.kind)
		});

		if (media.storageType === 'workspace' && media.fileName !== prepared.name) {
			await runtime.removeWorkspaceSource(media.id, media.fileName);
		}

		await runtime.invalidate(media, updated, prepared);
		assertCurrent();
		runtime.publish(updated);
		return updated;
	}

	return { validateMediaSource, scanMediaSourceIssues, relinkMediaSource };
}

const productionRuntime: MediaSourceRecoveryRuntime = {
	validateHandle: validateMediaHandle,
	readWorkspaceSource: (media) =>
		readBlob(requireWorkspaceRoot(), mediaSourceByFileName(media.id, media.fileName)),
	prepareFile: prepareMediaImportFile,
	probeFile: probeReplacement,
	writeWorkspaceSource: (mediaId, file) =>
		writeBlob(requireWorkspaceRoot(), mediaSourceByFileName(mediaId, file.name), file),
	writeThumbnail: (mediaId, thumbnail) =>
		writeBlob(requireWorkspaceRoot(), mediaThumbnailPath(mediaId), thumbnail),
	removeThumbnail: (mediaId) =>
		removeEntry(requireWorkspaceRoot(), mediaThumbnailPath(mediaId)).catch(() => undefined),
	update: updateMedia,
	removeWorkspaceSource: (mediaId, fileName) =>
		removeEntry(requireWorkspaceRoot(), mediaSourceByFileName(mediaId, fileName)),
	invalidate: invalidateDerivedMedia,
	publish: (media) => {
		mediaPool.upsert(media, 'ready');
		mediaPool.notifyThumbnailsChanged();
	}
};

const productionRecovery = createMediaSourceRecovery(productionRuntime);
export const validateMediaSource = productionRecovery.validateMediaSource;
export const scanMediaSourceIssues = productionRecovery.scanMediaSourceIssues;
export const relinkMediaSource = productionRecovery.relinkMediaSource;
