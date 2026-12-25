/**
 * Swap one video clip onto an enhanced render of its own media (Upscale, Smooth motion). The
 * clip keeps its place, trim and look: source frames are rescaled to the new frame rate and
 * crop pixels to the new frame size, so the same picture plays.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CropSettings, TimelineItem } from '../../project/types';
import type { HideArea } from '../../motion/types';
import { mediaItemType } from './insert-media';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { getItemSourceSpanSeconds } from '../utils/media-item-frames';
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

/**
 * Plays other media in the same clip, from its start: place, look, titles and transitions stay.
 * The clip keeps its length unless the new media is shorter. Its own detached sound follows.
 * Returns the changed ids, or null when the clip cannot take this media.
 */
export function replaceClipMedia(itemId: string, media: MediaMetadata): string[] | null {
	const item = timelineStore.itemById.get(itemId);
	if (!item || item.type !== mediaItemType(media) || item.multicam) return null;
	const targets = timelineStore.items.filter(
		(entry) =>
			entry.id === item.id ||
			(item.linkedGroupId !== undefined &&
				entry.linkedGroupId === item.linkedGroupId &&
				entry.mediaId === item.mediaId &&
				entry.type === 'audio' &&
				entry.from === item.from)
	);
	if (targets.some((entry) => isTrackEffectivelyLocked(entry.trackId, timelineStore.tracks)))
		return null;
	return execute('REPLACE_CLIP_MEDIA', () => {
		timelineStore._updateItems(
			targets.map((entry) => ({ id: entry.id, patch: otherMediaPatch(entry, media) }))
		);
		return targets.map((entry) => entry.id);
	});
}

/**
 * Hidden areas keep their place in the clip, so nothing private shows in the new file. One that
 * reached a side of the clip still does, and one that followed something goes back to its box.
 */
function movedHideAreas(item: TimelineItem, next: TimelineItem): HideArea[] | undefined {
	const old = getItemSourceSpanSeconds(item, timelineStore.fps);
	const now = getItemSourceSpanSeconds(next, timelineStore.fps);
	if (!old || !now) return item.hideAreas;
	const shift = item.isReversed ? now.end - old.end : now.start - old.start;
	const margin = 1 / timelineStore.fps;
	return item.hideAreas?.map((area) => {
		const { start = old.start, end = old.end } = area;
		const [from, to] = start <= end ? [start, end] : [end, start];
		// A speed curve is gone, so moments inside the clip have no place any more.
		const isWhole = item.speedRamp !== undefined;
		return {
			...area,
			start: isWhole || from <= old.start + margin ? undefined : from + shift,
			end: isWhole || to >= old.end - margin ? undefined : to + shift,
			follow: undefined,
			path: undefined,
			lostRanges: undefined,
			anchorTime: undefined
		};
	});
}

function otherMediaPatch(item: TimelineItem, media: MediaMetadata): Partial<TimelineItem> {
	const fps = timelineStore.fps;
	const patch: Partial<TimelineItem> = {
		...enhancedClipPatch(item, media, fps),
		label: media.fileName,
		speedRamp: undefined,
		// Measured in the old file, as are the zooms and the pointer path below.
		stabilization: undefined,
		...(item.demo?.role === 'screen' && {
			demo: {
				...item.demo,
				focus: undefined,
				...(item.demo.cursor && {
					cursor: { ...item.demo.cursor, trackId: undefined, points: undefined }
				})
			}
		})
	};
	if (item.type === 'image') {
		Object.assign(patch, { sourceFps: undefined, sourceDuration: item.sourceDuration });
	} else {
		const speed = item.speed ?? 1;
		const sourceFps = patch.sourceFps ?? fps;
		const available = Math.max(1, Math.floor((media.duration * fps) / speed));
		const length = Math.min(item.durationInFrames, available);
		patch.durationInFrames = length;
		patch.sourceStart = 0;
		patch.sourceEnd = Math.min(
			patch.sourceDuration!,
			Math.max(1, Math.round((length / fps) * speed * sourceFps))
		);
		if (item.hideAreas) patch.hideAreas = movedHideAreas(item, { ...item, ...patch });
	}
	const box = item.transform;
	if (box?.width && box.height && media.width && media.height) {
		const fit = Math.min(box.width / media.width, box.height / media.height);
		patch.transform = {
			...box,
			width: Math.round(media.width * fit),
			height: Math.round(media.height * fit)
		};
	}
	return patch;
}
