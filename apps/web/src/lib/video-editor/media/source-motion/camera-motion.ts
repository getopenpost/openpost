/**
 * Fast CPU camera-motion estimator for video stabilization.
 *
 * Uses a 3-level grayscale pyramid, grid-distributed Shi-Tomasi corners,
 * coarse-to-fine pyramidal Lucas-Kanade optical flow, and deterministic
 * 2-point RANSAC for 4-DOF similarity motion (dx, dy, rotation, scale).
 * Reuses grayscale and exposure helpers from `source-motion.ts`.
 */
import type { CameraMotionSample, CameraMotionTrack } from '../../motion/types';
import { CHANGED_GREY, exposureChange, greyLevels } from './source-motion';

interface GreyLevel {
	data: Uint8Array;
	width: number;
	height: number;
}

interface FeaturePoint {
	x: number;
	y: number;
}

interface Similarity {
	a: number;
	b: number;
	tx: number;
	ty: number;
}

const PYRAMID_LEVELS = 3;
const GRID_COLS = 6;
const GRID_ROWS = 4;
const MAX_PER_CELL = 4;
const CORNER_THRESHOLD = 180;
const LK_RADIUS = 3;
const LK_ITERS = 5;
const RANSAC_TRIALS = 64;
const RANSAC_INLIER_PX = 1.25;
const MIN_FEATURES = 6;
const MIN_INLIERS = 5;
const CUT_CHANGED_MEDIUM = 42;

/** Downsample a grayscale plane by 2x using a 2x2 box filter. */
function downsample2x(src: Uint8Array, width: number, height: number): GreyLevel {
	const nextW = Math.max(4, width >> 1);
	const nextH = Math.max(4, height >> 1);
	const out = new Uint8Array(nextW * nextH);
	for (let y = 0; y < nextH; y++) {
		const sy = Math.min(height - 2, y * 2);
		const row0 = sy * width;
		const row1 = row0 + width;
		const dstRow = y * nextW;
		for (let x = 0; x < nextW; x++) {
			const sx = Math.min(width - 2, x * 2);
			out[dstRow + x] =
				(src[row0 + sx]! + src[row0 + sx + 1]! + src[row1 + sx]! + src[row1 + sx + 1]! + 2) >> 2;
		}
	}
	return { data: out, width: nextW, height: nextH };
}

function buildPyramid(grey: Uint8Array, width: number, height: number): GreyLevel[] {
	const levels: GreyLevel[] = [{ data: grey, width, height }];
	for (let level = 1; level < PYRAMID_LEVELS; level++) {
		const prev = levels[level - 1]!;
		if (prev.width < 16 || prev.height < 12) break;
		levels.push(downsample2x(prev.data, prev.width, prev.height));
	}
	return levels;
}

/** Detect spatially balanced Shi-Tomasi corners across a coarse grid. */
function detectCorners(grey: Uint8Array, width: number, height: number): FeaturePoint[] {
	const margin = LK_RADIUS + 2;
	if (width <= margin * 2 + 2 || height <= margin * 2 + 2) return [];
	const scores = new Float32Array(width * height);
	for (let y = margin; y < height - margin; y++) {
		const row = y * width;
		for (let x = margin; x < width - margin; x++) {
			let sxx = 0;
			let syy = 0;
			let sxy = 0;
			for (let dy = -1; dy <= 1; dy++) {
				const r = (y + dy) * width;
				for (let dx = -1; dx <= 1; dx++) {
					const idx = r + x + dx;
					const gx = (grey[idx + 1]! - grey[idx - 1]!) * 0.5;
					const gy = (grey[idx + width]! - grey[idx - width]!) * 0.5;
					sxx += gx * gx;
					syy += gy * gy;
					sxy += gx * gy;
				}
			}
			const trace = sxx + syy;
			const diff = sxx - syy;
			const disc = Math.sqrt(diff * diff + 4 * sxy * sxy);
			const minEigen = 0.5 * (trace - disc);
			if (minEigen > CORNER_THRESHOLD) scores[row + x] = minEigen;
		}
	}

	const points: FeaturePoint[] = [];
	const cellW = (width - margin * 2) / GRID_COLS;
	const cellH = (height - margin * 2) / GRID_ROWS;
	const minDistSq = 9;

	for (let gy = 0; gy < GRID_ROWS; gy++) {
		const y0 = Math.floor(margin + gy * cellH);
		const y1 = Math.min(height - margin, Math.floor(margin + (gy + 1) * cellH));
		for (let gx = 0; gx < GRID_COLS; gx++) {
			const x0 = Math.floor(margin + gx * cellW);
			const x1 = Math.min(width - margin, Math.floor(margin + (gx + 1) * cellW));
			const candidates: Array<{ x: number; y: number; score: number }> = [];
			for (let y = y0; y < y1; y++) {
				const row = y * width;
				for (let x = x0; x < x1; x++) {
					const score = scores[row + x]!;
					if (score <= CORNER_THRESHOLD) continue;
					// 3x3 non-maximum suppression keeps corners crisp.
					if (
						score >= scores[row + x - 1]! &&
						score >= scores[row + x + 1]! &&
						score >= scores[row - width + x]! &&
						score >= scores[row + width + x]!
					) {
						candidates.push({ x, y, score });
					}
				}
			}
			candidates.sort((left, right) => right.score - left.score);
			let picked = 0;
			for (const cand of candidates) {
				if (picked >= MAX_PER_CELL) break;
				let close = false;
				for (let i = points.length - picked; i < points.length; i++) {
					const existing = points[i]!;
					const dx = cand.x - existing.x;
					const dy = cand.y - existing.y;
					if (dx * dx + dy * dy < minDistSq) {
						close = true;
						break;
					}
				}
				if (!close) {
					points.push({ x: cand.x, y: cand.y });
					picked++;
				}
			}
		}
	}
	return points;
}

/** Bilinear sample on a grayscale plane with bounds already verified. */
function sampleBilinear(data: Uint8Array, width: number, x: number, y: number): number {
	const x0 = Math.floor(x);
	const y0 = Math.floor(y);
	const fx = x - x0;
	const fy = y - y0;
	const idx = y0 * width + x0;
	const top = data[idx]! + (data[idx + 1]! - data[idx]!) * fx;
	const bot = data[idx + width]! + (data[idx + width + 1]! - data[idx + width]!) * fx;
	return top + (bot - top) * fy;
}

/** Track one point across a pyramid from prevPyr to currPyr using inverse-compositional LK. */
function trackPointPyramid(
	prevPyr: readonly GreyLevel[],
	currPyr: readonly GreyLevel[],
	px: number,
	py: number
): FeaturePoint | null {
	const topLevel = Math.min(prevPyr.length, currPyr.length) - 1;
	let vx = 0;
	let vy = 0;

	for (let level = topLevel; level >= 0; level--) {
		const prev = prevPyr[level]!;
		const curr = currPyr[level]!;
		const scale = 1 / (1 << level);
		const lx = px * scale;
		const ly = py * scale;
		const w = prev.width;
		const h = prev.height;

		if (
			lx < LK_RADIUS + 1 ||
			lx >= w - LK_RADIUS - 2 ||
			ly < LK_RADIUS + 1 ||
			ly >= h - LK_RADIUS - 2
		) {
			if (level === 0) return null;
			vx *= 2;
			vy *= 2;
			continue;
		}

		// Precompute template intensities and spatial gradients on the previous level.
		const winSize = (LK_RADIUS * 2 + 1) * (LK_RADIUS * 2 + 1);
		const tpl = new Float32Array(winSize);
		const gxBuf = new Float32Array(winSize);
		const gyBuf = new Float32Array(winSize);
		let sxx = 0;
		let syy = 0;
		let sxy = 0;
		let k = 0;

		for (let dy = -LK_RADIUS; dy <= LK_RADIUS; dy++) {
			for (let dx = -LK_RADIUS; dx <= LK_RADIUS; dx++) {
				const sx = lx + dx;
				const sy = ly + dy;
				const val = sampleBilinear(prev.data, w, sx, sy);
				const gx =
					(sampleBilinear(prev.data, w, sx + 1, sy) - sampleBilinear(prev.data, w, sx - 1, sy)) *
					0.5;
				const gy =
					(sampleBilinear(prev.data, w, sx, sy + 1) - sampleBilinear(prev.data, w, sx, sy - 1)) *
					0.5;
				tpl[k] = val;
				gxBuf[k] = gx;
				gyBuf[k] = gy;
				sxx += gx * gx;
				syy += gy * gy;
				sxy += gx * gy;
				k++;
			}
		}

		const det = sxx * syy - sxy * sxy;
		if (det < 1e-3) {
			if (level === 0) return null;
			vx *= 2;
			vy *= 2;
			continue;
		}
		const invDet = 1 / det;

		let converged = true;
		for (let iter = 0; iter < LK_ITERS; iter++) {
			const cx = lx + vx;
			const cy = ly + vy;
			if (
				cx < LK_RADIUS + 1 ||
				cx >= w - LK_RADIUS - 2 ||
				cy < LK_RADIUS + 1 ||
				cy >= h - LK_RADIUS - 2
			) {
				converged = false;
				break;
			}
			let bx = 0;
			let by = 0;
			let idx = 0;
			for (let dy = -LK_RADIUS; dy <= LK_RADIUS; dy++) {
				for (let dx = -LK_RADIUS; dx <= LK_RADIUS; dx++) {
					const diff = tpl[idx]! - sampleBilinear(curr.data, w, cx + dx, cy + dy);
					bx += diff * gxBuf[idx]!;
					by += diff * gyBuf[idx]!;
					idx++;
				}
			}
			const stepX = (syy * bx - sxy * by) * invDet;
			const stepY = (sxx * by - sxy * bx) * invDet;
			vx += stepX;
			vy += stepY;
			if (stepX * stepX + stepY * stepY < 1e-4) break;
		}

		if (!converged && level === 0) return null;
		if (level > 0) {
			vx *= 2;
			vy *= 2;
		}
	}

	// Verify photometric match quality at level 0.
	const p0 = prevPyr[0]!;
	const c0 = currPyr[0]!;
	const qx = px + vx;
	const qy = py + vy;
	if (
		qx < LK_RADIUS + 1 ||
		qx >= c0.width - LK_RADIUS - 2 ||
		qy < LK_RADIUS + 1 ||
		qy >= c0.height - LK_RADIUS - 2
	) {
		return null;
	}
	let sad = 0;
	const winCount = (LK_RADIUS * 2 + 1) * (LK_RADIUS * 2 + 1);
	for (let dy = -LK_RADIUS; dy <= LK_RADIUS; dy++) {
		for (let dx = -LK_RADIUS; dx <= LK_RADIUS; dx++) {
			sad += Math.abs(
				sampleBilinear(p0.data, p0.width, px + dx, py + dy) -
					sampleBilinear(c0.data, c0.width, qx + dx, qy + dy)
			);
		}
	}
	if (sad / winCount > 26) return null;
	return { x: qx, y: qy };
}

/** Deterministic PRNG so RANSAC produces identical results across runs. */
function xorshift32(seed: number): () => number {
	let state = seed | 0 || 0x12345678;
	return () => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) / 0x100000000;
	};
}

/** Exact 2-point minimal solver for 4-DOF similarity transform q = [a -b; b a] p + t. */
function solveSimilarity2(
	p1x: number,
	p1y: number,
	q1x: number,
	q1y: number,
	p2x: number,
	p2y: number,
	q2x: number,
	q2y: number
): Similarity | null {
	const dpx = p2x - p1x;
	const dpy = p2y - p1y;
	const d2 = dpx * dpx + dpy * dpy;
	if (d2 < 25) return null;
	const dqx = q2x - q1x;
	const dqy = q2y - q1y;
	const a = (dpx * dqx + dpy * dqy) / d2;
	const b = (dpx * dqy - dpy * dqx) / d2;
	const scale = Math.hypot(a, b);
	if (scale < 0.84 || scale > 1.19) return null;
	if (Math.abs(Math.atan2(b, a)) > 0.35) return null;
	const tx = q1x - (a * p1x - b * p1y);
	const ty = q1y - (b * p1x + a * p1y);
	return { a, b, tx, ty };
}

/** Least-squares similarity refit over a set of centered inlier correspondences. */
function refitSimilarity(
	pairs: ReadonlyArray<{ px: number; py: number; qx: number; qy: number }>,
	indices: readonly number[]
): Similarity | null {
	const n = indices.length;
	if (n < 2) return null;
	let meanPx = 0;
	let meanPy = 0;
	let meanQx = 0;
	let meanQy = 0;
	for (const idx of indices) {
		const pair = pairs[idx]!;
		meanPx += pair.px;
		meanPy += pair.py;
		meanQx += pair.qx;
		meanQy += pair.qy;
	}
	meanPx /= n;
	meanPy /= n;
	meanQx /= n;
	meanQy /= n;

	let numA = 0;
	let numB = 0;
	let denom = 0;
	for (const idx of indices) {
		const pair = pairs[idx]!;
		const px = pair.px - meanPx;
		const py = pair.py - meanPy;
		const qx = pair.qx - meanQx;
		const qy = pair.qy - meanQy;
		numA += px * qx + py * qy;
		numB += px * qy - py * qx;
		denom += px * px + py * py;
	}
	if (denom < 1e-4) return null;
	const a = numA / denom;
	const b = numB / denom;
	const scale = Math.hypot(a, b);
	if (!Number.isFinite(scale) || scale < 0.8 || scale > 1.25) return null;
	const tx = meanQx - (a * meanPx - b * meanPy);
	const ty = meanQy - (b * meanPx + a * meanPy);
	return { a, b, tx, ty };
}

function fitSimilarityRansac(
	pairs: ReadonlyArray<{ px: number; py: number; qx: number; qy: number }>,
	seed: number
): { model: Similarity; inliers: number; meanError: number } | null {
	const n = pairs.length;
	if (n < MIN_INLIERS) return null;
	const rand = xorshift32(seed);
	const threshSq = RANSAC_INLIER_PX * RANSAC_INLIER_PX;
	let bestInliers: number[] = [];

	// Always test pure translation median as candidate 0 (helps on low-rotation pans).
	const dxs = pairs.map((p) => p.qx - p.px).sort((a, b) => a - b);
	const dys = pairs.map((p) => p.qy - p.py).sort((a, b) => a - b);
	const medModel: Similarity = {
		a: 1,
		b: 0,
		tx: dxs[n >> 1]!,
		ty: dys[n >> 1]!
	};
	for (let i = 0; i < n; i++) {
		const pair = pairs[i]!;
		const ex = pair.px + medModel.tx - pair.qx;
		const ey = pair.py + medModel.ty - pair.qy;
		if (ex * ex + ey * ey <= threshSq) bestInliers.push(i);
	}

	for (let trial = 0; trial < RANSAC_TRIALS; trial++) {
		const i1 = Math.floor(rand() * n);
		let i2 = Math.floor(rand() * (n - 1));
		if (i2 >= i1) i2++;
		const p1 = pairs[i1]!;
		const p2 = pairs[i2]!;
		const model = solveSimilarity2(p1.px, p1.py, p1.qx, p1.qy, p2.px, p2.py, p2.qx, p2.qy);
		if (!model) continue;
		const inliers: number[] = [];
		for (let i = 0; i < n; i++) {
			const pair = pairs[i]!;
			const rx = model.a * pair.px - model.b * pair.py + model.tx - pair.qx;
			const ry = model.b * pair.px + model.a * pair.py + model.ty - pair.qy;
			if (rx * rx + ry * ry <= threshSq) inliers.push(i);
		}
		if (inliers.length > bestInliers.length) bestInliers = inliers;
	}

	if (bestInliers.length < MIN_INLIERS) return null;
	const refined = refitSimilarity(pairs, bestInliers);
	if (!refined) return null;

	// Re-count inliers after least-squares refit for clean accuracy.
	const finalInliers: number[] = [];
	let errorSum = 0;
	for (let i = 0; i < n; i++) {
		const pair = pairs[i]!;
		const rx = refined.a * pair.px - refined.b * pair.py + refined.tx - pair.qx;
		const ry = refined.b * pair.px + refined.a * pair.py + refined.ty - pair.qy;
		const errSq = rx * rx + ry * ry;
		if (errSq <= threshSq * 1.44) {
			finalInliers.push(i);
			errorSum += Math.sqrt(errSq);
		}
	}
	if (finalInliers.length < MIN_INLIERS) return null;
	const finalModel = refitSimilarity(pairs, finalInliers) ?? refined;
	return {
		model: finalModel,
		inliers: finalInliers.length,
		meanError: errorSum / finalInliers.length
	};
}

/** Exposure-compensated percent of pixels that changed between two grayscale frames. */
function changedPercent(prev: Uint8Array, curr: Uint8Array): number {
	const exposure = exposureChange(prev, curr);
	let changed = 0;
	const step = prev.length > 8000 ? 2 : 1;
	let total = 0;
	for (let i = 0; i < prev.length; i += step) {
		total++;
		const expected = Math.min(255, prev[i]! * exposure);
		if (Math.abs(curr[i]! - expected) > CHANGED_GREY) changed++;
	}
	return total > 0 ? (changed / total) * 100 : 0;
}

export interface FrameMotionEstimate {
	dx: number;
	dy: number;
	dTheta: number;
	dLogScale: number;
	inliers: number;
	cut: boolean;
	currPyr: GreyLevel[];
}

/** Estimate global similarity motion between two grayscale frames of the same size. */
export function estimateFrameMotion(
	prevGrey: Uint8Array,
	currGrey: Uint8Array,
	width: number,
	height: number,
	frameIndex = 0,
	prevPyrInput?: GreyLevel[]
): FrameMotionEstimate {
	const prevPyr = prevPyrInput ?? buildPyramid(prevGrey, width, height);
	const currPyr = buildPyramid(currGrey, width, height);
	const changed = changedPercent(prevGrey, currGrey);

	const corners = detectCorners(prevGrey, width, height);
	if (corners.length < MIN_FEATURES) {
		return {
			dx: 0,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 0,
			cut: changed >= CUT_CHANGED_MEDIUM,
			currPyr
		};
	}

	const cx = width * 0.5;
	const cy = height * 0.5;
	const pairs: Array<{ px: number; py: number; qx: number; qy: number }> = [];
	for (const corner of corners) {
		const tracked = trackPointPyramid(prevPyr, currPyr, corner.x, corner.y);
		if (!tracked) continue;
		pairs.push({
			px: corner.x - cx,
			py: corner.y - cy,
			qx: tracked.x - cx,
			qy: tracked.y - cy
		});
	}

	const fit = fitSimilarityRansac(pairs, 0x9e3779b9 ^ (frameIndex * 2654435761));
	if (!fit) {
		return {
			dx: 0,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 0,
			cut: changed >= CUT_CHANGED_MEDIUM,
			currPyr
		};
	}

	const inlierRatio = fit.inliers / Math.max(1, corners.length);
	const isCut = changed >= CUT_CHANGED_MEDIUM && inlierRatio < 0.22;
	if (isCut) {
		return { dx: 0, dy: 0, dTheta: 0, dLogScale: 0, inliers: 0, cut: true, currPyr };
	}

	const { a, b, tx, ty } = fit.model;
	return {
		dx: tx / width,
		dy: ty / height,
		dTheta: Math.atan2(b, a),
		dLogScale: Math.log(Math.hypot(a, b)),
		inliers: fit.inliers,
		cut: false,
		currPyr
	};
}

/** Accumulates sequential small grayscale frames into a compact CameraMotionTrack. */
export class CameraMotionMeter {
	private readonly samples: CameraMotionSample[] = [];
	private prevGrey: Uint8Array | null = null;
	private prevPyr: GreyLevel[] | undefined;
	private readonly scratch: Uint8Array;
	private readonly duration: number;

	constructor(
		private readonly workWidth: number,
		private readonly workHeight: number,
		private readonly sourceWidth: number,
		private readonly sourceHeight: number,
		private readonly fps: number,
		duration: number
	) {
		this.scratch = new Uint8Array(workWidth * workHeight);
		this.duration = duration;
	}

	/** Push an RGBA frame at ascending source time. */
	pushRgba(time: number, rgba: Uint8ClampedArray): void {
		const grey = new Uint8Array(this.workWidth * this.workHeight);
		greyLevels(rgba, grey);
		this.pushGrey(time, grey);
	}

	/** Push a grayscale plane (`workWidth * workHeight`) directly, avoiding RGBA conversion. */
	pushGrey(time: number, grey: Uint8Array): void {
		if (!this.prevGrey) {
			this.samples.push({
				time,
				dx: 0,
				dy: 0,
				dTheta: 0,
				dLogScale: 0,
				inliers: 0,
				cut: false
			});
			this.prevGrey = grey.slice();
			this.prevPyr = buildPyramid(this.prevGrey, this.workWidth, this.workHeight);
			return;
		}
		const result = estimateFrameMotion(
			this.prevGrey,
			grey,
			this.workWidth,
			this.workHeight,
			this.samples.length,
			this.prevPyr
		);
		this.samples.push({
			time,
			dx: round6(result.dx),
			dy: round6(result.dy),
			dTheta: round6(result.dTheta),
			dLogScale: round6(result.dLogScale),
			inliers: result.inliers,
			cut: result.cut
		});
		this.prevGrey = grey.slice();
		this.prevPyr = result.currPyr;
	}

	/** Downsample a full-size luma plane directly into working size and measure motion. */
	pushLumaPlane(
		time: number,
		luma: Uint8Array,
		srcWidth: number,
		srcHeight: number,
		srcStride = srcWidth
	): void {
		const { workWidth, workHeight, scratch } = this;
		const stepX = srcWidth / workWidth;
		const stepY = srcHeight / workHeight;
		for (let y = 0; y < workHeight; y++) {
			const sy0 = Math.min(srcHeight - 1, Math.floor(y * stepY));
			const sy1 = Math.min(srcHeight - 1, Math.floor((y + 0.5) * stepY));
			const row0 = sy0 * srcStride;
			const row1 = sy1 * srcStride;
			const dstRow = y * workWidth;
			for (let x = 0; x < workWidth; x++) {
				const sx0 = Math.min(srcWidth - 1, Math.floor(x * stepX));
				const sx1 = Math.min(srcWidth - 1, Math.floor((x + 0.5) * stepX));
				scratch[dstRow + x] =
					(luma[row0 + sx0]! + luma[row0 + sx1]! + luma[row1 + sx0]! + luma[row1 + sx1]! + 2) >> 2;
			}
		}
		this.pushGrey(time, scratch);
	}

	finish(): CameraMotionTrack {
		const lastTime = this.samples.at(-1)?.time ?? 0;
		return {
			version: 1,
			width: this.sourceWidth,
			height: this.sourceHeight,
			fps: this.fps,
			duration: Math.max(this.duration, lastTime),
			samples: this.samples
		};
	}
}

function round6(value: number): number {
	return Math.round(value * 1_000_000) / 1_000_000;
}
