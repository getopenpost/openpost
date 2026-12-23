/** Where things move in a few frames of one shot, so a small picture can show that and leave the room out. */
import {
	CHANGED_GREY,
	exposureChange
} from '#lib/video-editor/media/source-motion/source-motion.ts';

/** Shares of the picture, from 0 to 1. */
export interface Crop {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const FULL_PICTURE: Crop = { x: 0, y: 0, width: 1, height: 1 };

/** Of the picture's height, on every side: a hand can reach further between two frames. */
const PADDING = 0.06;
/** Of the picture's height. Closer than this, a gesture loses the person who makes it. */
const SMALLEST_EDGE = 0.6;
/** The strongest change is measured on this share of the picture, about the size of an arm. */
const STRONG_SHARE = 0.01;
/** Of the strongest change. Daylight that drifts over a wall stays under it, a person does not. */
const CLEAR_CHANGE = 0.4;
/** Of the nine pixels around one. Fewer are noise or a hard edge that trembles. */
const CHANGED_NEIGHBOURS = 4;

/** Which pixels clearly differ between any two frames, after a change of the camera's exposure is removed. */
function changedPixels(frames: readonly Uint8Array[]): Uint8Array {
	const first = frames[0]!;
	const darkest = first.slice();
	const lightest = first.slice();
	for (const frame of frames.slice(1)) {
		const exposure = exposureChange(frame, first);
		for (let pixel = 0; pixel < frame.length; pixel++) {
			// White stays white, whatever the exposure does.
			const grey = frame[pixel] === 255 ? first[pixel]! : Math.min(255, frame[pixel]! * exposure);
			if (grey < darkest[pixel]!) darkest[pixel] = grey;
			if (grey > lightest[pixel]!) lightest[pixel] = grey;
		}
	}
	const change = lightest.map((grey, pixel) => grey - darkest[pixel]!);
	const strongest = change.toSorted().at(-Math.ceil(change.length * STRONG_SHARE))!;
	const clear = Math.max(CHANGED_GREY, strongest * CLEAR_CHANGE);
	return change.map((amount) => (amount > clear ? 1 : 0));
}

function widen(start: number, size: number, target: number, limit: number): [number, number] {
	const grown = Math.min(limit, Math.max(size, target));
	return [Math.min(limit - grown, Math.max(0, start - (grown - size) / 2)), grown];
}

/**
 * The smallest picture that holds everything that moves between these grey
 * frames, with some room around it. All of it when nothing or everything moves.
 */
export function movementCrop(frames: readonly Uint8Array[], width: number, height: number): Crop {
	if (frames.length < 2) return FULL_PICTURE;
	const changed = changedPixels(frames);
	let [left, right, top, bottom] = [width, -1, height, -1];
	for (let y = 1; y < height - 1; y++)
		for (let x = 1; x < width - 1; x++) {
			let near = 0;
			for (let row = y - 1; row <= y + 1; row++)
				for (let column = x - 1; column <= x + 1; column++) near += changed[row * width + column]!;
			if (near < CHANGED_NEIGHBOURS) continue;
			left = Math.min(left, x - 1);
			right = Math.max(right, x + 1);
			top = Math.min(top, y - 1);
			bottom = Math.max(bottom, y + 1);
		}
	if (right < 0) return FULL_PICTURE;
	const room = 2 * PADDING * height;
	const smallest = SMALLEST_EDGE * height;
	const [x, wide] = widen(
		left,
		right + 1 - left,
		Math.max(smallest, right + 1 - left + room),
		width
	);
	const [y, high] = widen(
		top,
		bottom + 1 - top,
		Math.max(smallest, bottom + 1 - top + room),
		height
	);
	return { x: x / width, y: y / height, width: wide / width, height: high / height };
}

/** The crop with room added at the sides until it is at least `aspect` wide, where the picture allows. */
export function widenToAspect(crop: Crop, aspect: number, pictureAspect: number): Crop {
	const [x, width] = widen(crop.x, crop.width, (crop.height * aspect) / pictureAspect, 1);
	return { ...crop, x, width };
}
