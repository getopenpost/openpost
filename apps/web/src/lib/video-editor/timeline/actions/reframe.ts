/*
 * Reframe: fit or fill the canvas with photos and videos in one edit, for a
 * whole selection or every clip, as after switching a talk to 9:16.
 */
import type { TimelineItem } from '../../project/types';
import { mediaPool } from '../../media/pool.svelte';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { executeAtomic } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { setAnimatedProperties } from './keyframes';

export type ReframeMode = 'fit' | 'fill';

/** A width and height in pixels: a source, the canvas or a fitted box. */
export interface ReframeSize {
	width: number;
	height: number;
}

/** Media size for Fit and Fill; text and shapes have no intrinsic size. */
export function reframeSourceSize(item: TimelineItem): ReframeSize | null {
	if (item.type !== 'video' && item.type !== 'image') return null;
	const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	const width = item.sourceWidth ?? media?.width;
	const height = item.sourceHeight ?? media?.height;
	return width && height ? { width, height } : null;
}

/** The centred box that fits inside (`fit`) or covers (`fill`) a frame. */
export function reframeBox(size: ReframeSize, frame: ReframeSize, mode: ReframeMode): ReframeSize {
	const scale = (mode === 'fit' ? Math.min : Math.max)(
		frame.width / size.width,
		frame.height / size.height
	);
	return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
}

/** Photos and videos a reframe can act on: the given ones, or every one on the timeline. */
export function reframeTargets(itemIds?: readonly string[]): TimelineItem[] {
	const wanted = itemIds ? new Set(itemIds) : null;
	return timelineStore.items.filter(
		(item) =>
			(!wanted || wanted.has(item.id)) &&
			reframeSourceSize(item) !== null &&
			!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
	);
}

/** Centres and fits or fills every target in one undo entry. Returns how many changed. */
export function reframeItems(mode: ReframeMode, itemIds?: readonly string[]): number {
	const frame: ReframeSize = {
		width: sequenceStore.activeWidth,
		height: sequenceStore.activeHeight
	};
	let changed = 0;
	executeAtomic('REFRAME_CLIPS', () => {
		for (const item of reframeTargets(itemIds)) {
			const box = reframeBox(reframeSourceSize(item)!, frame, mode);
			if (setAnimatedProperties(item.id, item.from, { x: 0, y: 0, ...box }, () => false)) {
				changed += 1;
			}
		}
	});
	return changed;
}

/**
 * Whether a source and the frame point different ways (landscape in a vertical
 * frame or the reverse). Near-square sources fit either way and never count.
 */
export function crossesOrientation(size: ReframeSize, frame: ReframeSize): boolean {
	const source = size.width / size.height;
	const target = frame.width / frame.height;
	return (source > 1.1 && target < 0.9) || (source < 0.9 && target > 1.1);
}
