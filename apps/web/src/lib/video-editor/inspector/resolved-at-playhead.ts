/**
 * Inspector reads of animated values. A clip without animation resolves to
 * itself and never reads the playhead, so playback does not re-render its
 * sections; animated clips resolve once per section at the parked playhead
 * (`timelineStore.currentFrame`), not once per field.
 */
import type { TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { resolveAnimatedItemLocalAt } from '../timeline/animated-properties';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

function itemAnimates(item: TimelineItem): boolean {
	if (item.keyframes && Object.values(item.keyframes).some((track) => track?.frames.length)) {
		return true;
	}
	if (item.vectorKeyframes && Object.values(item.vectorKeyframes).some((keys) => keys?.length)) {
		return true;
	}
	return Boolean(
		item.motionLayers?.length ||
		item.motionModifiers?.length ||
		item.propertyLinks?.some((link) => link.enabled) ||
		item.expressions?.some((expression) => expression.enabled)
	);
}

export interface InspectorResolveContext {
	frame: () => number;
	fps: number;
	frameWidth: number;
	frameHeight: number;
	items: () => TimelineItem[];
}

/** Each item resolved at the playhead, keyed by id. */
export function resolveAtPlayhead(
	items: readonly TimelineItem[],
	context: InspectorResolveContext
): Map<string, TimelineItem> {
	const resolved = new Map<string, TimelineItem>();
	let frame: number | null = null;
	for (const item of items) {
		if (!itemAnimates(item)) {
			resolved.set(item.id, item);
			continue;
		}
		frame ??= context.frame();
		resolved.set(
			item.id,
			resolveAnimatedItemLocalAt(item, frame, {
				fps: context.fps,
				frameWidth: context.frameWidth,
				frameHeight: context.frameHeight,
				items: context.items()
			})
		);
	}
	return resolved;
}

/** The shared value of `read` across items, or null when they differ ("Mixed"). */
export function sharedValue<T>(
	items: readonly TimelineItem[],
	read: (item: TimelineItem) => T,
	equal: (left: T, right: T) => boolean = Object.is
): T | null {
	if (items.length === 0) return null;
	const first = read(items[0]!);
	for (let index = 1; index < items.length; index++) {
		if (!equal(first, read(items[index]!))) return null;
	}
	return first;
}

/** `sharedValue` for numbers, equal within `tolerance`. */
export function sharedNumber(
	items: readonly TimelineItem[],
	read: (item: TimelineItem) => number,
	tolerance = 1e-6
): number | null {
	return sharedValue(items, read, (left, right) => Math.abs(left - right) <= tolerance);
}

/** `resolveAtPlayhead` against the active sequence and the parked playhead. */
export function resolveInActiveSequence(items: readonly TimelineItem[]): Map<string, TimelineItem> {
	return resolveAtPlayhead(items, {
		frame: () => timelineStore.currentFrame,
		fps: timelineStore.fps,
		frameWidth: sequenceStore.activeWidth,
		frameHeight: sequenceStore.activeHeight,
		items: () => timelineStore.items
	});
}
