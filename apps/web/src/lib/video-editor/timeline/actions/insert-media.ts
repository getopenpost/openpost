import { editorSession } from '../../editor.svelte';
import {
	evaluateExactMediaPlacement,
	mediaDurationInFrames,
	mediaTimelineKind
} from '../../media/media-drop-placement';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { trackTargets } from '../stores/track-target-store.svelte';
import { exclusivelyOccupiesTrack } from '../track-occupancy';
import { ensureOpenTrackForRange } from './track-placement';

export interface InsertMediaOptions {
	/** Start the placement rule here instead of the targeted track. */
	preferredTrackId?: string;
	/** Require this exact track. Invalid or occupied targets throw without changing state. */
	exactTrackId?: string;
	label?: string;
}

export function mediaItemType(media: MediaMetadata): TimelineItem['type'] {
	if (media.tags.includes('audio')) return 'audio';
	if (media.tags.includes('lottie')) return 'lottie';
	if (media.tags.includes('image')) return 'image';
	return 'video';
}

/** A timeline clip that plays `media` from its start, fitted inside the canvas. */
export function mediaClipItem(
	media: MediaMetadata,
	options: {
		trackId: string;
		from: number;
		durationInFrames: number;
		fps: number;
		canvas: { width: number; height: number };
		label?: string;
	}
): TimelineItem {
	const { fps, canvas, durationInFrames } = options;
	const type = mediaItemType(media);
	const sourceWidth = media.width || canvas.width;
	const sourceHeight = media.height || canvas.height;
	const canvasShare = media.tags.includes('sticker') ? 0.32 : 1;
	const fitScale = Math.min(
		(canvas.width * canvasShare) / sourceWidth,
		(canvas.height * canvasShare) / sourceHeight
	);
	const sourceFps = media.fps > 0 ? media.fps : fps;
	const sourceDuration = Math.max(
		1,
		Math.round(Math.max(media.duration, 1 / sourceFps) * sourceFps)
	);
	return {
		id: crypto.randomUUID(),
		trackId: options.trackId,
		from: options.from,
		durationInFrames,
		label: options.label ?? media.fileName,
		type,
		mediaId: media.id,
		sourceStart: 0,
		sourceEnd: type === 'image' ? undefined : sourceDuration,
		sourceDuration: type === 'image' ? durationInFrames : sourceDuration,
		sourceFps: type === 'image' ? undefined : sourceFps,
		sourceWidth: type === 'audio' ? undefined : sourceWidth,
		sourceHeight: type === 'audio' ? undefined : sourceHeight,
		transform:
			type === 'audio'
				? undefined
				: {
						x: 0,
						y: 0,
						width: Math.round(sourceWidth * fitScale),
						height: Math.round(sourceHeight * fitScale),
						rotation: 0
					},
		lottieTotalFrames: type === 'lottie' ? (media.lottieTotalFrames ?? 1) : undefined,
		lottieFrameRate: type === 'lottie' ? media.fps || 30 : undefined,
		lottieLoop: type === 'lottie' ? true : undefined,
		lottieMarkers: type === 'lottie' ? media.lottieMarkers : undefined
	};
}

/** Insert media at an exact timeline frame as one undoable item and optional track creation. */
export function insertMediaAtFrame(
	media: MediaMetadata,
	frame: number,
	options: InsertMediaOptions = {}
): string {
	return execute('INSERT_MEDIA_AT_FRAME', () => {
		const fps = timelineStore.fps;
		const type = mediaItemType(media);
		const trackKind = type === 'audio' ? 'audio' : 'video';
		const from = Math.max(0, Math.round(frame));
		const durationInFrames = mediaDurationInFrames(media, fps);
		let track: TimelineTrack;
		if (options.exactTrackId) {
			const exact = evaluateExactMediaPlacement({
				trackId: options.exactTrackId,
				from,
				durationInFrames,
				kind: mediaTimelineKind(media),
				tracks: timelineStore.tracks,
				items: timelineStore.items
			});
			if (!exact.valid) throw new Error(`Exact media placement rejected: ${exact.reason}`);
			const exactTrack = timelineStore.tracks.find(
				(candidate) => candidate.id === exact.placement.trackId
			);
			if (!exactTrack) throw new Error('Exact media placement rejected: missing-track');
			track = exactTrack;
		} else {
			track = ensureOpenTrackForRange({
				kind: trackKind,
				itemType: type,
				from,
				durationInFrames,
				preferredTrackId: options.preferredTrackId
			});
		}
		const canvasWidth =
			sequenceStore.activeSequence?.width ?? editorSession.project?.metadata.width ?? 1920;
		const canvasHeight =
			sequenceStore.activeSequence?.height ?? editorSession.project?.metadata.height ?? 1080;
		const item = mediaClipItem(media, {
			trackId: track.id,
			from,
			durationInFrames,
			fps,
			canvas: { width: canvasWidth, height: canvasHeight },
			label: options.label
		});
		timelineStore._addItem(item);
		const id = item.id;
		return id;
	});
}

export function insertMediaAtPlayhead(
	media: MediaMetadata,
	options: InsertMediaOptions = {}
): string {
	return insertMediaAtFrame(media, timelineStore.currentFrame, options);
}

export function insertMediaAtSequenceEnd(media: MediaMetadata): string {
	return insertMediaAtFrame(media, timelineStore.maxItemEndFrame);
}

/**
 * Adds a clip where someone building a video expects the next one. At the playhead when that spot is
 * free or in the middle of a clip; after the last clip of the track when a clip already starts at
 * the playhead, so adding clips in a row never hides the one before.
 */
export function insertMediaInOrder(media: MediaMetadata): string {
	const from = timelineStore.currentFrame;
	if (mediaItemType(media) === 'audio') return insertMediaAtFrame(media, from);
	const trackId = trackTargets.resolve(timelineStore.tracks, 'video');
	const clips = timelineStore.items.filter(
		(item) => item.trackId === trackId && exclusivelyOccupiesTrack(item)
	);
	return insertMediaAtFrame(
		media,
		clips.some((item) => item.from === from)
			? Math.max(...clips.map((item) => item.from + item.durationInFrames))
			: from
	);
}

/** Several files one after another, as one undo step. */
export function insertAllMediaInOrder(media: readonly MediaMetadata[]): string[] {
	return execute('INSERT_MEDIA', () => media.map(insertMediaInOrder));
}
