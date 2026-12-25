/**
 * Converts 2D object tracking samples into timeline keyframes for titles,
 * stickers, shapes, blurs/hide areas, and focus zooms.
 */
import type { TimelineItem, VectorKeyframe } from '../project/types';
import type { TrackedFrameBox } from '../media/source-motion/object-tracker';
import { mediaDrawGeometry } from '../media/render-geometry';
import { frameToSourceSeconds } from '../media/render-plan';
import { projectPointThroughStabilization, stabilizationPoseAtFrame } from './stabilize-math';

export interface CanvasFollowPoint {
	/** Absolute timeline frame. */
	frame: number;
	/** Canvas-centered position (matching `item.transform.x / y`). */
	x: number;
	y: number;
	/** Normalized source center (0..1) for focus zooms. */
	sourceX: number;
	sourceY: number;
	lost: boolean;
}

export interface CanvasPoint2D {
	x: number;
	y: number;
}

export interface ZoomFollowKeyframes {
	position: VectorKeyframe[];
	scale: VectorKeyframe[];
}

/**
 * Project a normalized source point (0..1) on `sourceItem` into canvas-centered
 * coordinates (origin at canvas center, matching `TimelineItem.transform.x / y`).
 */
export function sourcePointToCanvasPosition(
	sourceItem: TimelineItem,
	point: CanvasPoint2D,
	frame: number,
	fps: number,
	canvasWidth: number,
	canvasHeight: number
): CanvasPoint2D {
	const srcW = Math.max(1, sourceItem.sourceWidth ?? canvasWidth);
	const srcH = Math.max(1, sourceItem.sourceHeight ?? canvasHeight);
	const pose = stabilizationPoseAtFrame(sourceItem, frame, fps);
	const projected = projectPointThroughStabilization(point, pose, srcW / srcH);
	const geometry = mediaDrawGeometry(sourceItem, srcW, srcH, canvasWidth, canvasHeight);
	const transform = sourceItem.transform ?? {};
	const localX = geometry.mediaRect.x + projected.x * geometry.mediaRect.width - geometry.anchorX;
	const localY = geometry.mediaRect.y + projected.y * geometry.mediaRect.height - geometry.anchorY;
	const sx = (transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1);
	const sy = (transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1);
	const rad = ((transform.rotation ?? 0) * Math.PI) / 180;
	const cos = Math.cos(rad);
	const sin = Math.sin(rad);
	const scaledX = localX * sx;
	const scaledY = localY * sy;
	const worldX = geometry.centerX + scaledX * cos - scaledY * sin;
	const worldY = geometry.centerY + scaledX * sin + scaledY * cos;
	return {
		x: worldX - canvasWidth * 0.5,
		y: worldY - canvasHeight * 0.5
	};
}

/** Interpolate a tracked box sample at `sourceSeconds`. */
function sampleAtSourceTime(
	samples: readonly TrackedFrameBox[],
	sourceSeconds: number
): TrackedFrameBox {
	if (sourceSeconds <= samples[0]!.time) return samples[0]!;
	const last = samples.at(-1)!;
	if (sourceSeconds >= last.time) return last;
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
	const t = span > 1e-6 ? Math.max(0, Math.min(1, (sourceSeconds - a.time) / span)) : 0;
	return {
		time: sourceSeconds,
		x: a.x + (b.x - a.x) * t,
		y: a.y + (b.y - a.y) * t,
		width: a.width + (b.width - a.width) * t,
		height: a.height + (b.height - a.height) * t,
		confidence: Math.min(a.confidence, b.confidence),
		lost: a.lost || b.lost
	};
}

/**
 * Sample canvas positions along `sourceItem` for `[startFrame, endFrame]` (inclusive).
 * Skips redundant nearly-collinear points while always keeping endpoints and lost boundaries.
 */
export function buildCanvasFollowPoints(
	sourceItem: TimelineItem,
	samples: readonly TrackedFrameBox[],
	startFrame: number,
	endFrame: number,
	fps: number,
	canvasWidth: number,
	canvasHeight: number
): CanvasFollowPoint[] {
	if (samples.length === 0 || endFrame < startFrame) return [];
	const dense: CanvasFollowPoint[] = [];
	for (let frame = startFrame; frame <= endFrame; frame++) {
		const sourceTime = frameToSourceSeconds(sourceItem, frame, fps);
		const sample = sampleAtSourceTime(samples, sourceTime);
		const cx = sample.x + sample.width * 0.5;
		const cy = sample.y + sample.height * 0.5;
		const pos = sourcePointToCanvasPosition(
			sourceItem,
			{ x: cx, y: cy },
			frame,
			fps,
			canvasWidth,
			canvasHeight
		);
		dense.push({
			frame,
			x: Math.round(pos.x * 100) / 100,
			y: Math.round(pos.y * 100) / 100,
			sourceX: cx,
			sourceY: cy,
			lost: sample.lost
		});
	}
	return simplifyFollowPoints(dense, 0.35);
}

/** Ramer-Douglas-Peucker simplification keeping endpoints and lost-state transitions. */
function simplifyFollowPoints(
	points: readonly CanvasFollowPoint[],
	tolerancePx: number
): CanvasFollowPoint[] {
	if (points.length <= 2) return [...points];
	const keep = new Uint8Array(points.length);
	keep[0] = 1;
	keep[points.length - 1] = 1;
	for (let i = 1; i < points.length; i++) {
		if (points[i]!.lost !== points[i - 1]!.lost) {
			keep[i - 1] = 1;
			keep[i] = 1;
		}
	}

	const simplifySpan = (from: number, to: number): void => {
		if (to - from <= 1) return;
		const start = points[from]!;
		const end = points[to]!;
		const frameSpan = Math.max(1, end.frame - start.frame);
		let maxDist = 0;
		let splitAt = -1;
		for (let i = from + 1; i < to; i++) {
			const p = points[i]!;
			const t = (p.frame - start.frame) / frameSpan;
			const ix = start.x + (end.x - start.x) * t;
			const iy = start.y + (end.y - start.y) * t;
			const d = Math.hypot(p.x - ix, p.y - iy);
			if (d > maxDist) {
				maxDist = d;
				splitAt = i;
			}
		}
		if (maxDist > tolerancePx && splitAt > from) {
			keep[splitAt] = 1;
			simplifySpan(from, splitAt);
			simplifySpan(splitAt, to);
		}
	};

	let segStart = 0;
	for (let i = 1; i < points.length; i++) {
		if (keep[i]) {
			simplifySpan(segStart, i);
			segStart = i;
		}
	}
	return points.filter((_, idx) => keep[idx] === 1);
}

/**
 * Build coupled position VectorKeyframes for a target item (title, sticker,
 * shape, etc.) overlapping the tracked range, optionally preserving the target's
 * offset from the tracked object at `anchorFrame`.
 */
export function buildTargetPositionKeyframes(
	target: TimelineItem,
	points: readonly CanvasFollowPoint[],
	anchorFrame: number,
	preserveOffset: boolean
): VectorKeyframe[] {
	const itemStart = target.from;
	const itemEnd = target.from + target.durationInFrames - 1;
	const inRange = points.filter((p) => p.frame >= itemStart && p.frame <= itemEnd);
	if (inRange.length === 0) return [];

	let offsetX = 0;
	let offsetY = 0;
	if (preserveOffset) {
		// Find point nearest anchorFrame to preserve initial visual relationship.
		let nearest = inRange[0]!;
		let bestDist = Math.abs(nearest.frame - anchorFrame);
		for (const p of inRange) {
			const d = Math.abs(p.frame - anchorFrame);
			if (d < bestDist) {
				bestDist = d;
				nearest = p;
			}
		}
		offsetX = (target.transform?.x ?? 0) - nearest.x;
		offsetY = (target.transform?.y ?? 0) - nearest.y;
	}

	return inRange.map((p) => ({
		id: crypto.randomUUID(),
		frame: p.frame - target.from,
		value: {
			x: Math.round((p.x + offsetX) * 100) / 100,
			y: Math.round((p.y + offsetY) * 100) / 100
		},
		easing: 'linear'
	}));
}

/**
 * Build position + scale keyframes on the video clip itself to zoom in and
 * follow the tracked object while clamping to canvas edges so no black bars appear.
 */
export function buildZoomFollowKeyframes(
	sourceItem: TimelineItem,
	points: readonly CanvasFollowPoint[],
	zoom: number,
	canvasWidth: number,
	canvasHeight: number
): ZoomFollowKeyframes {
	const safeZoom = Math.max(1.05, Math.min(4, zoom));
	const baseW = sourceItem.transform?.width ?? canvasWidth;
	const baseH = sourceItem.transform?.height ?? canvasHeight;
	const maxOffsetX = Math.max(0, (baseW * safeZoom - canvasWidth) * 0.5);
	const maxOffsetY = Math.max(0, (baseH * safeZoom - canvasHeight) * 0.5);

	const itemStart = sourceItem.from;
	const itemEnd = sourceItem.from + sourceItem.durationInFrames - 1;
	const inRange = points.filter((p) => p.frame >= itemStart && p.frame <= itemEnd);
	if (inRange.length === 0) return { position: [], scale: [] };

	const position: VectorKeyframe[] = inRange.map((p) => {
		const targetX = -(p.sourceX - 0.5) * baseW * safeZoom;
		const targetY = -(p.sourceY - 0.5) * baseH * safeZoom;
		return {
			id: crypto.randomUUID(),
			frame: p.frame - sourceItem.from,
			value: {
				x: Math.round(Math.max(-maxOffsetX, Math.min(maxOffsetX, targetX)) * 100) / 100,
				y: Math.round(Math.max(-maxOffsetY, Math.min(maxOffsetY, targetY)) * 100) / 100
			},
			easing: 'linear'
		};
	});

	const firstLocal = inRange[0]!.frame - sourceItem.from;
	const lastLocal = inRange.at(-1)!.frame - sourceItem.from;
	const scale: VectorKeyframe[] = [
		{
			id: crypto.randomUUID(),
			frame: firstLocal,
			value: { x: safeZoom, y: safeZoom },
			easing: 'linear'
		},
		...(lastLocal > firstLocal
			? [
					{
						id: crypto.randomUUID(),
						frame: lastLocal,
						value: { x: safeZoom, y: safeZoom },
						easing: 'linear' as const
					}
				]
			: [])
	];

	return { position, scale };
}
