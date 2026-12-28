/*
 * Where a note belongs. A note is left on a moment of the footage, so it follows that moment
 * when clips move or the cut changes, and says so when the moment was cut.
 */
import type { TimelineItem, TimelineTrack } from '../project/types';
import { groupItemContainsPoint, type GroupTransform } from '../preview/group-transform';
import { timelineOffsetToSourceFrame } from '../timeline/source-time-map';
import {
	getMediaSourceFps,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import { effectiveMediaTracks } from '../timeline/utils/track-groups';
import type { ReviewNote, ReviewNoteAnchor, ReviewNoteArea } from './types';

const PICTURE_TYPES = new Set<TimelineItem['type']>([
	'video',
	'image',
	'lottie',
	'text',
	'subtitle',
	'shape',
	'composition',
	'background'
]);

function hasSourceTime(item: TimelineItem): boolean {
	return (item.type === 'video' || item.type === 'audio') && item.mediaId !== undefined;
}

function contains(item: TimelineItem, frame: number): boolean {
	return frame >= item.from && frame < item.from + item.durationInFrames;
}

function plays(item: TimelineItem, frame: number): boolean {
	return !item.disabled && contains(item, frame);
}

/** Picture layers that show at a frame, top first. */
export function pictureLayersAt(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	frame: number
): TimelineItem[] {
	const shown = new Map(
		effectiveMediaTracks(tracks)
			.filter((track) => track.visible)
			.map((track) => [track.id, track])
	);
	return items
		.filter(
			(item) =>
				PICTURE_TYPES.has(item.type) &&
				item.isMask !== true &&
				shown.has(item.trackId) &&
				plays(item, frame)
		)
		.sort((a, b) => shown.get(a.trackId)!.order - shown.get(b.trackId)!.order);
}

/** The layers a note's area touches, top first. Without an area, every layer that shows. */
export function layersUnderArea(
	layers: readonly TimelineItem[],
	area: ReviewNoteArea | undefined,
	canvas: { width: number; height: number },
	transformOf: (item: TimelineItem) => GroupTransform
): TimelineItem[] {
	if (!area) return [...layers];
	const point = {
		x: (area.x + (area.width ?? 0) / 2) * canvas.width,
		y: (area.y + (area.height ?? 0) / 2) * canvas.height
	};
	return layers.filter((item) =>
		groupItemContainsPoint(transformOf(item), point, canvas.width, canvas.height)
	);
}

export function anchorTo(item: TimelineItem, frame: number, fps: number): ReviewNoteAnchor {
	const offset = frame - item.from;
	const anchor: ReviewNoteAnchor = { itemId: item.id, offset };
	if (!hasSourceTime(item)) return anchor;
	return {
		...anchor,
		mediaId: item.mediaId,
		sourceSeconds: timelineOffsetToSourceFrame(item, offset, fps) / getMediaSourceFps(item, fps)
	};
}

/** The footage a plain note belongs to: the lowest picture, or the sound where nothing shows. */
export function footageAt(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	frame: number
): TimelineItem | undefined {
	const layers = pictureLayersAt(items, tracks, frame);
	return (
		layers.findLast(hasSourceTime) ??
		layers.at(-1) ??
		items.find((item) => item.type === 'audio' && plays(item, frame))
	);
}

/** Where the first of the clips that holds a moment of the recording plays it. */
function frameOfSource(
	clips: readonly TimelineItem[],
	sourceSeconds: number,
	fps: number
): number | null {
	const found = clips.map((item) => ({
		item,
		frame: sourceSecondsToTimelineFrame(item, sourceSeconds, fps)
	}));
	const exact = found.find(({ item, frame }) => contains(item, frame));
	if (exact) return exact.frame;
	// Rounding between frame rates can land one frame outside the clip that holds the moment.
	for (const { item, frame } of found) {
		const last = item.from + item.durationInFrames - 1;
		if (frame === item.from - 1) return item.from;
		if (frame === last + 1) return last;
	}
	return null;
}

export interface NotePlace {
	frame: number;
	/** False when the footage the note was left on is no longer in the sequence. */
	present: boolean;
}

/** Where a note's moment is now. */
export function placeOfNote(
	note: Pick<ReviewNote, 'frame' | 'anchor'>,
	items: readonly TimelineItem[],
	fps: number
): NotePlace {
	const { anchor } = note;
	if (!anchor) return { frame: note.frame, present: true };
	const own = items.find((item) => item.id === anchor.itemId);
	const { mediaId, sourceSeconds } = anchor;
	if (sourceSeconds !== undefined) {
		// A split gives the later part a new id, so any clip of the same recording can hold it.
		const sameFile = items.filter((item) => item.mediaId === mediaId && hasSourceTime(item));
		const frame = frameOfSource(
			sameFile.toSorted((a, b) => Number(b === own) - Number(a === own)),
			sourceSeconds,
			fps
		);
		if (frame !== null) return { frame, present: true };
		if (!own || own.mediaId === mediaId) return { frame: note.frame, present: false };
	}
	// A graphic, a still, or a clip that plays another file now: keep the place inside the clip.
	if (own) {
		return {
			frame: own.from + Math.min(anchor.offset, own.durationInFrames - 1),
			present: true
		};
	}
	return { frame: note.frame, present: false };
}

/** A box drawn in any direction, kept inside the picture. Too small a box is a spot. */
export function areaFromPoints(
	from: { x: number; y: number },
	to: { x: number; y: number }
): ReviewNoteArea {
	const inside = (value: number) => Math.min(1, Math.max(0, value));
	const round = (value: number) => Math.round(value * 10_000) / 10_000;
	const [left, right] = [inside(Math.min(from.x, to.x)), inside(Math.max(from.x, to.x))];
	const [top, bottom] = [inside(Math.min(from.y, to.y)), inside(Math.max(from.y, to.y))];
	if (right - left < 0.015 && bottom - top < 0.015)
		return { x: round(inside(from.x)), y: round(inside(from.y)) };
	return {
		x: round(left),
		y: round(top),
		width: round(right - left),
		height: round(bottom - top)
	};
}
