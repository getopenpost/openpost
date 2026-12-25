/**
 * Pure stabilization trajectory smoothing, shot splitting, auto-crop zoom,
 * and per-frame pose interpolation.
 *
 * Designed to:
 * - Split camera paths at internal scene cuts so drift never crosses cuts
 * - Preserve smooth intended pans via odd-reflected zero-phase Gaussian filtering
 * - Support "Keep still" (tripod lock) to median shot pose
 * - Compute the exact minimum uniform zoom so no black border ever shows
 * - Report plainly when a clip is already steady, crop-limited, or untrackable
 */
import type {
	CameraMotionSample,
	CameraMotionTrack,
	StabilizationPose,
	StabilizationStatus,
	StoredCameraMotionTrack
} from './types';
import { decodeCameraMotionTrack } from './compact-track';
import type { TimelineItem } from '../project/types';
import { frameToSourceSeconds } from '../media/render-plan';
import { median } from '../media/source-motion/motion-statistics';

export interface StabilizationPlanSample {
	time: number;
	tx: number;
	ty: number;
	rotationDeg: number;
	scale: number;
}

export interface StabilizationPlan {
	status: StabilizationStatus;
	/** Minimum crop percentage across all shots (0..50). */
	cropPercent: number;
	/** Maximum zoom factor across all shots (>= 1). */
	maxScale: number;
	/** Number of detected shots in the active span. */
	shots: number;
	samples: StabilizationPlanSample[];
}

export const DEFAULT_STABILIZATION_STRENGTH = 0.7;
export const DEFAULT_STABILIZATION_MAX_CROP = 0.35;
const MIN_SAMPLES = 3;
const MIN_TRACKABLE_SHARE = 0.35;
const MIN_GOOD_INLIERS = 5;
const STEADY_XY_THRESHOLD = 0.0012;
const STEADY_ANGLE_THRESHOLD = 0.0015;
const ZOOM_SAFETY_MARGIN = 1.002;
const RAD_TO_DEG = 180 / Math.PI;

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/**
 * Gaussian-weighted local linear regression (degree-1 LOESS smoother).
 * Fits a local line over valid samples inside the window so constant-velocity
 * intended pans pass through with zero lag and zero endpoint pullback, while
 * noisy first/last frames cannot bias the smoothed path.
 */
function smoothGaussianOdd(values: readonly number[], sigma: number): number[] {
	const n = values.length;
	if (n <= 2 || sigma <= 0.25) return [...values];
	const radius = Math.min(Math.max(1, Math.ceil(sigma * 3)), n - 1);
	const weights = new Float64Array(radius + 1);
	const invTwoSigmaSq = 1 / (2 * sigma * sigma);
	weights[0] = 1;
	for (let k = 1; k <= radius; k++) {
		weights[k] = Math.exp(-k * k * invTwoSigmaSq);
	}

	const out = new Array<number>(n);
	for (let i = 0; i < n; i++) {
		const lo = Math.max(0, i - radius);
		const hi = Math.min(n - 1, i + radius);
		let sw = 0;
		let swx = 0;
		let swxx = 0;
		let swy = 0;
		let swxy = 0;
		for (let j = lo; j <= hi; j++) {
			const d = j - i;
			const w = weights[Math.abs(d)]!;
			const y = values[j]!;
			sw += w;
			swx += w * d;
			swxx += w * d * d;
			swy += w * y;
			swxy += w * d * y;
		}
		const det = sw * swxx - swx * swx;
		out[i] = det > 1e-12 ? (swxx * swy - swx * swxy) / det : swy / Math.max(1e-12, sw);
	}
	return out;
}

/**
 * Exact minimum uniform zoom `Z >= 1` so the output viewport `[-hw, hw] x [-hh, hh]`
 * stays completely inside the rotated, scaled, and shifted source frame.
 * Forward map: `q = Z * (s * R(rot) * p + (tx * aspect, ty))`.
 */
export function requiredZoomForCorrection(
	tx: number,
	ty: number,
	rotRad: number,
	scaleCorr: number,
	aspect: number
): number {
	const hw = aspect * 0.5;
	const hh = 0.5;
	const c = Math.cos(rotRad);
	const s = Math.sin(rotRad);
	const absC = Math.abs(c);
	const absS = Math.abs(s);
	const shiftX = tx * aspect;
	const shiftY = ty;
	const safeScale = Math.max(0.25, scaleCorr);

	const ax = (hw * absC + hh * absS) / safeScale;
	const ay = (hw * absS + hh * absC) / safeScale;
	const bx = Math.abs(c * shiftX + s * shiftY) / safeScale;
	const by = Math.abs(-s * shiftX + c * shiftY) / safeScale;

	if (bx >= hw - 1e-5 || by >= hh - 1e-5) return Number.POSITIVE_INFINITY;
	const zx = ax / (hw - bx);
	const zy = ay / (hh - by);
	return Math.max(1, zx, zy);
}

interface ClampedCorrection {
	tx: number;
	ty: number;
	rotRad: number;
	dLogScale: number;
	zoom: number;
	clamped: boolean;
}

/**
 * Attenuate a frame's correction smoothly when it would require more zoom than
 * `maxZoom`, preserving as much stabilization as the crop budget allows.
 */
function clampCorrectionToZoom(
	tx: number,
	ty: number,
	rotRad: number,
	dLogScale: number,
	aspect: number,
	maxZoom: number
): ClampedCorrection {
	const initialZoom = requiredZoomForCorrection(tx, ty, rotRad, Math.exp(dLogScale), aspect);
	if (initialZoom <= maxZoom) {
		return { tx, ty, rotRad, dLogScale, zoom: initialZoom, clamped: false };
	}
	let low = 0;
	let high = 1;
	for (let iter = 0; iter < 14; iter++) {
		const mid = (low + high) * 0.5;
		const z = requiredZoomForCorrection(
			tx * mid,
			ty * mid,
			rotRad * mid,
			Math.exp(dLogScale * mid),
			aspect
		);
		if (z <= maxZoom) low = mid;
		else high = mid;
	}
	const alpha = low;
	const finalZoom = requiredZoomForCorrection(
		tx * alpha,
		ty * alpha,
		rotRad * alpha,
		Math.exp(dLogScale * alpha),
		aspect
	);
	return {
		tx: tx * alpha,
		ty: ty * alpha,
		rotRad: rotRad * alpha,
		dLogScale: dLogScale * alpha,
		zoom: Math.min(maxZoom, finalZoom),
		clamped: true
	};
}

/** Measure high-frequency jitter against a short local average to detect already-steady clips. */
function isShotAlreadySteady(
	xs: readonly number[],
	ys: readonly number[],
	thetas: readonly number[]
): boolean {
	if (xs.length < 4) return true;
	const smoothX = smoothGaussianOdd(xs, 2);
	const smoothY = smoothGaussianOdd(ys, 2);
	const smoothT = smoothGaussianOdd(thetas, 2);
	let maxXY = 0;
	let maxAngle = 0;
	for (let i = 0; i < xs.length; i++) {
		maxXY = Math.max(maxXY, Math.hypot(xs[i]! - smoothX[i]!, ys[i]! - smoothY[i]!));
		maxAngle = Math.max(maxAngle, Math.abs(thetas[i]! - smoothT[i]!));
	}
	return maxXY < STEADY_XY_THRESHOLD && maxAngle < STEADY_ANGLE_THRESHOLD;
}

/** Extract the slice of a source's camera motion track covering `[startSeconds, endSeconds]`. */
export function sliceCameraMotionTrack(
	stored: StoredCameraMotionTrack,
	startSeconds: number,
	endSeconds: number
): CameraMotionTrack {
	const track = decodeCameraMotionTrack(stored);
	const pad = 1 / Math.max(1, track.fps);
	const samples = track.samples.filter(
		(sample) => sample.time >= startSeconds - pad && sample.time <= endSeconds + pad
	);
	if (samples.length === 0) return { ...track, samples: [] };
	// Reset the first sample's delta so a trimmed clip starts cleanly at zero drift.
	const first = samples[0]!;
	const normalized: CameraMotionSample[] = [
		{ ...first, dx: 0, dy: 0, dTheta: 0, dLogScale: 0, cut: false },
		...samples.slice(1)
	];
	return { ...track, samples: normalized };
}

/**
 * Compute per-sample stabilization transforms and auto-crop zoom for a camera
 * motion track and user settings. Pure and fast (< 1 ms for typical clips).
 */
export function solveStabilizationPlan(
	storedTrack: StoredCameraMotionTrack,
	options: {
		strength: number;
		lock: boolean;
		maxCrop?: number;
		startSeconds?: number;
		endSeconds?: number;
	}
): StabilizationPlan {
	const track = decodeCameraMotionTrack(storedTrack);
	const strength = clamp(options.strength, 0, 1);
	const maxCrop = clamp(options.maxCrop ?? DEFAULT_STABILIZATION_MAX_CROP, 0.05, 0.5);
	const maxZoom = 1 / (1 - maxCrop);
	const activeTrack =
		options.startSeconds !== undefined && options.endSeconds !== undefined
			? sliceCameraMotionTrack(track, options.startSeconds, options.endSeconds)
			: track;
	const { samples } = activeTrack;
	const aspect = activeTrack.width / Math.max(1, activeTrack.height);

	if (samples.length < MIN_SAMPLES) {
		return { status: 'unable', cropPercent: 0, maxScale: 1, shots: 0, samples: [] };
	}

	const motionSteps = samples.slice(1).filter((s) => !s.cut);
	const trackableSteps = motionSteps.filter((s) => s.inliers >= MIN_GOOD_INLIERS).length;
	if (motionSteps.length === 0 || trackableSteps / motionSteps.length < MIN_TRACKABLE_SHARE) {
		return { status: 'unable', cropPercent: 0, maxScale: 1, shots: 0, samples: [] };
	}

	// Split into contiguous shots at detected scene cuts.
	const shots: Array<{ from: number; to: number }> = [];
	let shotStart = 0;
	for (let i = 1; i < samples.length; i++) {
		if (samples[i]!.cut) {
			shots.push({ from: shotStart, to: i });
			shotStart = i;
		}
	}
	shots.push({ from: shotStart, to: samples.length });

	const out: StabilizationPlanSample[] = [];
	let globalMaxZoom = 1;
	let anyLimited = false;
	let allSteady = true;

	// Effective sample rate of the measured track.
	const dt =
		samples.length > 1
			? Math.max(1 / 120, (samples.at(-1)!.time - samples[0]!.time) / (samples.length - 1))
			: 1 / Math.max(1, activeTrack.fps);
	const sampleFps = 1 / dt;
	const sigma = Math.max(2, (0.2 + 0.85 * strength) * sampleFps);

	for (const shot of shots) {
		const count = shot.to - shot.from;
		const rawX = new Array<number>(count).fill(0);
		const rawY = new Array<number>(count).fill(0);
		const rawT = new Array<number>(count).fill(0);
		const rawS = new Array<number>(count).fill(0);

		for (let i = 1; i < count; i++) {
			const sample = samples[shot.from + i]!;
			// Compose Sim(2) transforms exactly: q_i = ds * R(dTheta) * q_{i-1} + dt.
			const ds = Math.exp(sample.dLogScale);
			const c = Math.cos(sample.dTheta);
			const s = Math.sin(sample.dTheta);
			const prevPx = rawX[i - 1]! * aspect;
			const prevPy = rawY[i - 1]!;
			rawX[i] = (ds * (c * prevPx - s * prevPy)) / aspect + sample.dx;
			rawY[i] = ds * (s * prevPx + c * prevPy) + sample.dy;
			rawT[i] = rawT[i - 1]! + sample.dTheta;
			rawS[i] = rawS[i - 1]! + sample.dLogScale;
		}

		if (!isShotAlreadySteady(rawX, rawY, rawT)) allSteady = false;

		let targetX: number[];
		let targetY: number[];
		let targetT: number[];
		let targetS: number[];

		if (options.lock) {
			const medX = median(rawX);
			const medY = median(rawY);
			const medT = median(rawT);
			const medS = median(rawS);
			targetX = new Array<number>(count).fill(medX);
			targetY = new Array<number>(count).fill(medY);
			targetT = new Array<number>(count).fill(medT);
			targetS = new Array<number>(count).fill(medS);
		} else {
			targetX = smoothGaussianOdd(rawX, sigma);
			targetY = smoothGaussianOdd(rawY, sigma);
			targetT = smoothGaussianOdd(rawT, sigma);
			targetS = smoothGaussianOdd(rawS, sigma);
		}

		const clampedCorrections: Array<{
			time: number;
			tx: number;
			ty: number;
			rotRad: number;
			dLogScale: number;
		}> = [];
		let shotZoom = 1;

		for (let i = 0; i < count; i++) {
			const tx = (targetX[i]! - rawX[i]!) * strength;
			const ty = (targetY[i]! - rawY[i]!) * strength;
			const rotRad = (targetT[i]! - rawT[i]!) * strength;
			const dLogScale = (targetS[i]! - rawS[i]!) * strength;

			const fitted = clampCorrectionToZoom(tx, ty, rotRad, dLogScale, aspect, maxZoom);
			if (fitted.clamped) anyLimited = true;
			shotZoom = Math.max(shotZoom, fitted.zoom);
			clampedCorrections.push({
				time: samples[shot.from + i]!.time,
				tx: fitted.tx,
				ty: fitted.ty,
				rotRad: fitted.rotRad,
				dLogScale: fitted.dLogScale
			});
		}

		// Tiny safety margin prevents bilinear edge sampling from pulling outside pixels.
		const finalShotZoom = shotZoom > 1.0001 ? Math.min(maxZoom, shotZoom * ZOOM_SAFETY_MARGIN) : 1;
		globalMaxZoom = Math.max(globalMaxZoom, finalShotZoom);

		for (const corr of clampedCorrections) {
			const s = Math.exp(corr.dLogScale);
			// Fold per-frame scale correction into the single uniform scale + adjusted shift:
			// Z * (s * R(rot) * p + t) === (Z * s) * (R(rot) * p + t / s)
			out.push({
				time: corr.time,
				tx: corr.tx / s,
				ty: corr.ty / s,
				rotationDeg: corr.rotRad * RAD_TO_DEG,
				scale: finalShotZoom * s
			});
		}
	}

	const cropPercent = Math.round((1 - 1 / globalMaxZoom) * 1000) / 10;
	const status: StabilizationStatus = anyLimited
		? 'limited'
		: allSteady && !options.lock
			? 'already-steady'
			: 'ok';

	return {
		status,
		cropPercent,
		maxScale: globalMaxZoom,
		shots: shots.length,
		samples: out
	};
}

// WeakMap memoization keyed by the track object so dragging the strength slider
// or scrubbing preview frames never recomputes unnecessarily.
const planCache = new WeakMap<StoredCameraMotionTrack, { key: string; plan: StabilizationPlan }>();

/** Cached stabilization plan for a clip and its current settings. */
export function stabilizationPlanForClip(
	item: TimelineItem,
	fps: number,
	override?: { strength: number; lock: boolean }
): StabilizationPlan | null {
	const stab = item.stabilization;
	if (!stab?.enabled || !stab.track) return null;
	const decoded = decodeCameraMotionTrack(stab.track);
	if (decoded.samples.length === 0) return null;
	const strength = override?.strength ?? stab.strength;
	const lock = override?.lock ?? stab.lock;
	const maxCrop = stab.maxCrop ?? DEFAULT_STABILIZATION_MAX_CROP;
	const startA = frameToSourceSeconds(item, item.from, fps);
	const startB = frameToSourceSeconds(
		item,
		item.from + Math.max(0, item.durationInFrames - 1),
		fps
	);
	const spanStart = Math.min(startA, startB);
	const spanEnd = Math.max(startA, startB);
	const key = `${strength.toFixed(4)}:${lock}:${maxCrop.toFixed(3)}:${spanStart.toFixed(3)}:${spanEnd.toFixed(3)}`;
	const cached = planCache.get(stab.track);
	if (cached?.key === key) return cached.plan;
	const plan = solveStabilizationPlan(decoded, {
		strength,
		lock,
		maxCrop,
		startSeconds: spanStart,
		endSeconds: spanEnd
	});
	planCache.set(stab.track, { key, plan });
	return plan;
}

/** Interpolate the stabilization pose at an exact source timestamp. */
export function stabilizationPoseAtTime(
	plan: StabilizationPlan,
	sourceSeconds: number
): StabilizationPose {
	const { samples, cropPercent, status } = plan;
	if (samples.length === 0 || status === 'unable') {
		return { tx: 0, ty: 0, rotationDeg: 0, scale: 1, cropPercent: 0, status };
	}
	if (sourceSeconds <= samples[0]!.time) {
		const s = samples[0]!;
		return {
			tx: s.tx,
			ty: s.ty,
			rotationDeg: s.rotationDeg,
			scale: s.scale,
			cropPercent,
			status
		};
	}
	const last = samples.at(-1)!;
	if (sourceSeconds >= last.time) {
		return {
			tx: last.tx,
			ty: last.ty,
			rotationDeg: last.rotationDeg,
			scale: last.scale,
			cropPercent,
			status
		};
	}

	let low = 0;
	let high = samples.length - 1;
	while (low + 1 < high) {
		const mid = (low + high) >> 1;
		if (samples[mid]!.time <= sourceSeconds) low = mid;
		else high = mid;
	}
	const a = samples[low]!;
	const b = samples[high]!;
	const span = b.time - a.time;
	const t = span > 1e-6 ? clamp((sourceSeconds - a.time) / span, 0, 1) : 0;
	return {
		tx: a.tx + (b.tx - a.tx) * t,
		ty: a.ty + (b.ty - a.ty) * t,
		rotationDeg: a.rotationDeg + (b.rotationDeg - a.rotationDeg) * t,
		scale: a.scale + (b.scale - a.scale) * t,
		cropPercent,
		status
	};
}

/** Evaluate stabilization pose for a timeline item at an absolute timeline frame. */
export function stabilizationPoseAtFrame(
	item: TimelineItem,
	frame: number,
	fps: number,
	override?: { strength: number; lock: boolean }
): StabilizationPose | null {
	const plan = stabilizationPlanForClip(item, fps, override);
	if (!plan || plan.status === 'unable') return null;
	const sourceSeconds = frameToSourceSeconds(item, frame, fps);
	return stabilizationPoseAtTime(plan, sourceSeconds);
}

/** True when a stabilization pose moves, turns, or zooms the picture. */
export function isActiveStabilizationPose(
	pose: StabilizationPose | null | undefined
): pose is StabilizationPose {
	if (!pose || pose.status === 'unable') return false;
	return (
		Math.abs(pose.tx) > 1e-6 ||
		Math.abs(pose.ty) > 1e-6 ||
		Math.abs(pose.rotationDeg) > 1e-5 ||
		Math.abs(pose.scale - 1) > 1e-5
	);
}

export interface NormalizedPoint {
	x: number;
	y: number;
}

/**
 * Project a normalized source point (0..1) through an active stabilization pose
 * into normalized viewport coordinates (0..1). Used by Follow so tracked items
 * stay aligned on stabilized clips.
 */
export function projectPointThroughStabilization(
	point: NormalizedPoint,
	pose: StabilizationPose | null | undefined,
	aspect: number
): NormalizedPoint {
	if (!isActiveStabilizationPose(pose)) return point;
	const px = (point.x - 0.5) * aspect;
	const py = point.y - 0.5;
	const rad = (pose.rotationDeg * Math.PI) / 180;
	const c = Math.cos(rad);
	const s = Math.sin(rad);
	const rx = c * px - s * py;
	const ry = s * px + c * py;
	const qx = pose.scale * (rx + pose.tx * aspect);
	const qy = pose.scale * (ry + pose.ty);
	return {
		x: 0.5 + qx / aspect,
		y: 0.5 + qy
	};
}

/** Extra source seconds retained on each side of a clip so small extensions stay covered. */
export const STABILIZATION_SLICE_PADDING_SECONDS = 2;

/**
 * True when a stabilized clip's current source range extends beyond the
 * camera-motion samples stored on the clip (for example after dragging its edge out).
 */
export function isStabilizationOutOfMeasuredRange(item: TimelineItem, fps: number): boolean {
	const rawTrack = item.stabilization?.enabled ? item.stabilization.track : undefined;
	if (!rawTrack) return false;
	const track = decodeCameraMotionTrack(rawTrack);
	if (track.samples.length === 0) return false;
	const startA = frameToSourceSeconds(item, item.from, fps);
	const startB = frameToSourceSeconds(
		item,
		item.from + Math.max(0, item.durationInFrames - 1),
		fps
	);
	const spanStart = Math.min(startA, startB);
	const spanEnd = Math.max(startA, startB);
	const firstSample = track.samples[0]!.time;
	const lastSample = track.samples.at(-1)!.time;
	const tolerance = Math.max(0.12, 2 / Math.max(1, track.fps));
	const needsEarlier = firstSample > tolerance && spanStart < firstSample - tolerance;
	const maxEnd = track.duration > 0 ? track.duration : Infinity;
	const needsLater = lastSample < maxEnd - tolerance && spanEnd > lastSample + tolerance;
	return needsEarlier || needsLater;
}
