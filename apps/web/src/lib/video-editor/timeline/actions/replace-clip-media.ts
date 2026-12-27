/**
 * Swap one clip onto new media, or refresh every clip across all sequences when
 * a linked local file changes on disk.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CropSettings, TimelineItem } from '../../project/types';
import type { HideArea } from '../../motion/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { mediaItemType } from './insert-media';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { getItemSourceSpanSeconds } from '../utils/media-item-frames';
import { isTrackEffectivelyLocked } from '../utils/track-groups';

const CROP_KEYFRAME_PROPERTIES = ['cropTop', 'cropRight', 'cropBottom', 'cropLeft'] as const;
const VISUAL_MEDIA_TYPES = new Set<TimelineItem['type']>(['image', 'video', 'lottie']);
const ASPECT_RATIO_EPSILON = 1e-3;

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

function scaledCrop(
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

function scaledCropKeyframes(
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

function fittedTransform(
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
		const available = Math.max(1, Math.floor((media.duration * fps) / speed + 1e-9));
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
		const available = Math.max(1, Math.floor((media.duration * fps) / speed + 1e-9));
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

export type RefreshClipLengthMode = 'keep' | 'match';

export interface RefreshedMediaChange {
	oldMedia: MediaMetadata;
	newMedia: MediaMetadata;
}

export interface RefreshedMediaClipStats {
	clipIds: string[];
	shortenedClipIds: string[];
	moreMaterialAvailable: boolean;
}

interface RefreshedClipEvaluation {
	patch: Partial<TimelineItem>;
	shortened: boolean;
	hasUnusedNewMaterial: boolean;
}

function evaluateRefreshedClip(
	item: TimelineItem,
	oldMedia: MediaMetadata,
	newMedia: MediaMetadata,
	seqFps: number,
	sequenceItems: readonly TimelineItem[],
	length: RefreshClipLengthMode
): RefreshedClipEvaluation {
	const patch: Partial<TimelineItem> = {};
	const isVisual = item.type === 'video' || item.type === 'image' || item.type === 'lottie';

	if (isVisual) {
		const oldWidth = item.sourceWidth || oldMedia.width || 0;
		const oldHeight = item.sourceHeight || oldMedia.height || 0;
		const newWidth = newMedia.width || item.sourceWidth;
		const newHeight = newMedia.height || item.sourceHeight;
		if (newWidth) patch.sourceWidth = newWidth;
		if (newHeight) patch.sourceHeight = newHeight;

		if (
			oldWidth > 0 &&
			oldHeight > 0 &&
			newWidth &&
			newHeight &&
			(newWidth !== oldWidth || newHeight !== oldHeight)
		) {
			const scaleX = newWidth / oldWidth;
			const scaleY = newHeight / oldHeight;
			if (item.crop) patch.crop = scaledCrop(item.crop, scaleX, scaleY);
			const nextKeyframes = scaledCropKeyframes(item.keyframes, scaleX, scaleY);
			if (nextKeyframes !== item.keyframes) patch.keyframes = nextKeyframes;

			const oldAspect = oldWidth / oldHeight;
			const newAspect = newWidth / newHeight;
			if (Math.abs(oldAspect - newAspect) > ASPECT_RATIO_EPSILON) {
				const transform = fittedTransform(item.transform, newWidth, newHeight);
				if (transform) patch.transform = transform;
			}
		}
	}

	if (item.type === 'image') {
		return { patch, shortened: false, hasUnusedNewMaterial: false };
	}

	const oldFps =
		item.sourceFps && item.sourceFps > 0
			? item.sourceFps
			: oldMedia.fps > 0
				? oldMedia.fps
				: seqFps;
	const newFps = newMedia.fps > 0 ? newMedia.fps : oldFps;
	const frameScale = newFps / oldFps;
	const oldSourceDuration =
		item.sourceDuration && item.sourceDuration > 0
			? item.sourceDuration
			: Math.max(1, Math.round(Math.max(oldMedia.duration, 1 / oldFps) * oldFps));
	const newSourceDuration = Math.max(
		1,
		Math.round(Math.max(newMedia.duration, 1 / newFps) * newFps)
	);
	patch.sourceFps = newFps;
	patch.sourceDuration = newSourceDuration;

	if (item.type === 'lottie') {
		patch.lottieTotalFrames = newMedia.lottieTotalFrames ?? 1;
		patch.lottieFrameRate = newMedia.fps || 30;
		patch.lottieMarkers = newMedia.lottieMarkers;
		if (item.lottieLoop !== false) {
			return { patch, shortened: false, hasUnusedNewMaterial: false };
		}
	}

	const speed = item.speed && item.speed > 0 ? item.speed : 1;
	const oldSourceStart = item.sourceStart ?? 0;
	const oldShownSource = Math.max(1, Math.round((item.durationInFrames / seqFps) * speed * oldFps));
	const oldSourceEnd =
		item.sourceEnd ?? Math.min(oldSourceDuration, oldSourceStart + oldShownSource);
	const oldEndTolerance = Math.max(1, Math.ceil(oldFps / seqFps));
	const playedToOldEnd = oldSourceEnd >= oldSourceDuration - oldEndTolerance;

	const nextSourceStart = Math.max(
		0,
		Math.min(Math.round(oldSourceStart * frameScale), newSourceDuration - 1)
	);
	const remainingSourceFrames = Math.max(1, newSourceDuration - nextSourceStart);
	const maxTimelineFrames = Math.max(
		1,
		Math.floor((remainingSourceFrames / newFps / speed) * seqFps + 1e-9)
	);

	let nextDuration = item.durationInFrames;
	let shortened = false;
	if (item.durationInFrames > maxTimelineFrames) {
		nextDuration = maxTimelineFrames;
		shortened = true;
	} else if (length === 'match' && playedToOldEnd && maxTimelineFrames > item.durationInFrames) {
		const itemEnd = item.from + item.durationInFrames;
		let maxBeforeNext = Number.POSITIVE_INFINITY;
		for (const other of sequenceItems) {
			if (other.id === item.id || other.trackId !== item.trackId) continue;
			if (other.from >= itemEnd) {
				maxBeforeNext = Math.min(maxBeforeNext, other.from - item.from);
			}
		}
		nextDuration = Math.max(item.durationInFrames, Math.min(maxTimelineFrames, maxBeforeNext));
	}

	const nextSourceEnd = shortened
		? newSourceDuration
		: Math.min(
				newSourceDuration,
				Math.max(
					nextSourceStart + 1,
					nextSourceStart + Math.round((nextDuration / seqFps) * speed * newFps)
				)
			);

	patch.durationInFrames = nextDuration;
	patch.sourceStart = nextSourceStart;
	patch.sourceEnd = nextSourceEnd;

	const newEndTolerance = Math.max(1, Math.ceil(newFps / seqFps));
	const hasUnusedNewMaterial =
		newMedia.duration > oldMedia.duration + 1 / Math.max(1, newFps) &&
		nextSourceEnd < newSourceDuration - newEndTolerance;

	return { patch, shortened, hasUnusedNewMaterial };
}

const REFRESH_PATCH_KEYS = [
	'sourceWidth',
	'sourceHeight',
	'crop',
	'keyframes',
	'transform',
	'sourceFps',
	'sourceDuration',
	'sourceStart',
	'sourceEnd',
	'durationInFrames',
	'lottieTotalFrames',
	'lottieFrameRate',
	'lottieMarkers'
] as const satisfies ReadonlyArray<keyof TimelineItem>;

function patchChangesItem(item: TimelineItem, patch: Partial<TimelineItem>): boolean {
	for (const key of REFRESH_PATCH_KEYS) {
		if (!(key in patch)) continue;
		const current = item[key];
		const next = patch[key];
		if (current !== next && JSON.stringify(current) !== JSON.stringify(next)) return true;
	}
	return false;
}

/**
 * Update every clip referencing refreshed media across the active timeline and
 * all stored sequences in one undo entry. Locked tracks do not block a refresh
 * because the underlying file on disk already changed.
 */
export function applyRefreshedMediaToSequences(
	changes: readonly RefreshedMediaChange[],
	length: RefreshClipLengthMode = 'keep'
): Map<string, RefreshedMediaClipStats> {
	const statsById = new Map<string, RefreshedMediaClipStats>();
	const changeById = new Map<string, RefreshedMediaChange>();
	for (const change of changes) {
		changeById.set(change.newMedia.id, change);
		statsById.set(change.newMedia.id, {
			clipIds: [],
			shortenedClipIds: [],
			moreMaterialAvailable: false
		});
	}
	if (changeById.size === 0) return statsById;

	const recordClip = (
		mediaId: string,
		itemId: string,
		evaluation: RefreshedClipEvaluation
	): void => {
		const stats = statsById.get(mediaId);
		if (!stats) return;
		stats.clipIds.push(itemId);
		if (evaluation.shortened) stats.shortenedClipIds.push(itemId);
		if (evaluation.hasUnusedNewMaterial) stats.moreMaterialAvailable = true;
	};

	const planSequence = (items: readonly TimelineItem[], seqFps: number) => {
		const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
		for (const item of items) {
			if (!item.mediaId) continue;
			const change = changeById.get(item.mediaId);
			if (!change) continue;
			const evaluation = evaluateRefreshedClip(
				item,
				change.oldMedia,
				change.newMedia,
				seqFps,
				items,
				length
			);
			recordClip(item.mediaId, item.id, evaluation);
			if (patchChangesItem(item, evaluation.patch)) {
				updates.push({ id: item.id, patch: evaluation.patch });
			}
		}
		return updates;
	};

	const activeUpdates = planSequence(timelineStore.items, timelineStore.fps);

	const activeSequenceId = sequenceStore.activeSequenceId;
	const registry = sequenceStore.snapshotRegistry();
	const rootUpdates =
		activeSequenceId !== null
			? planSequence(registry.rootTimeline.items, sequenceStore.rootResolution.fps)
			: [];
	const compositionUpdates: Array<{
		id: string;
		updates: Array<{ id: string; patch: Partial<TimelineItem> }>;
	}> = [];
	for (const composition of sequenceStore.compositions) {
		if (composition.id === activeSequenceId) continue;
		const updates = planSequence(composition.items, composition.fps);
		if (updates.length > 0) compositionUpdates.push({ id: composition.id, updates });
	}

	if (activeUpdates.length > 0 || rootUpdates.length > 0 || compositionUpdates.length > 0) {
		execute('REFRESH_MEDIA', () => {
			if (activeUpdates.length > 0) {
				timelineStore._updateItems(activeUpdates);
			}
			if (rootUpdates.length > 0) {
				const patchById = new Map(rootUpdates.map((entry) => [entry.id, entry.patch]));
				const currentRegistry = sequenceStore.snapshotRegistry();
				sequenceStore.restoreRegistry({
					...currentRegistry,
					rootTimeline: {
						...currentRegistry.rootTimeline,
						items: currentRegistry.rootTimeline.items.map((item) => {
							const patch = patchById.get(item.id);
							return patch ? { ...item, ...patch } : item;
						})
					}
				});
			}
			for (const entry of compositionUpdates) {
				const composition = sequenceStore.compositionById.get(entry.id);
				if (!composition) continue;
				const patchById = new Map(entry.updates.map((update) => [update.id, update.patch]));
				const nextItems = composition.items.map((item) => {
					const patch = patchById.get(item.id);
					return patch ? { ...item, ...patch } : item;
				});
				sequenceStore.updateComposition(entry.id, {
					items: nextItems,
					durationInFrames: nextItems.reduce(
						(max, item) => Math.max(max, item.from + item.durationInFrames),
						0
					)
				});
			}
		});
	}

	// For timed media with no clips on any sequence, report moreMaterialAvailable when duration grew.
	for (const change of changes) {
		const stats = statsById.get(change.newMedia.id);
		if (!stats || stats.clipIds.length > 0) continue;
		if (
			!change.newMedia.tags.includes('image') &&
			change.newMedia.duration > change.oldMedia.duration + 0.01
		) {
			stats.moreMaterialAvailable = true;
		}
	}

	return statsById;
}
