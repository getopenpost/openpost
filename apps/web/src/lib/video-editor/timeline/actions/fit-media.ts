/** How a clip's size, crop and length follow the file it shows. */
import type { CropSettings, TimelineItem } from '../../project/types';

const CROP_KEYFRAME_PROPERTIES = ['cropTop', 'cropRight', 'cropBottom', 'cropLeft'] as const;

export function scaledCrop(
	crop: CropSettings | undefined,
	scaleX: number,
	scaleY = scaleX
): CropSettings | undefined {
	if (!crop || (scaleX === 1 && scaleY === 1)) return crop;
	const softnessScale = (scaleX + scaleY) / 2;
	return {
		...crop,
		top: crop.top * scaleY,
		right: crop.right * scaleX,
		bottom: crop.bottom * scaleY,
		left: crop.left * scaleX,
		...(crop.softness !== undefined && { softness: crop.softness * softnessScale })
	};
}

export function scaledCropKeyframes(
	keyframes: TimelineItem['keyframes'],
	scaleX: number,
	scaleY = scaleX
): TimelineItem['keyframes'] {
	if (!keyframes || (scaleX === 1 && scaleY === 1)) return keyframes;
	let changed = false;
	const next = { ...keyframes };
	for (const property of CROP_KEYFRAME_PROPERTIES) {
		const track = next[property];
		if (!track) continue;
		const scale = property === 'cropTop' || property === 'cropBottom' ? scaleY : scaleX;
		next[property] = { ...track, values: track.values.map((value) => value * scale) };
		changed = true;
	}
	return changed ? next : keyframes;
}

export function fittedTransform(
	transform: TimelineItem['transform'],
	width: number | undefined,
	height: number | undefined
): TimelineItem['transform'] {
	if (!transform?.width || !transform.height || !width || !height) return undefined;
	const fit = Math.min(transform.width / width, transform.height / height);
	return {
		...transform,
		width: Math.round(width * fit),
		height: Math.round(height * fit)
	};
}

/**
 * Timeline frames a file can fill. Counted from its whole source frames, because WebM and others
 * store their length in milliseconds and 190 frames would read as 189.99.
 */
export function availableFrames(
	sourceFrames: number,
	sourceFps: number,
	fps: number,
	speed: number
): number {
	return Math.max(1, Math.floor((sourceFrames / sourceFps / speed) * fps + 1e-6));
}
