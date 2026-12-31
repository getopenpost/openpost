/*
 * Animation is stored in frames counted from its clip's start. Anything that moves that start or
 * adds time inside the clip rewrites those frames here, so motion stays where it was.
 */
import type {
	ItemKeyframes,
	ItemVectorKeyframes,
	KeyframeProperty,
	KeyframeTrack,
	TimelineItem,
	VectorKeyframe
} from '../project/types';

type Animation = Pick<TimelineItem, 'keyframes' | 'vectorKeyframes' | 'motionLayers'>;

interface TrackEdit {
	scalar: (track: KeyframeTrack) => KeyframeTrack;
	vector: (keys: readonly VectorKeyframe[]) => VectorKeyframe[];
	layer: <Key extends { id: string; frame: number }>(keys: readonly Key[]) => Key[];
}

/** Apply one edit to every animated property. The patch is empty for a still clip. */
function editAnimation(item: TimelineItem, edit: TrackEdit): Animation {
	const patch: Animation = {};
	if (item.keyframes) {
		const keyframes: ItemKeyframes = {};
		for (const [property, track] of Object.entries(item.keyframes)) {
			if (!track) continue;
			// SAFETY: ItemKeyframes only permits KeyframeProperty keys.
			keyframes[property as KeyframeProperty] = edit.scalar(track);
		}
		patch.keyframes = keyframes;
	}
	if (item.vectorKeyframes) {
		const vectors: ItemVectorKeyframes = {};
		for (const property of ['position', 'scale', 'anchor'] as const) {
			const keys = item.vectorKeyframes[property];
			if (keys) vectors[property] = edit.vector(keys);
		}
		patch.vectorKeyframes = vectors;
	}
	if (item.motionLayers)
		patch.motionLayers = item.motionLayers.map((layer) => ({
			...layer,
			tracks: layer.tracks.map((track) => ({ ...track, keyframes: edit.layer(track.keyframes) }))
		}));
	return patch;
}

/** Move every key to `map` of its frame. */
export function mapAnimationFrames(item: TimelineItem, map: (frame: number) => number): Animation {
	const move = <Key extends { frame: number }>(keys: readonly Key[]) =>
		keys.map((key) => ({ ...key, frame: map(key.frame) }));
	return editAnimation(item, {
		scalar: (track) => ({ ...track, frames: track.frames.map(map) }),
		vector: move,
		layer: move
	});
}

/** Keep motion in place when a clip's start moves later by `frames`, or earlier when negative. */
export function shiftAnimation(item: TimelineItem, frames: number): Animation {
	return mapAnimationFrames(item, (frame) => frame - frames);
}

/**
 * Make room for `frames` more inside a clip at local frame `at`: what is on screen there stays,
 * and later motion comes that much later. A motion running through `at` slows down instead.
 */
export function holdAnimation(item: TimelineItem, at: number, frames: number): Animation {
	const later = (frame: number) => (frame >= at ? frame + frames : frame);
	/** Where a key sits exactly at the hold with more to come, its value has to last through it. */
	const heldKey = (own: readonly number[]) => {
		const index = own.lastIndexOf(at);
		return index >= 0 && index < own.length - 1 ? index : -1;
	};
	return editAnimation(item, {
		scalar: (track) => {
			const index = heldKey(track.frames);
			if (index < 0) return { ...track, frames: track.frames.map(later) };
			const twice = <Value>(values: readonly Value[], copy?: Value) => [
				...values.slice(0, index + 1),
				copy ?? values[index]!,
				...values.slice(index + 1)
			];
			return {
				...track,
				frames: [
					...track.frames.slice(0, index + 1),
					at + frames,
					...track.frames.slice(index + 1).map(later)
				],
				values: twice(track.values),
				...(track.ids && { ids: twice(track.ids, crypto.randomUUID()) }),
				...(track.easings && { easings: twice(track.easings) }),
				...(track.easingConfigs && { easingConfigs: twice(track.easingConfigs) }),
				...(track.sources && { sources: twice(track.sources) })
			};
		},
		vector: (keys) => {
			const held = holdKeys(keys, heldKey(keys.map((key) => key.frame)), at + frames, later);
			// A curved path must not swing out and back while it waits.
			return held.map((key, index) => {
				const previous = held[index - 1];
				const next = held[index + 1];
				const still = (other: VectorKeyframe | undefined) =>
					other && other.value.x === key.value.x && other.value.y === key.value.y;
				if (!key.spatial || (!still(previous) && !still(next))) return key;
				return {
					...key,
					spatial: {
						inTangent: still(previous) ? { x: 0, y: 0 } : key.spatial.inTangent,
						outTangent: still(next) ? { x: 0, y: 0 } : key.spatial.outTangent
					}
				};
			});
		},
		layer: (keys) => holdKeys(keys, heldKey(keys.map((key) => key.frame)), at + frames, later)
	});
}

function holdKeys<Key extends { id: string; frame: number }>(
	keys: readonly Key[],
	index: number,
	until: number,
	later: (frame: number) => number
): Key[] {
	if (index < 0) return keys.map((key) => ({ ...key, frame: later(key.frame) }));
	return [
		...keys.slice(0, index + 1),
		{ ...keys[index]!, id: crypto.randomUUID(), frame: until },
		...keys.slice(index + 1).map((key) => ({ ...key, frame: later(key.frame) }))
	];
}

/** Whether nothing animates through local frame `at`, so the picture can stay there longer. */
export function isStillAt(item: TimelineItem, at: number): boolean {
	const still = (frames: readonly number[], same: (left: number, right: number) => boolean) => {
		const right = frames.findIndex((frame) => frame > at);
		return right < 1 || frames[right - 1] === at || same(right - 1, right);
	};
	return (
		Object.values(item.keyframes ?? {}).every(
			(track) =>
				!track || still(track.frames, (left, right) => track.values[left] === track.values[right])
		) &&
		Object.values(item.vectorKeyframes ?? {}).every((keys = []) =>
			still(
				keys.map((key) => key.frame),
				(left, right) =>
					keys[left]!.value.x === keys[right]!.value.x &&
					keys[left]!.value.y === keys[right]!.value.y &&
					!keys[left]!.spatial &&
					!keys[right]!.spatial
			)
		) &&
		(item.motionLayers ?? []).every((layer) =>
			layer.tracks.every(({ keyframes }) =>
				still(
					keyframes.map((key) => key.frame),
					(left, right) => keyframes[left]!.value === keyframes[right]!.value
				)
			)
		)
	);
}
