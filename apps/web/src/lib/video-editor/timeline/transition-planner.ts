/** Cut-centered transition windows, and how much footage a clip has beyond its cut. */

import type {
	TimelineItem,
	TimelineTransition,
	TransitionBezierPoints,
	TransitionTiming
} from '../project/types';
import { cubicBezier } from './easing';

// Transition timing keeps its own quadratic curves; keyframe easing uses the
// named-curve vocabulary in `./easing`.
function easeIn(progress: number): number {
	return progress * progress;
}

function easeOut(progress: number): number {
	return progress * (2 - progress);
}

function easeInOut(progress: number): number {
	return progress < 0.5 ? 2 * progress * progress : -1 + (4 - 2 * progress) * progress;
}
import {
	getAvailableSourceFrames,
	getSourceProperties,
	sourceToTimelineFrames
} from './utils/source-calculations';
import { hasVariableSpeed, sourceFrameToTimelineOffset } from './source-time-map';

export interface TransitionWindow {
	startFrame: number;
	endFrame: number;
	durationInFrames: number;
	leftPortion: number;
	rightPortion: number;
	cutFrame: number;
}

export interface TransitionPortions {
	leftPortion: number;
	rightPortion: number;
}

export function calculateTransitionProgress(
	localFrame: number,
	durationInFrames: number,
	timing: TransitionTiming = 'linear',
	bezierPoints?: TransitionBezierPoints
): number {
	const maxFrame = Math.max(1, durationInFrames - 1);
	const progress = Math.max(0, Math.min(1, localFrame / maxFrame));
	switch (timing) {
		case 'ease-in':
			return easeIn(progress);
		case 'ease-out':
			return easeOut(progress);
		case 'ease-in-out':
			return easeInOut(progress);
		case 'cubic-bezier':
			return bezierPoints ? cubicBezier(progress, bezierPoints) : progress;
		default:
			return progress;
	}
}

export function calculateTransitionPortions(
	durationInFrames: number,
	alignment: number | undefined
): TransitionPortions {
	const duration = Math.max(1, Math.floor(durationInFrames));
	const normalizedAlignment = Math.min(1, Math.max(0, alignment ?? 0.5));
	const leftPortion = Math.floor(duration * normalizedAlignment);
	return { leftPortion, rightPortion: duration - leftPortion };
}

export function resolveTransitionWindow(
	transition: TimelineTransition,
	left: TimelineItem,
	right: TimelineItem
): TransitionWindow | null {
	const leftEnd = left.from + left.durationInFrames;
	if (left.trackId !== right.trackId || Math.abs(leftEnd - right.from) > 1) return null;
	const cutFrame = right.from;
	const { leftPortion, rightPortion } = calculateTransitionPortions(
		transition.durationInFrames,
		transition.alignment
	);
	return {
		startFrame: cutFrame - leftPortion,
		endFrame: cutFrame + rightPortion,
		durationInFrames: leftPortion + rightPortion,
		leftPortion,
		rightPortion,
		cutFrame
	};
}

/** A clip cannot take part in two scene transitions at the same time. */
export function hasTransitionOverlap(
	candidate: TimelineTransition,
	transitions: readonly TimelineTransition[],
	itemsById: ReadonlyMap<string, TimelineItem>
): boolean {
	const left = itemsById.get(candidate.fromItemId);
	const right = itemsById.get(candidate.toItemId);
	if (!left || !right) return false;
	const window = resolveTransitionWindow(candidate, left, right);
	if (!window) return false;
	return transitions.some((transition) => {
		if (transition.id === candidate.id) return false;
		const otherLeft = itemsById.get(transition.fromItemId);
		const otherRight = itemsById.get(transition.toItemId);
		if (!otherLeft || !otherRight || otherLeft.trackId !== left.trackId) return false;
		const other = resolveTransitionWindow(transition, otherLeft, otherRight);
		return !!other && window.startFrame < other.endFrame && other.startFrame < window.endFrame;
	});
}

/** Legacy conflicting windows retain stored-order priority, consistently for the entire cut. */
export function nonOverlappingTransitions(
	transitions: readonly TimelineTransition[],
	itemsById: ReadonlyMap<string, TimelineItem>
): TimelineTransition[] {
	const accepted: TimelineTransition[] = [];
	for (const transition of transitions) {
		if (!hasTransitionOverlap(transition, accepted, itemsById)) accepted.push(transition);
	}
	return accepted;
}

function getAvailableTransitionHandle(
	item: TimelineItem,
	side: 'start' | 'end',
	timelineFps: number
): number {
	if (
		item.type === 'image' ||
		item.type === 'lottie' ||
		item.type === 'text' ||
		item.type === 'shape'
	)
		return Number.POSITIVE_INFINITY;
	if (item.type !== 'video') return 0;
	const { sourceStart, sourceEnd, sourceDuration, sourceFps, speed } = getSourceProperties(item);
	const effectiveSourceFps = sourceFps ?? timelineFps;
	if (hasVariableSpeed(item)) {
		if (side === 'start') {
			const sourceTarget = item.isReversed ? sourceDuration : 0;
			if (sourceTarget === undefined) return 0;
			return Math.max(0, Math.floor(-sourceFrameToTimelineOffset(item, sourceTarget, timelineFps)));
		}
		const sourceTarget = item.isReversed ? 0 : sourceDuration;
		if (sourceTarget === undefined) return 0;
		return Math.max(
			0,
			Math.floor(sourceFrameToTimelineOffset(item, sourceTarget, timelineFps)) -
				item.durationInFrames
		);
	}
	if (side === 'start') {
		const available = item.isReversed
			? getAvailableSourceFrames(sourceDuration ?? 0, sourceEnd ?? sourceDuration ?? 0)
			: sourceStart;
		return sourceToTimelineFrames(available, speed, effectiveSourceFps, timelineFps);
	}
	const available = item.isReversed
		? sourceStart
		: getAvailableSourceFrames(sourceDuration ?? 0, sourceEnd ?? sourceDuration ?? 0);
	return sourceToTimelineFrames(available, speed, effectiveSourceFps, timelineFps);
}

function isTransitionCut(left: TimelineItem, right: TimelineItem, maxCutGap = 1): boolean {
	const blends = (item: TimelineItem) => item.type === 'video' || item.type === 'image';
	return (
		blends(left) &&
		blends(right) &&
		left.trackId === right.trackId &&
		Math.abs(left.from + left.durationInFrames - right.from) <= maxCutGap
	);
}

export function canPreserveTransition(
	transition: TimelineTransition,
	left: TimelineItem,
	right: TimelineItem,
	maxCutGap = 1
): boolean {
	return (
		isTransitionCut(left, right, maxCutGap) &&
		transition.durationInFrames > 0 &&
		transition.durationInFrames < Math.min(left.durationInFrames, right.durationInFrames)
	);
}

/** Frames of a transition where a clip has no more footage and its edge picture stays. */
export function heldTransitionFrames(
	left: TimelineItem,
	right: TimelineItem,
	durationInFrames: number,
	alignment: number,
	timelineFps: number
): number {
	const { leftPortion, rightPortion } = calculateTransitionPortions(durationInFrames, alignment);
	return (
		Math.max(0, leftPortion - getAvailableTransitionHandle(right, 'start', timelineFps)) +
		Math.max(0, rightPortion - getAvailableTransitionHandle(left, 'end', timelineFps))
	);
}

/** Largest duration the lengths of both clips allow. */
export function getMaxTransitionDuration(left: TimelineItem, right: TimelineItem): number {
	const longest = Math.floor(Math.min(left.durationInFrames, right.durationInFrames)) - 1;
	return longest > 0 && isTransitionCut(left, right) ? longest : 0;
}
