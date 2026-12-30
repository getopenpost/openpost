/*
 * Animation is stored in frames counted from its clip's start. Anything that moves that start,
 * such as a cut or added time, rewrites those frames here so the motion stays where it was.
 */
import type { ItemKeyframes, KeyframeProperty, TimelineItem } from '../project/types';

/** New frames for one animated property, given its frames and whether its value holds after each. */
export type FrameMap = (frames: readonly number[], holds: readonly boolean[]) => number[];

type Animation = Pick<TimelineItem, 'keyframes' | 'vectorKeyframes' | 'motionLayers'>;

/** Rewrite the frames of every animated property. The patch is empty for a still clip. */
export function mapAnimationFrames(item: TimelineItem, map: FrameMap): Animation {
	const patch: Animation = {};
	if (item.keyframes) {
		const keyframes: ItemKeyframes = {};
		for (const [property, track] of Object.entries(item.keyframes)) {
			if (!track) continue;
			// SAFETY: ItemKeyframes only permits KeyframeProperty keys.
			keyframes[property as KeyframeProperty] = {
				...track,
				frames: map(
					track.frames,
					track.values.map((value, index) => value === track.values[index + 1])
				)
			};
		}
		patch.keyframes = keyframes;
	}
	if (item.vectorKeyframes)
		patch.vectorKeyframes = Object.fromEntries(
			Object.entries(item.vectorKeyframes).map(([property, keys = []]) => {
				const frames = map(
					keys.map((key) => key.frame),
					keys.map((key, index) => {
						const next = keys[index + 1];
						return (
							!!next &&
							key.value.x === next.value.x &&
							key.value.y === next.value.y &&
							!key.spatial &&
							!next.spatial
						);
					})
				);
				return [property, keys.map((key, index) => ({ ...key, frame: frames[index]! }))];
			})
		);
	if (item.motionLayers)
		patch.motionLayers = item.motionLayers.map((layer) => ({
			...layer,
			tracks: layer.tracks.map((track) => {
				const keys = track.keyframes;
				const frames = map(
					keys.map((key) => key.frame),
					keys.map((key, index) => key.value === keys[index + 1]?.value)
				);
				return {
					...track,
					keyframes: keys.map((key, index) => ({
						...key,
						frame: frames[index]!
					}))
				};
			})
		}));
	return patch;
}

/** Keep motion in place when a clip's start moves later by `frames`, or earlier when negative. */
export function shiftAnimation(item: TimelineItem, frames: number): Animation {
	return mapAnimationFrames(item, (own) => own.map((frame) => frame - frames));
}
