/**
 * Media metadata types for the workspace media pool.
 *
 * Ported from FreeCut (MIT) — types/storage.ts, trimmed to v1.
 */

/**
 * How the media file is stored:
 * - 'handle':    references the user's original file on disk (linked source)
 * - 'workspace': source bytes copied into the workspace folder (collected source)
 * - 'cloud':     source bytes served by the Workspace-owned Project Asset API
 */
export type MediaStorageType = 'handle' | 'workspace' | 'cloud';

export interface MediaAttribution {
	provider: string;
	author?: string;
	authorUrl?: string;
	sourceId?: string;
	license: string;
	licenseUrl?: string;
}

export type RecorderCursorMode = 'always' | 'motion' | 'never' | 'unsupported' | 'unknown';

export type RecordingSystemAudioStatus =
	| 'not-requested'
	| 'active'
	| 'inactive'
	| 'unavailable'
	| 'denied';

export interface RecordingCaptureMetadata {
	version: 1;
	kind: 'screen' | 'camera' | 'microphone';
	capturedAt: string;
	cursor?: {
		requested: RecorderCursorMode;
		actual: RecorderCursorMode;
		supported: boolean;
	};
	systemAudio?: {
		requested: boolean;
		active: boolean;
		status: RecordingSystemAudioStatus;
	};
}

export interface VideoFrameRateMetrics {
	underlyingFrameRate: number | null;
	bestGuessFrameRate: number;
	minFrameRate: number;
	maxFrameRate: number;
	averageFrameRate: number;
	medianFrameRate: number;
	frameRateIsConstant: boolean;
	probedPacketCount: number;
}

export type MediaHdrTransfer = 'hlg' | 'pq';

export interface MediaColorInfo {
	primaries?: string | null;
	transfer?: string | null;
	matrix?: string | null;
	fullRange?: boolean | null;
	/** Set when the source uses an HDR transfer curve (HLG or PQ). Absent for SDR. */
	hdr?: MediaHdrTransfer;
	/** True when the stream carries Dolby Vision (such as iPhone profile 8.4). */
	dolbyVision?: boolean;
}

export interface MediaMetadata {
	id: string;
	storageType: MediaStorageType;
	/**
	 * FileSystemFileHandle for direct disk access (when storageType === 'handle').
	 * Stored in IndexedDB — requires permission re-request on new sessions.
	 * Non-serializable; stripped on save and re-attached on load.
	 */
	fileHandle?: FileSystemFileHandle;
	/** Authenticated Project Asset URL when storageType is cloud. */
	remoteUrl?: string;
	/** Server-generated preview for cloud media, independent of local folder access. */
	remoteThumbnailUrl?: string;
	/** Cache Storage URL for an explicitly pinned cloud original. */
	offlineUrl?: string;
	contentHash?: string;
	fileLastModified?: number;
	/** When the linked file was last found saved again. Projects closed then still have old clips. */
	fileRefreshedAt?: number;
	/** Original selected source identity when import preparation changes the stored file. */
	sourceFileName?: string;
	sourceFileSize?: number;
	/** Relative path from the last user-selected recovery directory, when known. */
	sourcePath?: string;
	fileName: string;
	fileSize: number;
	mimeType: string;
	duration: number;
	width: number;
	height: number;
	/** Turn the file asks for, already applied to `width` and `height`. Absent when upright. */
	rotation?: 90 | 180 | 270;
	/** ISO time the recording started, from the container. Absent when the file does not say. */
	recordedAt?: string;
	fps: number;
	/** Timestamp-derived source frame-rate truth. Absent on media imported before MediaBunny 1.54. */
	frameRateMetrics?: VideoFrameRateMetrics;
	codec: string;
	/** Color space and HDR metadata probed from the video stream. */
	color?: MediaColorInfo;
	bitrate: number;
	audioCodec?: string;
	/** Probe truth. Missing on older imports until the source is inspected. */
	hasAudio?: boolean;
	audioCodecSupported?: boolean;
	videoCodecSupported?: boolean;
	previewAudioConformedAt?: number;
	/**
	 * Sorted keyframe timestamps in seconds, extracted at import time via
	 * mediabunny EncodedPacketSink. Used for adaptive seek backtracking.
	 */
	keyframeTimestamps?: number[];
	gopInterval?: number;
	/** Native Lottie frame count. Present only when tags includes `lottie`. */
	lottieTotalFrames?: number;
	/** Composited animation frames. Present only for animated GIF/WebP images. */
	animationFrameCount?: number;
	lottieMarkers?: Array<{ name: string; start: number; duration: number }>;
	attribution?: MediaAttribution;
	tags: string[];
	capture?: RecordingCaptureMetadata;
}

export interface ProjectAssetImportOptions {
	projectId: string;
	tags?: string[];
	attribution?: MediaAttribution;
	duration?: number;
	width?: number;
	height?: number;
	capture?: RecordingCaptureMetadata;
	onUnsupportedAudio?: (request: {
		fileName: string;
		codec: string;
	}) => Promise<'import' | 'cancel'>;
}

/** Persist source bytes through the storage boundary owned by the active project. */
export type ProjectAssetImporter = (
	file: File,
	options: ProjectAssetImportOptions
) => Promise<MediaMetadata | null>;
