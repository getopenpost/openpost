/*
 * How long a pause already sounds at one place of an edit. Word times end late and cuts keep a
 * little quiet, so the gap between two words says less than the sound of the recording.
 * Pure: `quiet` holds source seconds.
 */
import type { TimelineItem } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import { hasVariableSpeed } from '../timeline/source-time-map';
import { getMediaSourceFps } from '../timeline/utils/media-item-frames';

/** Cuts and quiet ranges meet within about a frame. */
const TOUCHING_FRAMES = 1;

/** Timeline frames of quiet on both sides of `frame`, over cuts and gaps between `clips`. */
export function heardPause(input: {
	/** Clips people hear speaking, in any order. */
	clips: readonly TimelineItem[];
	quiet: (mediaId: string) => readonly SourceRange[] | undefined;
	frame: number;
	fps: number;
}): number {
	const { frame, fps } = input;
	const clips = input.clips.toSorted((left, right) => left.from - right.from);
	const end = (clip: TimelineItem) => clip.from + clip.durationInFrames;

	/** Where the quiet that touches `at` inside a clip ends on one side, in timeline frames. */
	const reach = (clip: TimelineItem, at: number, side: -1 | 1): number => {
		if (!clip.mediaId || clip.isReversed || hasVariableSpeed(clip)) return at;
		const perFrame = (clip.speed ?? 1) / fps;
		const start = (clip.sourceStart ?? 0) / getMediaSourceFps(clip, fps);
		const toFrame = (seconds: number) => clip.from + (seconds - start) / perFrame;
		for (const range of input.quiet(clip.mediaId) ?? []) {
			const from = toFrame(range.start);
			const to = toFrame(range.end);
			if (from > at + TOUCHING_FRAMES || to < at - TOUCHING_FRAMES) continue;
			const edge = side < 0 ? Math.max(clip.from, from) : Math.min(end(clip), to);
			if ((edge - at) * side > 0) return edge;
		}
		return at;
	};

	let left = frame;
	for (const clip of clips.toReversed()) {
		if (clip.from >= left) continue;
		// Between two clips nobody speaks.
		if (end(clip) < left) left = end(clip);
		left = reach(clip, left, -1);
		if (left > clip.from + TOUCHING_FRAMES / 2) break;
		left = clip.from;
	}
	let right = frame;
	for (const clip of clips) {
		if (end(clip) <= right) continue;
		if (clip.from > right) right = clip.from;
		right = reach(clip, right, 1);
		if (right < end(clip) - TOUCHING_FRAMES / 2) break;
		right = end(clip);
	}
	return Math.max(0, right - left);
}
