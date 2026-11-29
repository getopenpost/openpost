/*
 * Audio that keeps playing after the picture ends, such as a 60 s music bed
 * under a 35 s cut. Export preflight warns about it and the fix trims the
 * audio to the last frame of picture.
 */
import type { TimelineItem, TimelineTrack } from '../project/types';
import { effectiveMediaTracks } from './utils/track-groups';

export interface AudioTail {
	/** First frame after the last frame of picture. */
	pictureEnd: number;
	/** Last frame any audio plays to. */
	audioEnd: number;
	/** Audio clips that end after the picture. */
	itemIds: string[];
}

function isPicture(item: TimelineItem): boolean {
	return item.type !== 'audio' && item.type !== 'adjustment' && item.type !== 'controller';
}

/**
 * The audio tail past the picture, or null when the picture runs to the end
 * or the tail is shorter than half a second.
 */
export function findAudioTail(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	fps: number
): AudioTail | null {
	const resolved = new Map(effectiveMediaTracks(tracks).map((track) => [track.id, track]));
	const solo = [...resolved.values()].some((track) => track.solo);
	const active = (item: TimelineItem) => {
		const track = resolved.get(item.trackId);
		return Boolean(track && !item.disabled && (!solo || track.solo));
	};
	let pictureEnd = 0;
	for (const item of items) {
		if (!isPicture(item) || !active(item) || resolved.get(item.trackId)?.visible === false)
			continue;
		pictureEnd = Math.max(pictureEnd, item.from + item.durationInFrames);
	}
	if (pictureEnd === 0) return null;
	const tail = items.filter(
		(item) =>
			item.type === 'audio' &&
			active(item) &&
			resolved.get(item.trackId)?.muted !== true &&
			item.from + item.durationInFrames > pictureEnd
	);
	const audioEnd = tail.reduce(
		(end, item) => Math.max(end, item.from + item.durationInFrames),
		pictureEnd
	);
	if (audioEnd - pictureEnd < Math.max(1, fps / 2)) return null;
	return { pictureEnd, audioEnd, itemIds: tail.map((item) => item.id) };
}
