/**
 * Data types for clip stabilization, object following, and hidden areas.
 * Stored as optional additive fields on TimelineItem (no schema bump).
 */

/** Normalized rectangle in display-oriented source coordinates (0..1). */
export interface NormalizedBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** One per-frame camera motion delta between consecutive source samples. */
export interface CameraMotionSample {
	/** Source timestamp in seconds. */
	time: number;
	/** Horizontal camera displacement as a fraction of source width. */
	dx: number;
	/** Vertical camera displacement as a fraction of source height. */
	dy: number;
	/** Clockwise frame-to-frame rotation in radians. */
	dTheta: number;
	/** Natural log of frame-to-frame scale ratio. */
	dLogScale: number;
	/** Number of RANSAC inlier features for this step. */
	inliers: number;
	/** True when a hard scene cut occurred between the previous sample and this one. */
	cut: boolean;
}

/** Measured camera motion for one source media stream. Cached once per source. */
export interface CameraMotionTrack {
	version: 1;
	width: number;
	height: number;
	fps: number;
	duration: number;
	samples: CameraMotionSample[];
}

/**
 * Compact column-packed camera motion track (11 bytes per frame before base64).
 * Decoded lazily and cached by object identity.
 */
export interface CompactCameraMotionTrack {
	version: 2;
	width: number;
	height: number;
	fps: number;
	duration: number;
	count: number;
	/** First sample timestamp in source seconds. */
	t0: number;
	/** Gaps between samples too long for a column entry: [sample index, gap in 0.1 ms ticks]. */
	jumps?: Array<[number, number]>;
	/** Per-column quantization scales: [dx, dy, dTheta, dLogScale]. */
	scales: [number, number, number, number];
	/** Base64-encoded columnar payload. */
	data: string;
}

export type StoredCameraMotionTrack = CameraMotionTrack | CompactCameraMotionTrack;

export type StabilizationStatus = 'ok' | 'already-steady' | 'limited' | 'unable';

/**
 * Compact per-clip stabilization configuration and source-motion slice.
 * Storing the measured samples for the clip's source range keeps preview,
 * export workers, undo/redo, and cloud saves self-contained.
 */
export interface ClipStabilization {
	enabled: boolean;
	/** Stabilization strength from 0 (off) to 1 (maximum smoothing). */
	strength: number;
	/** Lock camera position within each shot for a tripod look. */
	lock: boolean;
	/** Maximum allowed crop fraction (0.05..0.5, default 0.35). */
	maxCrop?: number;
	/** Measured camera motion covering this clip's source span. */
	track?: StoredCameraMotionTrack;
}

/** Evaluated stabilization transform applied inside the clip viewport at one frame. */
export interface StabilizationPose {
	/** Horizontal shift as a fraction of the media draw width. */
	tx: number;
	/** Vertical shift as a fraction of the media draw height. */
	ty: number;
	/** Clockwise rotation in degrees. */
	rotationDeg: number;
	/** Uniform zoom factor (>= 1) to crop out black borders. */
	scale: number;
	/** Required crop share across the clip span, 0..100. */
	cropPercent: number;
	status: StabilizationStatus;
}

export type HideAreaMode = 'blur' | 'pixelate' | 'cover';
export type HideAreaShape = 'rectangle' | 'ellipse';

/** One tracked or keyed box along a hidden area's path. */
export interface HideAreaSample extends NormalizedBox {
	/** Source timestamp in seconds. */
	time: number;
	/** True when tracking lost the object and this box is held and expanded. */
	lost?: boolean;
}

export interface LostTimeRange {
	start: number;
	end: number;
}

/** One redacted area (blur, pixelate, or solid cover) in source coordinates. */
export interface HideArea {
	id: string;
	label?: string;
	mode: HideAreaMode;
	shape?: HideAreaShape;
	/** Blur or pixelate intensity (0.2..1, default 0.65). */
	strength?: number;
	/** Solid fill hex color for cover mode (default '#000000'). */
	color?: string;
	/** Inclusive active start time in source seconds. Missing means from the clip start. */
	start?: number;
	/** Inclusive active end time in source seconds. Missing means through the clip end. */
	end?: number;
	/** Fixed box (when still) or anchor box (when following). */
	box: NormalizedBox;
	/** Whether this area follows the subject across its range. */
	follow?: boolean;
	/** Anchor timestamp in source seconds where the box was drawn. */
	anchorTime?: number;
	/** Sorted tracked boxes covering [start, end] when following. */
	path?: HideAreaSample[];
	/** Ranges where tracking lost the subject and the box was held and widened. */
	lostRanges?: LostTimeRange[];
	enabled?: boolean;
}

/** Resolved hide box ready for canvas or planar rendering at one frame. */
export interface ResolvedHideArea {
	id: string;
	mode: HideAreaMode;
	shape: HideAreaShape;
	strength: number;
	color: string;
	box: NormalizedBox;
	lost: boolean;
}
