/**
 * Swap one video clip onto an enhanced render of its own media (Upscale, Smooth motion). The
 * clip keeps its place, trim and look: source frames are rescaled to the new frame rate and
 * crop pixels to the new frame size, so the same picture plays.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CropSettings, TimelineItem } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';

const CROP_KEYFRAME_PROPERTIES = ['cropTop', 'cropRight', 'cropBottom', 'cropLeft'] as const;

function scaledCrop(crop: CropSettings | undefined, scale: number): CropSettings | undefined {
	if (!crop) return crop;
	return {
		...crop,
		top: crop.top * scale,
		right: crop.right * scale,
		bottom: crop.bottom * scale,
		left: crop.left * scale,
		...(crop.softness !== undefined && { softness: crop.softness * scale })
	};
}

export function enhancedClipPatch(
	item: TimelineItem,
	media: MediaMetadata,
	timelineFps: number
): Partial<TimelineItem> {
	const oldFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : timelineFps;
	const newFps = media.fps > 0 ? media.fps : oldFps;
	const frameScale = newFps / oldFps;
	const sizeScale = item.sourceWidth && media.width ? media.width / item.sourceWidth : 1;
	const rescale = (frame: number | undefined) =>
		frame === undefined ? undefined : Math.round(frame * frameScale);
	const keyframes = item.keyframes ? { ...item.keyframes } : undefined;
	if (keyframes && sizeScale !== 1) {
		for (const property of CROP_KEYFRAME_PROPERTIES) {
			const track = keyframes[property];
			if (track)
				keyframes[property] = { ...track, values: track.values.map((value) => value * sizeScale) };
		}
	}
	return {
		mediaId: media.id,
		sourceFps: newFps,
		sourceStart: rescale(item.sourceStart),
		sourceEnd: rescale(item.sourceEnd),
		sourceDuration: Math.max(1, Math.round(media.duration * newFps)),
		sourceWidth: media.width || item.sourceWidth,
		sourceHeight: media.height || item.sourceHeight,
		...(item.crop && { crop: scaledCrop(item.crop, sizeScale) }),
		...(keyframes && { keyframes })
	};
}

/** Returns false when the clip is gone, not video, or on a locked track. */
export function replaceClipWithEnhancedMedia(itemId: string, media: MediaMetadata): boolean {
	const item = timelineStore.itemById.get(itemId);
	if (
		!item ||
		item.type !== 'video' ||
		isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
	)
		return false;
	return execute('REPLACE_CLIP_MEDIA', () => {
		timelineStore._updateItems([
			{ id: item.id, patch: enhancedClipPatch(item, media, timelineStore.fps) }
		]);
		return true;
	});
}
