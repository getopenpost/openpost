/**
 * Gesture factories for inspector controls over a multi-selection. Every
 * control writes all target items live while dragging and records one undo
 * entry and one autosave per gesture (`createPropertyGesture`).
 */
import type { KeyframeProperty, TimelineItem } from '../project/types';
import { updateAnimatedPropertiesLive } from '../timeline/actions/keyframes';
import { createPropertyGesture } from '../timeline/actions/property-gesture';
import { autoKeyframeStore } from '../timeline/stores/auto-keyframe-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';

export interface InspectorTargets {
	/** Current target items; read at gesture time, never cached. */
	items: () => readonly TimelineItem[];
	onedit: () => void;
}

export function targetsLocked(items: readonly TimelineItem[]): boolean {
	return items.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks));
}

/** Animatable values: keys at the playhead when the property animates or auto-key is armed. */
export function animatedPropertyGesture(
	targets: InspectorTargets,
	values: (value: number, item: TimelineItem) => Partial<Record<KeyframeProperty, number>>
) {
	return createPropertyGesture({
		enabled: () => targets.items().length > 0 && !targetsLocked(targets.items()),
		command: () => ({
			type: 'SET_ANIMATED_PROPERTIES',
			payload: {
				ids: targets.items().map((item) => item.id),
				properties: Object.keys(values(1, targets.items()[0]!))
			}
		}),
		write: (value) => {
			const frame = timelineStore.currentFrame;
			for (const item of targets.items()) {
				updateAnimatedPropertiesLive(item.id, frame, values(value, item), (property) =>
					autoKeyframeStore.isEnabled(item.id, property)
				);
			}
		},
		onedit: targets.onedit
	});
}

/** Non-animated fields: one patch per changed item, written without history while live. */
export function staticFieldGesture(
	targets: InspectorTargets,
	command: string,
	patch: (value: number, item: TimelineItem) => Partial<TimelineItem> | null
) {
	return createPropertyGesture({
		enabled: () => targets.items().length > 0 && !targetsLocked(targets.items()),
		command: () => ({
			type: command,
			payload: { ids: targets.items().map((item) => item.id) }
		}),
		write: (value) => {
			const updates = targets.items().flatMap((item) => {
				const next = patch(value, item);
				return next ? [{ id: item.id, patch: next }] : [];
			});
			if (updates.length > 0) timelineStore._updateItems(updates);
		},
		onedit: targets.onedit
	});
}

/** A numeric field by name, clamped, skipping items that already hold the value. */
export function numberFieldGesture<K extends keyof TimelineItem>(
	targets: InspectorTargets,
	command: string,
	field: K,
	clamp: (value: number, item: TimelineItem) => number = (value) => value,
	fallback = 0
) {
	return staticFieldGesture(targets, command, (value, item) => {
		const next = clamp(value, item);
		if (Math.abs(Number(item[field] ?? fallback) - next) < 1e-9) return null;
		// SAFETY: callers pass numeric TimelineItem fields only (K's values are numbers).
		return { [field]: next } as Partial<TimelineItem>;
	});
}
