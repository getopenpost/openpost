import { CAPTION_FILE_EXTENSIONS, captionFileFormat } from '../transcript/srt';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import type { CloudVideoProjectRepository } from './project-repository';
import { hashBlob } from '@openpost/editor-shared/project-bundle';
import { fileWithInferredMediaType, prepareMediaImportFile } from '../media/media-file-types';
import { probeMediaFile } from '../media/probe-client';
import { mediaPool } from '../media/pool.svelte';
import type {
	MediaAttribution,
	MediaMetadata,
	RecordingCaptureMetadata
} from '@openpost/editor-shared/media';
import { isLottieFile, parseLottieFileBytes } from '../lottie/metadata';

export interface CloudProjectAssetImportOptions<TDocument extends object> {
	projectId: string;
	isCurrent?: () => boolean;
	repository: CloudVideoProjectRepository<TDocument>;
	onUnsupportedAudio?: (request: {
		fileName: string;
		codec: string;
	}) => Promise<'import' | 'cancel'>;
	/** SRT and WebVTT files are captions, not media: the picker hands them here instead. */
	onCaptionFile?: (file: File) => Promise<void>;
}

export interface CloudProjectAssetFileOptions<
	TDocument extends object
> extends CloudProjectAssetImportOptions<TDocument> {
	file: File;
	tags?: string[];
	attribution?: MediaAttribution;
	duration?: number;
	width?: number;
	height?: number;
	capture?: RecordingCaptureMetadata;
}

export async function importCloudProjectAssetFile<TDocument extends object>(
	options: CloudProjectAssetFileOptions<TDocument>
): Promise<MediaMetadata | null> {
	const source = fileWithInferredMediaType(options.file);
	let file = await prepareMediaImportFile(source);
	const lottie = isLottieFile(file)
		? parseLottieFileBytes(new Uint8Array(await file.arrayBuffer()))
		: null;
	if (isLottieFile(file) && !lottie) {
		throw new Error('This file is not a valid Lottie animation.');
	}
	const probe = lottie ? null : await probeMediaFile(file);
	if (probe) {
		if (probe.mimeType && probe.mimeType !== file.type) {
			file = new File([file], file.name, {
				type: probe.mimeType,
				lastModified: file.lastModified
			});
		}
		if (probe.audioCodecSupported === false) {
			const decision = await options.onUnsupportedAudio?.({
				fileName: file.name,
				codec: probe.audioCodec ?? 'unknown'
			});
			if (decision !== 'import') return null;
		}
		const expectedWidth = Number.isFinite(options.width) ? Math.round(options.width ?? 0) : 0;
		const expectedHeight = Number.isFinite(options.height) ? Math.round(options.height ?? 0) : 0;
		if (
			(expectedWidth > 0 && expectedWidth !== probe.width) ||
			(expectedHeight > 0 && expectedHeight !== probe.height)
		) {
			throw new Error(
				`Generated image dimensions do not match its pixels (${probe.width}x${probe.height}).`
			);
		}
	}
	const stableMediaId = crypto.randomUUID();
	const contentHash = await hashBlob(file);
	const projectAssetId = await options.repository.reserveAsset(options.projectId, {
		stableMediaId,
		fileName: file.name,
		mimeType: file.type || 'application/octet-stream',
		size: file.size,
		sha256: contentHash,
		mediaMetadata: lottie
			? {
					duration: lottie.durationSeconds,
					width: lottie.width,
					height: lottie.height,
					fps: lottie.frameRate,
					codec: 'lottie',
					tags: ['lottie', ...(options.tags ?? [])],
					lottieTotalFrames: lottie.totalFrames,
					lottieMarkers: lottie.markers,
					attribution: options.attribution
				}
			: {
					duration: options.duration ?? probe!.durationSeconds,
					width: probe!.width,
					height: probe!.height,
					fps: probe!.fps,
					codec: probe!.videoCodec ?? '',
					audioCodec: probe!.audioCodec,
					hasAudio: probe!.hasAudio,
					tags: [probe!.kind, ...(options.tags ?? [])],
					animationFrameCount: probe!.animationFrameCount,
					attribution: options.attribution
				}
	});
	const uploaded = await uploadMediaFile({
		workspaceId: options.repository.workspaceId,
		file,
		source: 'video_editor_source',
		assetKind: 'project_asset',
		retentionClass: 'temporary',
		projectAssetId,
		clientSHA256: contentHash,
		prepareVideo: false
	});
	const media: MediaMetadata = lottie
		? {
				id: stableMediaId,
				storageType: 'cloud',
				remoteUrl: uploaded.url,
				contentHash,
				fileName: file.name,
				fileSize: file.size,
				mimeType:
					file.type || (/\.lottie$/i.test(file.name) ? 'application/zip' : 'application/json'),
				duration: lottie.durationSeconds,
				width: lottie.width,
				height: lottie.height,
				fps: lottie.frameRate,
				codec: 'lottie',
				bitrate: Math.round((file.size * 8) / Math.max(lottie.durationSeconds, 1)),
				lottieTotalFrames: lottie.totalFrames,
				lottieMarkers: lottie.markers,
				attribution: options.attribution,
				tags: [...new Set(['lottie', ...(options.tags ?? [])])],
				capture: options.capture
			}
		: {
				id: stableMediaId,
				storageType: 'cloud',
				remoteUrl: uploaded.url,
				contentHash,
				fileName: file.name,
				fileSize: file.size,
				mimeType: file.type || 'application/octet-stream',
				duration: options.duration ?? probe!.durationSeconds,
				width: probe!.width,
				height: probe!.height,
				fps: probe!.fps,
				frameRateMetrics: probe!.frameRateMetrics,
				codec: probe!.videoCodec ?? '',
				videoCodecSupported: probe!.videoCodecSupported,
				bitrate: probe!.bitrate ?? 0,
				audioCodec: probe!.audioCodec,
				audioCodecSupported: probe!.audioCodecSupported,
				hasAudio: probe!.hasAudio,
				keyframeTimestamps: probe!.keyframeTimestamps,
				gopInterval: probe!.gopInterval,
				animationFrameCount: probe!.animationFrameCount,
				attribution: options.attribution,
				tags: [...new Set([probe!.kind, ...(options.tags ?? [])])],
				capture: options.capture
			};
	if (!options.isCurrent || options.isCurrent()) mediaPool.upsert(media, 'ready');
	return media;
}

/** Upload a custom font as a project-owned asset without media probing. */
export async function importCloudProjectFontFile<TDocument extends object>(options: {
	projectId: string;
	repository: CloudVideoProjectRepository<TDocument>;
	file: File;
}): Promise<MediaMetadata> {
	const stableMediaId = crypto.randomUUID();
	const contentHash = await hashBlob(options.file);
	const projectAssetId = await options.repository.reserveAsset(options.projectId, {
		stableMediaId,
		fileName: options.file.name,
		mimeType: options.file.type || 'application/octet-stream',
		size: options.file.size,
		sha256: contentHash
	});
	const uploaded = await uploadMediaFile({
		workspaceId: options.repository.workspaceId,
		file: options.file,
		source: 'video_editor_source',
		assetKind: 'project_asset',
		retentionClass: 'temporary',
		projectAssetId,
		clientSHA256: contentHash,
		prepareVideo: false
	});
	const media: MediaMetadata = {
		id: stableMediaId,
		storageType: 'cloud',
		remoteUrl: uploaded.url,
		contentHash,
		fileName: options.file.name,
		fileSize: options.file.size,
		mimeType: options.file.type || 'application/octet-stream',
		duration: 0,
		width: 0,
		height: 0,
		fps: 0,
		codec: 'font',
		bitrate: 0,
		tags: ['font']
	};
	mediaPool.upsert(media, 'ready');
	return media;
}

export async function importCloudProjectAssetsFromPicker<TDocument extends object>(
	options: CloudProjectAssetImportOptions<TDocument>
): Promise<string[]> {
	if (!window.showOpenFilePicker) throw new Error('File picker is not available in this browser');
	const handles = await window.showOpenFilePicker({
		multiple: true,
		types: [
			{
				description: 'Media',
				accept: {
					'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv'],
					'audio/*': ['.mp3', '.m4a', '.wav', '.ogg', '.flac'],
					'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.gif'],
					...(options.onCaptionFile && { 'text/plain': [...CAPTION_FILE_EXTENSIONS] })
				}
			}
		]
	});
	const imported: string[] = [];
	for (const handle of handles) {
		if (options.onCaptionFile && captionFileFormat(handle.name)) {
			await options.onCaptionFile(await handle.getFile());
			continue;
		}
		const media = await importCloudProjectAssetFile({
			...options,
			file: await handle.getFile()
		});
		if (media) imported.push(media.id);
	}
	return imported;
}
