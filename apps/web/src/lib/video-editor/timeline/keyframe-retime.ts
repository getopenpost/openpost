/**
 * Framework-free keyframe retime planning shared by drag previews and committed
 * timeline actions.
 *
 * Translate moves a selection by one shared delta, stopping at unselected lane
 * neighbours, clip edges and transition ranges. Scale stretches or compresses
 * it around an anchor frame: each movable keyframe maps to
 * `anchor + (frame - anchor) * scale`, preserving values and easing because only
 * frames change. Adapted from FreeCut (MIT) dope-sheet and timing-strip math.
 */

import type { KeyframeProperty } from '#lib/video-editor/project/types.ts';
import { keyframeIdentity, type EditorKeyframe } from './keyframe-editor';

export interface BlockedFrameRange {
	start: number;
	end: number;
}

export interface TranslateRetimePreview {
	frames: ReadonlyMap<string, number>;
	appliedDeltaFrames: number;
}

export function buildTranslateRetimePreview({
	keyframes,
	selectionIds,
	lockedProperties,
	requestedDeltaFrames,
	totalFrames,
	blockedRanges
}: {
	keyframes: readonly EditorKeyframe[];
	selectionIds: ReadonlySet<string>;
	lockedProperties: ReadonlySet<KeyframeProperty>;
	requestedDeltaFrames: number;
	totalFrames: number;
	blockedRanges: readonly BlockedFrameRange[];
}): TranslateRetimePreview {
	const movable = keyframes.filter(
		(keyframe) =>
			selectionIds.has(keyframeIdentity(keyframe)) && !lockedProperties.has(keyframe.property)
	);
	if (movable.length === 0 || requestedDeltaFrames === 0) {
		return { frames: new Map(), appliedDeltaFrames: 0 };
	}

	let minDelta = -Infinity;
	let maxDelta = Infinity;
	const maxFrame = Math.max(0, Math.round(totalFrames) - 1);
	for (const selected of movable) {
		minDelta = Math.max(minDelta, -selected.frame);
		maxDelta = Math.min(maxDelta, maxFrame - selected.frame);
		const lane = keyframes
			.filter((keyframe) => keyframe.property === selected.property)
			.toSorted((left, right) => left.frame - right.frame);
		const index = lane.findIndex(
			(keyframe) => keyframeIdentity(keyframe) === keyframeIdentity(selected)
		);
		for (let previous = index - 1; previous >= 0; previous--) {
			const candidate = lane[previous];
			if (!candidate || selectionIds.has(keyframeIdentity(candidate))) continue;
			minDelta = Math.max(minDelta, candidate.frame + 1 - selected.frame);
			break;
		}
		for (let next = index + 1; next < lane.length; next++) {
			const candidate = lane[next];
			if (!candidate || selectionIds.has(keyframeIdentity(candidate))) continue;
			maxDelta = Math.min(maxDelta, candidate.frame - 1 - selected.frame);
			break;
		}
	}

	const constrained = Math.max(minDelta, Math.min(maxDelta, Math.round(requestedDeltaFrames)));
	const allowed = movable.map((keyframe) => {
		const target = clampAwayFromBlockedRanges(
			keyframe.frame + constrained,
			keyframe.frame,
			blockedRanges
		);
		return Math.max(0, Math.min(maxFrame, target)) - keyframe.frame;
	});
	const commonDelta =
		constrained > 0 ? Math.min(...allowed) : constrained < 0 ? Math.max(...allowed) : 0;
	return {
		frames: new Map(
			movable.map((keyframe) => [keyframeIdentity(keyframe), keyframe.frame + commonDelta])
		),
		appliedDeltaFrames: commonDelta
	};
}

export interface ScaleRetimePreview {
	frames: ReadonlyMap<string, number>;
	appliedScale: number;
}

const BISECTION_STEPS = 32;

export function buildScaleRetimePreview({
	keyframes,
	selectionIds,
	lockedProperties,
	anchorFrame,
	requestedScale,
	totalFrames,
	blockedRanges
}: {
	keyframes: readonly EditorKeyframe[];
	selectionIds: ReadonlySet<string>;
	lockedProperties: ReadonlySet<KeyframeProperty>;
	anchorFrame: number;
	requestedScale: number;
	totalFrames: number;
	blockedRanges: readonly BlockedFrameRange[];
}): ScaleRetimePreview {
	const movable = keyframes.filter(
		(keyframe) =>
			selectionIds.has(keyframeIdentity(keyframe)) && !lockedProperties.has(keyframe.property)
	);
	if (movable.length === 0 || !Number.isFinite(requestedScale) || requestedScale <= 0) {
		return { frames: new Map(), appliedScale: 1 };
	}
	if (requestedScale === 1) {
		return { frames: new Map(), appliedScale: 1 };
	}
	const maxFrame = Math.max(0, Math.round(totalFrames) - 1);
	if (!framesValid(keyframes, movable, selectionIds, anchorFrame, 1, maxFrame, blockedRanges)) {
		return { frames: new Map(), appliedScale: 1 };
	}
	if (
		framesValid(
			keyframes,
			movable,
			selectionIds,
			anchorFrame,
			requestedScale,
			maxFrame,
			blockedRanges
		)
	) {
		return {
			frames: new Map(
				movable.map((keyframe) => [
					keyframeIdentity(keyframe),
					Math.round(anchorFrame + (keyframe.frame - anchorFrame) * requestedScale)
				])
			),
			appliedScale: requestedScale
		};
	}
	let low: number;
	let high: number;
	if (requestedScale >= 1) {
		low = 1;
		high = requestedScale;
	} else {
		low = requestedScale;
		high = 1;
	}
	for (let step = 0; step < BISECTION_STEPS; step++) {
		const mid = (low + high) / 2;
		if (framesValid(keyframes, movable, selectionIds, anchorFrame, mid, maxFrame, blockedRanges)) {
			if (requestedScale >= 1) low = mid;
			else high = mid;
		} else if (requestedScale >= 1) {
			high = mid;
		} else {
			low = mid;
		}
	}
	const appliedScale = requestedScale >= 1 ? low : high;
	return {
		frames: new Map(
			movable.map((keyframe) => [
				keyframeIdentity(keyframe),
				Math.round(anchorFrame + (keyframe.frame - anchorFrame) * appliedScale)
			])
		),
		appliedScale
	};
}

function framesValid(
	keyframes: readonly EditorKeyframe[],
	movable: readonly EditorKeyframe[],
	selectionIds: ReadonlySet<string>,
	anchorFrame: number,
	scale: number,
	maxFrame: number,
	blockedRanges: readonly BlockedFrameRange[]
): boolean {
	const mapped = new Map<string, number>();
	for (const keyframe of movable) {
		const frame = Math.round(anchorFrame + (keyframe.frame - anchorFrame) * scale);
		if (frame < 0 || frame > maxFrame) return false;
		if (blockedRanges.some((range) => frame >= range.start && frame < range.end)) return false;
		mapped.set(keyframeIdentity(keyframe), frame);
	}
	const frameOf = (keyframe: EditorKeyframe): number =>
		mapped.get(keyframeIdentity(keyframe)) ?? keyframe.frame;
	const byProperty = new Map<KeyframeProperty, EditorKeyframe[]>();
	for (const keyframe of keyframes) {
		const group = byProperty.get(keyframe.property) ?? [];
		group.push(keyframe);
		byProperty.set(keyframe.property, group);
	}
	for (const lane of byProperty.values()) {
		// A scaled key must never cross, or land on, an unmoved lane neighbor:
		// stretching past a transition hold or a cut point would reorder the lane.
		for (const moved of lane) {
			if (!mapped.has(keyframeIdentity(moved))) continue;
			for (const fixed of lane) {
				if (mapped.has(keyframeIdentity(fixed))) continue;
				const before = Math.sign(fixed.frame - moved.frame);
				const after = Math.sign(frameOf(fixed) - frameOf(moved));
				if (before !== 0 && before !== after) return false;
			}
		}
		const sorted = [...lane].toSorted((left, right) => frameOf(left) - frameOf(right));
		for (let index = 1; index < sorted.length; index++) {
			const previous = sorted[index - 1];
			const current = sorted[index];
			if (!previous || !current) continue;
			const previousMoved = mapped.has(keyframeIdentity(previous));
			const currentMoved = mapped.has(keyframeIdentity(current));
			if (!previousMoved && !currentMoved) continue;
			if (frameOf(current) - frameOf(previous) < 1) return false;
		}
	}
	return true;
}

function clampAwayFromBlockedRanges(
	frame: number,
	initialFrame: number,
	blockedRanges: readonly BlockedFrameRange[]
): number {
	let candidate = frame;
	let changed = true;
	while (changed) {
		changed = false;
		for (const range of blockedRanges) {
			if (candidate < range.start || candidate >= range.end) continue;
			if (initialFrame < range.start) candidate = range.start - 1;
			else if (initialFrame >= range.end) candidate = range.end;
			else {
				candidate = candidate - range.start < range.end - candidate ? range.start - 1 : range.end;
			}
			changed = true;
		}
	}
	return candidate;
}
