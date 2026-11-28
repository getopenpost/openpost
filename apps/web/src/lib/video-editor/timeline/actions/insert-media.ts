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
import { trackRangeIsOpen } from '../track-occupancy';
import { effectiveMediaTracks } from '../utils/track-groups';

export interface InsertMediaOptions {
	preferredTrackId?: string;
	/** Require this exact track. Invalid or occupied targets throw without changing state. */
	exactTrackId?: string;
	label?: string;
}

function itemKind(media: MediaMetadata): TimelineItem['type'] {
	if (media.tags.includes('audio')) return 'audio';
	if (media.tags.includes('lottie')) return 'lottie';
	if (media.tags.includes('image')) return 'image';
	return 'video';
}

function trackIsOpen(
	trackId: string,
	from: number,
	durationInFrames: number,
	itemType: TimelineItem['type']
): boolean {
	return trackRangeIsOpen(timelineStore.items, trackId, from, durationInFrames, itemType);
}

function newTrack(kind: 'video' | 'audio', label: string): TimelineTrack {
	const orders = timelineStore.tracks.map((track) => track.order);
	const names = new Set(timelineStore.tracks.map((track) => track.name));
	let suffix = 1;
	let name = label;
	while (names.has(name)) name = `${label} ${++suffix}`;
	return {
		id: crypto.randomUUID(),
		name,
		kind,
		height: kind === 'video' ? 96 : 72,
		locked: false,
		syncLock: true,
		visible: true,
		muted: false,
		solo: false,
		volume: 1,
		order:
			kind === 'video'
				? (orders.length > 0 ? Math.min(...orders) : 0) - 1
				: (orders.length > 0 ? Math.max(...orders) : -1) + 1
	};
}

function targetTrack(
	kind: 'video' | 'audio',
	itemType: TimelineItem['type'],
	from: number,
	end: number,
	preferredTrackId?: string
): TimelineTrack {
	const tracks = effectiveMediaTracks(timelineStore.tracks);
	const durationInFrames = Math.max(1, end - from);
	const preferred = preferredTrackId
		? tracks.find((track) => track.id === preferredTrackId)
		: undefined;
	if (
		preferred?.kind === kind &&
		!preferred.locked &&
		trackIsOpen(preferred.id, from, durationInFrames, itemType)
	) {
		return preferred;
	}
	const open = tracks
		.filter((track) => track.kind === kind && !track.locked && track.visible !== false)
		.toSorted((left, right) =>
			kind === 'video' ? left.order - right.order : right.order - left.order
		)
		.find((track) => trackIsOpen(track.id, from, durationInFrames, itemType));
	return open ?? newTrack(kind, kind === 'video' ? 'Overlay' : 'Audio');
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
	const type = itemKind(media);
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
		const type = itemKind(media);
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
			track = targetTrack(trackKind, type, from, from + durationInFrames, options.preferredTrackId);
		}
		if (!timelineStore.tracks.some((candidate) => candidate.id === track.id)) {
			timelineStore._setTracks([...timelineStore.tracks, track]);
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
	const kind = mediaTimelineKind(media);
	const track = effectiveMediaTracks(timelineStore.tracks)
		.filter(
			(candidate) => candidate.kind === kind && !candidate.locked && candidate.visible !== false
		)
		.toSorted((left, right) => left.order - right.order);
	return insertMediaAtFrame(media, timelineStore.maxItemEndFrame, {
		preferredTrackId: kind === 'video' ? track.at(-1)?.id : track[0]?.id
	});
}
