/**
 * Fast-path item resolution and bounded frame-window indexing for the program preview.
 * Keeps per-frame playback work O(1) when clips have no keyframes and timeline
 * membership does not change between frames.
 */

import type { TimelineItem } from '../project/types';
import {
	resolveAnimatedItemAt,
	type AnimatedItemMotionContext
} from '../timeline/animated-properties';

/** Return `item` directly when it has no animation tracks, avoiding per-frame cloning. */
export function resolvePreviewItemAt(
	item: TimelineItem,
	absoluteFrame: number,
	motionContext?: AnimatedItemMotionContext
): TimelineItem {
	if (
		!item.keyframes &&
		!item.vectorKeyframes &&
		!item.motionLayers?.length &&
		!item.transformParent
	) {
		return item;
	}
	return resolveAnimatedItemAt(item, absoluteFrame, motionContext);
}

export interface FrameIntervalEntry<T> {
	start: number;
	end: number;
	value: T;
}

/**
 * Cache an interval-filtered slice over `[validFrom, validUntil)` so consecutive
 * playback frames inside the same boundary span return the previous array in O(1).
 */
export class FrameWindowCache<T> {
	private validFrom = 0;
	private validUntil = -1;
	private cached: T[] = [];
	private source: readonly FrameIntervalEntry<T>[] | null = null;

	query(entries: readonly FrameIntervalEntry<T>[], frame: number): T[] {
		if (entries === this.source && frame >= this.validFrom && frame < this.validUntil) {
			return this.cached;
		}
		let lower = Number.NEGATIVE_INFINITY;
		let upper = Number.POSITIVE_INFINITY;
		const next: T[] = [];
		for (let index = 0; index < entries.length; index++) {
			const entry = entries[index]!;
			if (entry.end <= frame) {
				if (entry.end > lower) lower = entry.end;
				continue;
			}
			if (entry.start > frame) {
				if (entry.start < upper) upper = entry.start;
				continue;
			}
			if (entry.start > lower) lower = entry.start;
			if (entry.end < upper) upper = entry.end;
			next.push(entry.value);
		}
		this.source = entries;
		this.validFrom = lower;
		this.validUntil = upper;
		if (
			this.cached.length === next.length &&
			this.cached.every((item, idx) => item === next[idx])
		) {
			return this.cached;
		}
		this.cached = next;
		return next;
	}

	reset(): void {
		this.source = null;
		this.validFrom = 0;
		this.validUntil = -1;
		this.cached = [];
	}
}
