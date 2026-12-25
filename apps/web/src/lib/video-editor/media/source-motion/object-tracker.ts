/**
 * Pure 2D object tracker on small grayscale frames for Follow and Hide.
 *
 * Uses multi-scale Zero-Mean Normalized Cross-Correlation (ZNCC) with
 * parabolic sub-pixel refinement, a frozen reference template to prevent drift,
 * a slow adaptive template for gradual appearance changes, loss detection with
 * re-acquisition, and fail-safe box growth for privacy redaction.
 */
import type { HideAreaSample, LostTimeRange, NormalizedBox } from '../../motion/types';
import { simplifySafeHidePath } from '../../motion/compact-track';

export interface GreyFrameSample {
	time: number;
	grey: Uint8Array;
}

export interface TrackedFrameBox extends NormalizedBox {
	time: number;
	/** Match confidence in [-1, 1]; 1 is exact match. */
	confidence: number;
	/** True when the object could not be reliably matched on this frame. */
	lost: boolean;
}

export interface ObjectTrackResult {
	samples: TrackedFrameBox[];
	lostRanges: LostTimeRange[];
}

interface PatchTemplate {
	tw: number;
	th: number;
	/** Zero-mean, unit-L2-norm template values. */
	data: Float32Array;
	valid: boolean;
}

const MIN_PATCH_DIM = 10;
const MAX_PATCH_DIM = 24;
const LOST_SCORE = 0.52;
const REACQUIRE_SCORE = 0.68;
const ADAPT_SCORE = 0.74;
const ADAPT_RATE = 0.12;
const MIN_SCALE = 0.55;
const MAX_SCALE = 1.9;
/** Initial and maximum growth factor applied to a hide box while tracking is lost. */
const HIDE_LOST_GROW_START = 0.16;
const HIDE_LOST_GROW_STEP = 0.015;
const HIDE_LOST_GROW_MAX = 0.36;

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function clampBox(box: NormalizedBox): NormalizedBox {
	const width = clamp(box.width, 0.01, 1);
	const height = clamp(box.height, 0.01, 1);
	const x = clamp(box.x, 0, 1 - width);
	const y = clamp(box.y, 0, 1 - height);
	return { x, y, width, height };
}

function sampleGrey(grey: Uint8Array, width: number, height: number, x: number, y: number): number {
	const cx = clamp(x, 0, width - 1.001);
	const cy = clamp(y, 0, height - 1.001);
	const x0 = Math.floor(cx);
	const y0 = Math.floor(cy);
	const fx = cx - x0;
	const fy = cy - y0;
	const idx = y0 * width + x0;
	const top = grey[idx]! + (grey[idx + 1]! - grey[idx]!) * fx;
	const bot = grey[idx + width]! + (grey[idx + width + 1]! - grey[idx + width]!) * fx;
	return top + (bot - top) * fy;
}

/** Choose compact patch sample dimensions proportional to the box aspect ratio. */
function patchDimensions(boxW: number, boxH: number) {
	const aspect = boxW / Math.max(1, boxH);
	if (aspect >= 1) {
		const tw = Math.round(clamp(boxW, MIN_PATCH_DIM, MAX_PATCH_DIM));
		const th = Math.round(clamp(tw / aspect, MIN_PATCH_DIM, MAX_PATCH_DIM));
		return { tw, th };
	}
	const th = Math.round(clamp(boxH, MIN_PATCH_DIM, MAX_PATCH_DIM));
	const tw = Math.round(clamp(th * aspect, MIN_PATCH_DIM, MAX_PATCH_DIM));
	return { tw, th };
}

/** Extract a zero-mean unit-norm patch centered at (cx, cy) with size (bw, bh). */
function extractTemplate(
	grey: Uint8Array,
	width: number,
	height: number,
	cx: number,
	cy: number,
	bw: number,
	bh: number,
	tw: number,
	th: number
): PatchTemplate {
	const count = tw * th;
	const data = new Float32Array(count);
	const left = cx - bw * 0.5;
	const top = cy - bh * 0.5;
	const stepX = bw / Math.max(1, tw - 1);
	const stepY = bh / Math.max(1, th - 1);

	let sum = 0;
	let k = 0;
	for (let py = 0; py < th; py++) {
		const sy = top + py * stepY;
		for (let px = 0; px < tw; px++) {
			const val = sampleGrey(grey, width, height, left + px * stepX, sy);
			data[k++] = val;
			sum += val;
		}
	}
	const mean = sum / count;
	let normSq = 0;
	for (let i = 0; i < count; i++) {
		const v = data[i]! - mean;
		data[i] = v;
		normSq += v * v;
	}
	// Very flat regions have tiny variance and cannot be distinguished reliably.
	if (normSq < count * 9) {
		return { tw, th, data, valid: false };
	}
	const invNorm = 1 / Math.sqrt(normSq);
	for (let i = 0; i < count; i++) data[i]! *= invNorm;
	return { tw, th, data, valid: true };
}

/** Evaluate ZNCC of candidate window against reference and adaptive templates. */
function scoreCandidate(
	grey: Uint8Array,
	width: number,
	height: number,
	cx: number,
	cy: number,
	bw: number,
	bh: number,
	ref: PatchTemplate,
	cur: PatchTemplate,
	scratch: Float32Array
): number {
	const { tw, th } = ref;
	const count = tw * th;
	const left = cx - bw * 0.5;
	const top = cy - bh * 0.5;
	const stepX = bw / Math.max(1, tw - 1);
	const stepY = bh / Math.max(1, th - 1);

	let sum = 0;
	let k = 0;
	for (let py = 0; py < th; py++) {
		const sy = top + py * stepY;
		for (let px = 0; px < tw; px++) {
			const val = sampleGrey(grey, width, height, left + px * stepX, sy);
			scratch[k++] = val;
			sum += val;
		}
	}
	const mean = sum / count;
	let normSq = 0;
	let dotRef = 0;
	let dotCur = 0;
	const refData = ref.data;
	const curData = cur.data;
	for (let i = 0; i < count; i++) {
		const v = scratch[i]! - mean;
		normSq += v * v;
		dotRef += v * refData[i]!;
		dotCur += v * curData[i]!;
	}
	if (normSq < count * 4) return -1;
	const invNorm = 1 / Math.sqrt(normSq);
	const znccRef = dotRef * invNorm;
	const znccCur = dotCur * invNorm;
	return Math.max(0.65 * znccCur + 0.35 * znccRef, znccRef * 0.96);
}

/** Blend an observed template into the adaptive template, re-normalizing to unit norm. */
function blendTemplate(cur: PatchTemplate, observed: PatchTemplate): void {
	if (!observed.valid) return;
	let normSq = 0;
	for (let i = 0; i < cur.data.length; i++) {
		const next = cur.data[i]! * (1 - ADAPT_RATE) + observed.data[i]! * ADAPT_RATE;
		cur.data[i] = next;
		normSq += next * next;
	}
	if (normSq > 1e-6) {
		const inv = 1 / Math.sqrt(normSq);
		for (let i = 0; i < cur.data.length; i++) cur.data[i]! *= inv;
	}
}

/** Parabolic sub-pixel peak offset given scores at -1, 0, +1. */
function parabolicPeak(left: number, center: number, right: number): number {
	const denom = left - 2 * center + right;
	if (Math.abs(denom) < 1e-6) return 0;
	return clamp((0.5 * (left - right)) / denom, -0.5, 0.5);
}

/** Track one direction starting from anchorIndex along `order` of frame indices. */
function trackDirection(
	frames: readonly GreyFrameSample[],
	order: readonly number[],
	width: number,
	height: number,
	anchorBox: NormalizedBox,
	refTemplate: PatchTemplate,
	results: Map<number, TrackedFrameBox>
): void {
	const curTemplate: PatchTemplate = {
		tw: refTemplate.tw,
		th: refTemplate.th,
		data: refTemplate.data.slice(),
		valid: refTemplate.valid
	};
	const scratch = new Float32Array(refTemplate.tw * refTemplate.th);
	const anchorW = anchorBox.width * width;
	const anchorH = anchorBox.height * height;

	let cx = (anchorBox.x + anchorBox.width * 0.5) * width;
	let cy = (anchorBox.y + anchorBox.height * 0.5) * height;
	let bw = anchorW;
	let bh = anchorH;
	let vx = 0;
	let vy = 0;
	let wasLost = false;
	let stepIndex = 0;

	for (const frameIdx of order) {
		stepIndex++;
		const frame = frames[frameIdx]!;
		if (!refTemplate.valid) {
			results.set(frameIdx, {
				time: frame.time,
				...clampBox({
					x: (cx - bw * 0.5) / width,
					y: (cy - bh * 0.5) / height,
					width: bw / width,
					height: bh / height
				}),
				confidence: 0,
				lost: true
			});
			continue;
		}

		const predX = clamp(cx + (wasLost ? 0 : vx * 0.6), bw * 0.25, width - bw * 0.25);
		const predY = clamp(cy + (wasLost ? 0 : vy * 0.6), bh * 0.25, height - bh * 0.25);

		const baseRadius = Math.max(22, Math.round(Math.max(bw, bh) * 0.45));
		const searchRadius = wasLost
			? Math.min(Math.max(width, height) * 0.45, baseRadius * 2)
			: baseRadius;
		const coarseStep = searchRadius > 36 ? 3 : 2;

		let bestScore = -2;
		let bestX = predX;
		let bestY = predY;

		const minX = Math.max(bw * 0.25, predX - searchRadius);
		const maxX = Math.min(width - bw * 0.25, predX + searchRadius);
		const minY = Math.max(bh * 0.25, predY - searchRadius);
		const maxY = Math.min(height - bh * 0.25, predY + searchRadius);

		// Coarse grid search.
		for (let sy = minY; sy <= maxY; sy += coarseStep) {
			for (let sx = minX; sx <= maxX; sx += coarseStep) {
				const s = scoreCandidate(
					frame.grey,
					width,
					height,
					sx,
					sy,
					bw,
					bh,
					refTemplate,
					wasLost ? refTemplate : curTemplate,
					scratch
				);
				if (s > bestScore) {
					bestScore = s;
					bestX = sx;
					bestY = sy;
				}
			}
		}

		// Fine 1-pixel search around the coarse peak.
		const fineMinX = Math.max(bw * 0.25, bestX - coarseStep);
		const fineMaxX = Math.min(width - bw * 0.25, bestX + coarseStep);
		const fineMinY = Math.max(bh * 0.25, bestY - coarseStep);
		const fineMaxY = Math.min(height - bh * 0.25, bestY + coarseStep);
		let fineX = bestX;
		let fineY = bestY;
		let fineScore = bestScore;

		for (let sy = Math.round(fineMinY); sy <= Math.round(fineMaxY); sy++) {
			for (let sx = Math.round(fineMinX); sx <= Math.round(fineMaxX); sx++) {
				const s = scoreCandidate(
					frame.grey,
					width,
					height,
					sx,
					sy,
					bw,
					bh,
					refTemplate,
					wasLost ? refTemplate : curTemplate,
					scratch
				);
				if (s > fineScore) {
					fineScore = s;
					fineX = sx;
					fineY = sy;
				}
			}
		}

		// Parabolic sub-pixel refinement.
		const sLeft = scoreCandidate(
			frame.grey,
			width,
			height,
			fineX - 1,
			fineY,
			bw,
			bh,
			refTemplate,
			wasLost ? refTemplate : curTemplate,
			scratch
		);
		const sRight = scoreCandidate(
			frame.grey,
			width,
			height,
			fineX + 1,
			fineY,
			bw,
			bh,
			refTemplate,
			wasLost ? refTemplate : curTemplate,
			scratch
		);
		const sUp = scoreCandidate(
			frame.grey,
			width,
			height,
			fineX,
			fineY - 1,
			bw,
			bh,
			refTemplate,
			wasLost ? refTemplate : curTemplate,
			scratch
		);
		const sDown = scoreCandidate(
			frame.grey,
			width,
			height,
			fineX,
			fineY + 1,
			bw,
			bh,
			refTemplate,
			wasLost ? refTemplate : curTemplate,
			scratch
		);

		const subX = fineX + parabolicPeak(sLeft, fineScore, sRight);
		const subY = fineY + parabolicPeak(sUp, fineScore, sDown);

		// Periodic bounded scale check so approaching/receding objects stay framed.
		let nextBw = bw;
		let nextBh = bh;
		if (stepIndex % 3 === 0 && fineScore >= LOST_SCORE) {
			for (const factor of [0.97, 1.03]) {
				const candW = clamp(bw * factor, anchorW * MIN_SCALE, anchorW * MAX_SCALE);
				const candH = clamp(bh * factor, anchorH * MIN_SCALE, anchorH * MAX_SCALE);
				const s = scoreCandidate(
					frame.grey,
					width,
					height,
					subX,
					subY,
					candW,
					candH,
					refTemplate,
					curTemplate,
					scratch
				);
				if (s > fineScore + 0.012) {
					fineScore = s;
					nextBw = candW;
					nextBh = candH;
				}
			}
		}

		const threshold = wasLost ? REACQUIRE_SCORE : LOST_SCORE;
		const outOfFrame =
			subX < bw * 0.1 || subX > width - bw * 0.1 || subY < bh * 0.1 || subY > height - bh * 0.1;
		const lost = fineScore < threshold || outOfFrame;

		if (!lost) {
			vx = wasLost ? 0 : 0.6 * (subX - cx) + 0.4 * vx;
			vy = wasLost ? 0 : 0.6 * (subY - cy) + 0.4 * vy;
			cx = subX;
			cy = subY;
			bw = nextBw;
			bh = nextBh;
			wasLost = false;

			if (fineScore >= ADAPT_SCORE) {
				const observed = extractTemplate(
					frame.grey,
					width,
					height,
					cx,
					cy,
					bw,
					bh,
					refTemplate.tw,
					refTemplate.th
				);
				blendTemplate(curTemplate, observed);
			}
		} else {
			wasLost = true;
			vx *= 0.3;
			vy *= 0.3;
		}

		results.set(frameIdx, {
			time: frame.time,
			...clampBox({
				x: (cx - bw * 0.5) / width,
				y: (cy - bh * 0.5) / height,
				width: bw / width,
				height: bh / height
			}),
			confidence: Math.round(clamp(fineScore, -1, 1) * 1000) / 1000,
			lost
		});
	}
}

/** Collect contiguous lost intervals from sorted tracked samples. */
export function collectLostRanges(
	samples: readonly { time: number; lost?: boolean }[]
): LostTimeRange[] {
	const ranges: LostTimeRange[] = [];
	let current: LostTimeRange | null = null;
	for (const sample of samples) {
		if (sample.lost) {
			if (!current) current = { start: sample.time, end: sample.time };
			else current.end = sample.time;
		} else if (current) {
			ranges.push(current);
			current = null;
		}
	}
	if (current) ranges.push(current);
	return ranges;
}

/**
 * Track `anchorBox` forward and backward across `frames` from `anchorIndex`.
 * Returns one box per frame in ascending order plus any lost ranges.
 */
export function trackBoxAcrossFrames(
	frames: readonly GreyFrameSample[],
	width: number,
	height: number,
	anchorIndex: number,
	anchorBox: NormalizedBox
): ObjectTrackResult {
	if (frames.length === 0) return { samples: [], lostRanges: [] };
	const safeAnchor = clamp(Math.round(anchorIndex), 0, frames.length - 1);
	const box = clampBox(anchorBox);
	const bw = Math.max(4, box.width * width);
	const bh = Math.max(4, box.height * height);
	const cx = (box.x + box.width * 0.5) * width;
	const cy = (box.y + box.height * 0.5) * height;
	const { tw, th } = patchDimensions(bw, bh);
	const refTemplate = extractTemplate(
		frames[safeAnchor]!.grey,
		width,
		height,
		cx,
		cy,
		bw,
		bh,
		tw,
		th
	);

	const byIndex = new Map<number, TrackedFrameBox>();
	byIndex.set(safeAnchor, {
		time: frames[safeAnchor]!.time,
		...box,
		confidence: refTemplate.valid ? 1 : 0,
		lost: !refTemplate.valid
	});

	const forward: number[] = [];
	for (let i = safeAnchor + 1; i < frames.length; i++) forward.push(i);
	if (forward.length > 0) {
		trackDirection(frames, forward, width, height, box, refTemplate, byIndex);
	}

	const backward: number[] = [];
	for (let i = safeAnchor - 1; i >= 0; i--) backward.push(i);
	if (backward.length > 0) {
		trackDirection(frames, backward, width, height, box, refTemplate, byIndex);
	}

	const samples = frames.map((_, index) => byIndex.get(index)!);
	return { samples, lostRanges: collectLostRanges(samples) };
}

export interface SafeHidePathResult {
	path: HideAreaSample[];
	lostRanges: LostTimeRange[];
}

/**
 * Build a fail-safe redaction path from tracked samples.
 * Every frame is guaranteed to have a valid box; whenever tracking fails, the
 * last confident box is held and gradually grown so the hidden subject never leaks.
 */
export function buildSafeHidePath(
	samples: readonly TrackedFrameBox[],
	fallbackBox: NormalizedBox,
	fallbackRange?: { start: number; end: number }
): SafeHidePathResult {
	if (samples.length === 0) {
		const base = clampBox(fallbackBox);
		const cx = base.x + base.width * 0.5;
		const cy = base.y + base.height * 0.5;
		const nextW = Math.min(1, base.width * (1 + HIDE_LOST_GROW_MAX));
		const nextH = Math.min(1, base.height * (1 + HIDE_LOST_GROW_MAX));
		const grown = clampBox({
			x: cx - nextW * 0.5,
			y: cy - nextH * 0.5,
			width: nextW,
			height: nextH
		});
		const start = fallbackRange ? Math.min(fallbackRange.start, fallbackRange.end) : 0;
		const end = fallbackRange ? Math.max(fallbackRange.start, fallbackRange.end) : start;
		const entry = {
			x: round5(grown.x),
			y: round5(grown.y),
			width: round5(grown.width),
			height: round5(grown.height),
			lost: true
		};
		const path: HideAreaSample[] =
			end > start + 1e-4
				? [
						{ time: start, ...entry },
						{ time: end, ...entry }
					]
				: [{ time: start, ...entry }];
		return {
			path,
			lostRanges: [{ start, end }]
		};
	}
	let lastGood: NormalizedBox = clampBox(fallbackBox);
	// Seed lastGood from the first confident sample if available.
	const firstGood = samples.find((s) => !s.lost);
	if (firstGood) lastGood = clampBox(firstGood);

	let lostStreak = 0;
	const path: HideAreaSample[] = [];
	for (const sample of samples) {
		if (!sample.lost) {
			lostStreak = 0;
			lastGood = clampBox(sample);
			path.push({
				time: sample.time,
				x: round5(lastGood.x),
				y: round5(lastGood.y),
				width: round5(lastGood.width),
				height: round5(lastGood.height)
			});
			continue;
		}
		const grow = Math.min(
			HIDE_LOST_GROW_MAX,
			HIDE_LOST_GROW_START + lostStreak * HIDE_LOST_GROW_STEP
		);
		lostStreak++;
		const cx = lastGood.x + lastGood.width * 0.5;
		const cy = lastGood.y + lastGood.height * 0.5;
		const nextW = Math.min(1, lastGood.width * (1 + grow));
		const nextH = Math.min(1, lastGood.height * (1 + grow));
		const grown = clampBox({
			x: cx - nextW * 0.5,
			y: cy - nextH * 0.5,
			width: nextW,
			height: nextH
		});
		path.push({
			time: sample.time,
			x: round5(grown.x),
			y: round5(grown.y),
			width: round5(grown.width),
			height: round5(grown.height),
			lost: true
		});
	}
	const simplified = simplifySafeHidePath(path);
	return { path: simplified, lostRanges: collectLostRanges(path) };
}

function round5(value: number): number {
	return Math.round(value * 100_000) / 100_000;
}
