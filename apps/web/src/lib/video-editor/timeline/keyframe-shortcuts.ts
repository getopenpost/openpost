import type { EditorKeyframe } from './keyframe-editor';

export function adjacentKeyframe(
	keyframes: readonly EditorKeyframe[],
	currentFrame: number,
	direction: 'previous' | 'next'
): EditorKeyframe | undefined {
	// A cut parks the keys before it ahead of the clip's start, where the playhead cannot go.
	const ordered = keyframes
		.filter((keyframe) => keyframe.frame >= 0)
		.toSorted((left, right) => left.frame - right.frame);
	return direction === 'previous'
		? ordered.findLast((keyframe) => keyframe.frame < currentFrame)
		: ordered.find((keyframe) => keyframe.frame > currentFrame);
}

export function keyframeShortcutScopeActive(
	target: EventTarget | null,
	pointerInside: boolean
): boolean {
	return (
		pointerInside ||
		(target instanceof HTMLElement && target.closest('[data-keyframe-shortcuts]') !== null)
	);
}
