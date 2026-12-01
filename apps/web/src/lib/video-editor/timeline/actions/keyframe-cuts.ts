/**
 * Cuts that land on source keyframes, so instant export can copy packets:
 * the export dialog's "Snap cuts to keyframes" fix, the snapping option for
 * splits and trims, and the keyframe ticks drawn on clips.
 */

import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import type { KeyframeCut } from '../../export/export-fixes';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { getSynchronizedLinkedItems } from '../utils/linked-items';
import { effectiveMediaTracks } from '../utils/track-groups';
import { calculateTrimSourceUpdate } from '../utils/trim-utils';
import { pruneInvalidTransitions } from './transitions.svelte';

function sourceFps(item: TimelineItem, fps: number): number {
	return item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
}

/** Whether a clip plays its source untouched in time, so source and timeline seconds map 1:1. */
function plainTime(item: TimelineItem): boolean {
	return (
		item.type === 'video' &&
		(item.speed ?? 1) === 1 &&
		!item.isReversed &&
		!(item.speedRamp && item.speedRamp.length > 0)
	);
}

/** Timeline frames inside a clip where its source has a keyframe. */
export function keyframeFramesForItem(
	item: TimelineItem,
	media: Pick<MediaMetadata, 'keyframeTimestamps'> | undefined,
	fps: number
): number[] {
	const keyframes = media?.keyframeTimestamps;
	if (!keyframes?.length || !plainTime(item)) return [];
	const start = (item.sourceStart ?? 0) / sourceFps(item, fps);
	const end = start + item.durationInFrames / fps;
	const frames: number[] = [];
	for (const time of keyframes) {
		if (time < start - 1e-6 || time > end + 1e-6) continue;
		frames.push(item.from + Math.round((time - start) * fps));
	}
	return frames;
}

/**
 * The timeline frame nearest `frame` where the video clip under it has a source
 * keyframe, or `frame` when there is none within `maxFrames`.
 */
export function snapFrameToKeyframe(
	frame: number,
	items: readonly TimelineItem[],
	mediaById: (id: string) => Pick<MediaMetadata, 'keyframeTimestamps'> | undefined,
	fps: number,
	maxFrames = Math.round(fps * 5)
): number {
	let best = frame;
	let distance = maxFrames + 1;
	for (const item of items) {
		if (item.type !== 'video' || item.disabled || !item.mediaId) continue;
		if (frame < item.from || frame > item.from + item.durationInFrames) continue;
		for (const candidate of keyframeFramesForItem(item, mediaById(item.mediaId), fps)) {
			const gap = Math.abs(candidate - frame);
			if (gap < distance) {
				best = candidate;
				distance = gap;
			}
		}
	}
	return best;
}

export type KeyframeCutsResult =
	| { ok: true; itemIds: string[] }
	| { ok: false; code: 'nothing-to-snap' | 'locked'; itemId?: string };

/**
 * Move each cut to its clean source time as one undoable ripple edit. Linked
 * audio follows its video, and later clips on the same tracks shift so the
 * sequence stays end to end.
 */
export function applyKeyframeCuts(cuts: readonly KeyframeCut[]): KeyframeCutsResult {
	const fps = timelineStore.fps;
	const tracks = new Map(
		effectiveMediaTracks(timelineStore.tracks).map((track) => [track.id, track])
	);
	const resolved = cuts
		.map((cut) => ({ cut, item: timelineStore.itemById.get(cut.itemId) }))
		.filter((entry): entry is { cut: KeyframeCut; item: TimelineItem } =>
			Boolean(entry.item && entry.cut.deltaFrames !== 0)
		);
	if (resolved.length === 0) return { ok: false, code: 'nothing-to-snap' };
	for (const { item } of resolved) {
		for (const member of getSynchronizedLinkedItems(timelineStore.items, item.id)) {
			if (tracks.get(member.trackId)?.locked)
				return { ok: false, code: 'locked', itemId: member.id };
		}
	}
	// Right to left, so a ripple never moves a cut that is still to be applied.
	const ordered = resolved.toSorted(
		(left, right) => edgeFrame(right.item, right.cut.edge) - edgeFrame(left.item, left.cut.edge)
	);
	const touched = new Set<string>();
	execute('SNAP_CUTS_TO_KEYFRAMES', () => {
		for (const { cut } of ordered) {
			const item = timelineStore.itemById.get(cut.itemId);
			if (!item) continue;
			for (const id of applyCut(item, cut, fps)) touched.add(id);
		}
		pruneInvalidTransitions();
	});
	return { ok: true, itemIds: [...touched] };
}

function edgeFrame(item: TimelineItem, edge: KeyframeCut['edge']): number {
	return edge === 'start' ? item.from : item.from + item.durationInFrames;
}

function applyCut(item: TimelineItem, cut: KeyframeCut, fps: number): string[] {
	const group = getSynchronizedLinkedItems(timelineStore.items, item.id);
	const delta = cut.deltaFrames;
	const durationChange = cut.edge === 'start' ? -delta : delta;
	const oldEnd = item.from + item.durationInFrames;
	const newDuration = item.durationInFrames + durationChange;
	if (newDuration < 1) return [];
	const updates = group.flatMap((member) => {
		const patch = calculateTrimSourceUpdate(member, cut.edge, delta, newDuration, fps) ?? {};
		if (member.id === item.id && cut.edge === 'start') {
			// Land exactly on the keyframe rather than on the rounded frame delta.
			patch.sourceStart = Math.max(0, Math.round(cut.sourceSeconds * sourceFps(member, fps)));
		}
		return [{ id: member.id, patch: { ...patch, durationInFrames: newDuration } }];
	});
	const groupIds = new Set(group.map((member) => member.id));
	const trackIds = new Set(group.map((member) => member.trackId));
	const moves = timelineStore.items
		.filter(
			(other) => !groupIds.has(other.id) && trackIds.has(other.trackId) && other.from >= oldEnd
		)
		.map((other) => ({
			id: other.id,
			from: Math.max(0, other.from + durationChange)
		}));
	timelineStore._updateItems(updates);
	timelineStore._moveItems(moves);
	return [...groupIds, ...moves.map((move) => move.id)];
}
