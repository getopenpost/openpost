import { uploadMediaFile } from '#lib/media-upload-client.ts';
import type { CloudVideoProjectRepository } from './project-repository';
import { hashBlob } from '@openpost/editor-shared/project-bundle';
import { mediaImportFailureMessage } from '../media/import-failure';
import { fileWithInferredMediaType, prepareMediaImportFile } from '../media/media-file-types';
import { probeMediaFile } from '../media/probe-client';
import { rememberMediaPoster } from '../media/media-thumbnail-source';
import { mediaTaskId, mediaTasks } from '../media/media-tasks.svelte';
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
	/** The id of the pool entry already standing in for this file. */
	stableMediaId?: string;
	/** The uploaded share of the file, from 0 to 1. */
	onUploadProgress?: (fraction: number) => void;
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
	const [probe, contentHash] = lottie
		? [null, await hashBlob(file)]
		: await Promise.all([probeMediaFile(file), hashBlob(file)]);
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
	const stableMediaId = options.stableMediaId ?? crypto.randomUUID();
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
					rotation: probe!.rotation,
					recordedAt: probe!.recordedAt,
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
		prepareVideo: false,
		onProgress: ({ fraction }) => options.onUploadProgress?.(fraction)
	});
	// The file is still at hand here; asking the server for a frame later takes seconds.
	if (probe?.thumbnailBlob) rememberMediaPoster(stableMediaId, probe.thumbnailBlob);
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
				rotation: probe!.rotation,
				recordedAt: probe!.recordedAt,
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

/**
 * Imports files one after another. Every file has a card in Media from the start, with its progress;
 * a file that fails keeps its card and says why, and the rest continue.
 */
export async function importCloudProjectAssets<TDocument extends object>(
	files: readonly File[],
	options: CloudProjectAssetImportOptions<TDocument> & {
		onImported?: (media: MediaMetadata) => void;
	}
): Promise<string[]> {
	const isCurrent = options.isCurrent ?? (() => true);
	const pending = files.map((file) => ({ id: crypto.randomUUID(), file }));
	for (const { id, file } of pending) {
		mediaPool.upsert(
			{
				id,
				storageType: 'cloud',
				fileName: file.name,
				fileSize: file.size,
				mimeType: file.type,
				duration: 0,
				width: 0,
				height: 0,
				fps: 0,
				codec: '',
				bitrate: 0,
				tags: []
			},
			'importing',
			0
		);
	}
	const CLOUD_IMPORT_CONCURRENCY = 3;
	const imported: string[] = [];
	const results: Array<{ done: boolean; media?: MediaMetadata }> = Array.from(
		{ length: pending.length },
		() => ({ done: false })
	);
	let nextToNotify = 0;
	const flushOrderedNotifications = () => {
		while (nextToNotify < results.length && results[nextToNotify]!.done) {
			const finished = results[nextToNotify]!;
			nextToNotify += 1;
			if (finished.media && isCurrent()) {
				imported.push(finished.media.id);
				options.onImported?.(finished.media);
			}
		}
	};
	let cursor = 0;
	const workerCount = Math.min(CLOUD_IMPORT_CONCURRENCY, pending.length);
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			while (cursor < pending.length) {
				if (!isCurrent()) break;
				const index = cursor++;
				const { id, file } = pending[index]!;
				const taskId = mediaTaskId('import', id);
				const revision = mediaTasks.start({
					id: taskId,
					kind: 'import',
					mediaId: id,
					label: file.name,
					stage: 'reading',
					progress: 0.02
				});
				try {
					const media = await importCloudProjectAssetFile({
						...options,
						file,
						stableMediaId: id,
						onUploadProgress: (fraction) =>
							mediaTasks.update(
								taskId,
								{ stage: 'uploading', progress: 0.05 + fraction * 0.9 },
								revision
							)
					});
					if (!isCurrent()) break;
					if (media) {
						results[index] = { done: true, media };
					} else {
						mediaPool.remove(id);
						results[index] = { done: true };
					}
				} catch (error) {
					mediaPool.setStatus(
						id,
						'failed',
						mediaImportFailureMessage(error instanceof Error ? error : new Error(String(error)))
					);
					results[index] = { done: true };
				} finally {
					mediaTasks.finish(taskId, revision);
				}
				flushOrderedNotifications();
			}
		})
	);
	return imported;
}
