/*
 * Place ranges of sources back to back on one track: cut-list import, the
 * Quick trim preset and Quick Cut project conversion all build timelines this way.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { editorSession } from '../../editor.svelte';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { effectiveMediaTracks } from '../utils/track-groups';
import { mediaClipItem } from './insert-media';
import { createDefaultTracks } from '../../project/defaults';

export interface SourceRangeClip {
	/** Source seconds. */
	start: number;
	end: number;
	name?: string;
	disabled?: boolean;
	audioStreamIndex?: number;
	videoStreamIndex?: number;
}

/** Clips for each media's ranges in order, starting at `from` on `trackId`. */
export function sourceRangeItems(
	entries: ReadonlyArray<{ media: MediaMetadata; range: SourceRangeClip }>,
	options: {
		trackId: string;
		from: number;
		fps: number;
		canvas: { width: number; height: number };
	}
): TimelineItem[] {
	let frame = options.from;
	return entries.map(({ media, range }) => {
		const durationInFrames = Math.max(1, Math.round((range.end - range.start) * options.fps));
		const item = mediaClipItem(media, {
			trackId: options.trackId,
			from: frame,
			durationInFrames,
			fps: options.fps,
			canvas: options.canvas,
			label: range.name || media.fileName
		});
		const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : options.fps;
		frame += durationInFrames;
		const clip: TimelineItem = {
			...item,
			sourceStart: Math.max(0, Math.round(range.start * sourceFps)),
			sourceEnd: Math.max(1, Math.round(range.end * sourceFps))
		};
		if (range.disabled) clip.disabled = true;
		if (range.audioStreamIndex !== undefined) clip.audioStreamIndex = range.audioStreamIndex;
		if (range.videoStreamIndex !== undefined) clip.videoStreamIndex = range.videoStreamIndex;
		return clip;
	});
}

/** The bottom visible video track (V1), or the top audio track for audio-only media. */
export function primaryTrack(
	tracks: readonly TimelineTrack[],
	kind: 'video' | 'audio'
): TimelineTrack | undefined {
	return effectiveMediaTracks([...tracks])
		.filter((track) => track.kind === kind && !track.locked && track.visible !== false)
		.toSorted((left, right) =>
			kind === 'video' ? right.order - left.order : left.order - right.order
		)[0];
}

export interface InsertedSourceRanges {
	itemIds: string[];
	/** The frame after the last new clip. */
	endFrame: number;
}

/**
 * Append one clip per range at the end of the timeline on V1 (or the audio
 * track for audio files), as a single undo entry.
 */
export function insertSourceRanges(
	media: MediaMetadata,
	ranges: readonly SourceRangeClip[],
	options: { frame?: number; trackId?: string } = {}
): InsertedSourceRanges {
	const trackId =
		options.trackId ??
		primaryTrack(timelineStore.tracks, media.tags.includes('audio') ? 'audio' : 'video')?.id;
	if (!trackId) return { itemIds: [], endFrame: timelineStore.maxItemEndFrame };
	const items = sourceRangeItems(
		ranges.map((range) => ({ media, range })),
		{
			trackId,
			from: Math.max(0, Math.round(options.frame ?? timelineStore.maxItemEndFrame)),
			fps: timelineStore.fps,
			canvas: {
				width: sequenceStore.activeSequence?.width ?? editorSession.project?.metadata.width ?? 1920,
				height:
					sequenceStore.activeSequence?.height ?? editorSession.project?.metadata.height ?? 1080
			}
		}
	);
	execute('INSERT_SOURCE_RANGES', () => {
		for (const item of items) timelineStore._addItem(item);
	});
	const last = items.at(-1);
	return {
		itemIds: items.map((item) => item.id),
		endFrame: last ? last.from + last.durationInFrames : timelineStore.maxItemEndFrame
	};
}

/** A new sequence tab holding one range of `media` on V1, as one undo entry. Returns its id. */
export function createRangeSequence(
	name: string,
	media: MediaMetadata,
	range: SourceRangeClip
): string {
	return execute('CREATE_SEQUENCE', () => {
		const id = crypto.randomUUID();
		const tracks = createDefaultTracks();
		const kind = media.tags.includes('audio') ? 'audio' : 'video';
		const width = sequenceStore.activeWidth;
		const height = sequenceStore.activeHeight;
		const items = sourceRangeItems([{ media, range }], {
			trackId: primaryTrack(tracks, kind)!.id,
			from: 0,
			fps: timelineStore.fps,
			canvas: { width, height }
		});
		sequenceStore.addComposition(
			{
				id,
				name,
				editorKind: 'sequence',
				items,
				tracks,
				transitions: [],
				fps: timelineStore.fps,
				width,
				height,
				durationInFrames: items[0]?.durationInFrames ?? 0
			},
			true
		);
		return id;
	});
}
