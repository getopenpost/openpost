/** Swap one clip onto new media. Clips of a file saved again on disk are in `refreshed-clips.ts`. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../../project/types';
import type { HideArea } from '../../motion/types';
import { availableFrames, fittedTransform, scaledCrop, scaledCropKeyframes } from './fit-media';
import { mediaItemType } from './insert-media';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { getItemSourceSpanSeconds } from '../utils/media-item-frames';
import { isTrackEffectivelyLocked } from '../utils/track-groups';

const VISUAL_MEDIA_TYPES = new Set<TimelineItem['type']>(['image', 'video', 'lottie']);

const CLEAR_LOTTIE_FIELDS: Partial<TimelineItem> = {
	lottieTotalFrames: undefined,
	lottieFrameRate: undefined,
	lottieLoop: undefined,
	lottieReversed: undefined,
	lottieLoopMode: undefined,
	lottieSegmentStart: undefined,
	lottieSegmentEnd: undefined,
	lottiePhaseOffset: undefined,
	lottieMarkers: undefined,
	lottieAnimationId: undefined,
	lottieThemeId: undefined,
	lottieTextOverrides: undefined,
	lottieColorOverrides: undefined,
	lottieSlotOverrides: undefined
};

const CLEAR_VIDEO_ONLY_FIELDS: Partial<TimelineItem> = {
	speed: undefined,
	speedRamp: undefined,
	isReversed: undefined,
	videoStreamIndex: undefined,
	audioStreamIndex: undefined,
	audioDetached: undefined,
	volume: undefined,
	audioFadeIn: undefined,
	audioFadeOut: undefined,
	audioFadeOffsets: undefined,
	audioFadeInCurve: undefined,
	audioFadeOutCurve: undefined,
	audioFadeInCurveX: undefined,
	audioFadeOutCurveX: undefined,
	audioDucking: undefined,
	audioEnhanceVoice: undefined,
	audioLoudness: undefined,
	audioEffects: undefined,
	stabilization: undefined
};

export function enhancedClipPatch(
	item: TimelineItem,
	media: MediaMetadata,
	timelineFps: number
): Partial<TimelineItem> {
	const oldFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : timelineFps;
	const newFps = media.fps > 0 ? media.fps : oldFps;
	const frameScale = newFps / oldFps;
	const scaleX = item.sourceWidth && media.width ? media.width / item.sourceWidth : 1;
	const scaleY = item.sourceHeight && media.height ? media.height / item.sourceHeight : scaleX;
	const rescale = (frame: number | undefined) =>
		frame === undefined ? undefined : Math.round(frame * frameScale);
	const keyframes = scaledCropKeyframes(item.keyframes, scaleX, scaleY);
	return {
		mediaId: media.id,
		sourceFps: newFps,
		sourceStart: rescale(item.sourceStart),
		sourceEnd: rescale(item.sourceEnd),
		sourceDuration: Math.max(1, Math.round(Math.max(media.duration, 1 / newFps) * newFps)),
		sourceWidth: media.width || item.sourceWidth,
		sourceHeight: media.height || item.sourceHeight,
		...(item.crop && { crop: scaledCrop(item.crop, scaleX, scaleY) }),
		...(keyframes !== item.keyframes && { keyframes })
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
 * Any visual kind (image, video, lottie) may replace any other visual kind; audio stays audio only.
 * The clip keeps its length unless the new media is shorter. Video-to-video swaps also update
 * linked detached sound. Returns the changed ids, or null when the clip cannot take this media.
 */
export function replaceClipMedia(itemId: string, media: MediaMetadata): string[] | null {
	const item = timelineStore.itemById.get(itemId);
	const nextType = mediaItemType(media);
	const compatible =
		item !== undefined &&
		(item.type === nextType ||
			(VISUAL_MEDIA_TYPES.has(item.type) && VISUAL_MEDIA_TYPES.has(nextType)));
	if (!item || !compatible || item.multicam) return null;
	const followLinkedAudio = item.type === 'video' && nextType === 'video';
	const targets = timelineStore.items.filter(
		(entry) =>
			entry.id === item.id ||
			(followLinkedAudio &&
				item.linkedGroupId !== undefined &&
				entry.linkedGroupId === item.linkedGroupId &&
				entry.mediaId === item.mediaId &&
				entry.type === 'audio' &&
				entry.from === item.from)
	);
	if (targets.some((entry) => isTrackEffectivelyLocked(entry.trackId, timelineStore.tracks)))
		return null;
	return execute('REPLACE_CLIP_MEDIA', () => {
		timelineStore._updateItems(
			targets.map((entry) => ({
				id: entry.id,
				patch: otherMediaPatch(entry, media, entry.id === item.id ? nextType : 'audio')
			}))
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

function otherMediaPatch(
	item: TimelineItem,
	media: MediaMetadata,
	targetType: TimelineItem['type']
): Partial<TimelineItem> {
	const fps = timelineStore.fps;
	const patch: Partial<TimelineItem> = {
		...enhancedClipPatch(item, media, fps),
		type: targetType,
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

	if (targetType === 'image') {
		Object.assign(patch, CLEAR_VIDEO_ONLY_FIELDS, CLEAR_LOTTIE_FIELDS, {
			sourceStart: 0,
			sourceEnd: undefined,
			sourceFps: undefined,
			sourceDuration: item.durationInFrames
		});
	} else if (targetType === 'lottie') {
		const loop = item.type === 'lottie' ? (item.lottieLoop ?? true) : true;
		const speed = item.type === 'lottie' ? (item.speed ?? 1) : 1;
		const sourceFps = patch.sourceFps ?? fps;
		const available = availableFrames(patch.sourceDuration!, sourceFps, fps, speed);
		const length = loop ? item.durationInFrames : Math.min(item.durationInFrames, available);
		Object.assign(patch, CLEAR_VIDEO_ONLY_FIELDS, CLEAR_LOTTIE_FIELDS, {
			durationInFrames: length,
			sourceStart: 0,
			sourceEnd: Math.min(
				patch.sourceDuration!,
				Math.max(1, Math.round((length / fps) * speed * sourceFps))
			),
			lottieTotalFrames: media.lottieTotalFrames ?? 1,
			lottieFrameRate: media.fps || 30,
			lottieLoop: loop,
			lottieMarkers: media.lottieMarkers
		});
	} else {
		if (targetType === 'video') Object.assign(patch, CLEAR_LOTTIE_FIELDS);
		const speed = item.speed ?? 1;
		const sourceFps = patch.sourceFps ?? fps;
		const available = availableFrames(patch.sourceDuration!, sourceFps, fps, speed);
		const length = Math.min(item.durationInFrames, available);
		patch.durationInFrames = length;
		patch.sourceStart = 0;
		patch.sourceEnd = Math.min(
			patch.sourceDuration!,
			Math.max(1, Math.round((length / fps) * speed * sourceFps))
		);
		if (item.hideAreas) patch.hideAreas = movedHideAreas(item, { ...item, ...patch });
	}

	if (targetType === 'audio') {
		patch.sourceWidth = undefined;
		patch.sourceHeight = undefined;
	} else {
		const transform = fittedTransform(item.transform, media.width, media.height);
		if (transform) patch.transform = transform;
	}
	return patch;
}
