/**
 * Transitions domain store.
 *
 * Kept separate from transition *actions* so the snapshot system can import
 * it without a circular dependency through the command store.
 */

import type { TimelineItem, TimelineTransition } from '../../project/types';
import { timelineStore } from '../stores/timeline-store.svelte';
import { calculateTransitionPortions } from '../transition-planner';

// Replaced wholesale by the transition actions, never mutated in place.
let transitions = $state.raw<TimelineTransition[]>([]);

export const transitionsStore = {
	get list(): TimelineTransition[] {
		return transitions;
	},
	forItem(itemId: string): TimelineTransition | undefined {
		return transitions.find((t) => t.fromItemId === itemId || t.toItemId === itemId);
	},
	incomingFor(itemId: string): TimelineTransition | undefined {
		return transitions.find((transition) => transition.toItemId === itemId);
	},
	outgoingFor(itemId: string): TimelineTransition | undefined {
		return transitions.find((transition) => transition.fromItemId === itemId);
	},
	between(fromItemId: string, toItemId: string): TimelineTransition | undefined {
		return transitions.find(
			(transition) => transition.fromItemId === fromItemId && transition.toItemId === toItemId
		);
	},
	/** The in-progress transition overlapping a frame inside an item, if any. */
	at(item: { id: string; from: number }, relativeFrame: number): TimelineTransition | null {
		for (const t of transitions) {
			if (t.fromItemId !== item.id) continue;
			const from = timelineStore.itemById.get(t.fromItemId);
			if (!from) continue;
			const { leftPortion } = calculateTransitionPortions(t.durationInFrames, t.alignment);
			const start = from.durationInFrames - leftPortion;
			if (relativeFrame >= start) return t;
		}
		for (const t of transitions) {
			if (t.toItemId !== item.id) continue;
			const { rightPortion } = calculateTransitionPortions(t.durationInFrames, t.alignment);
			if (relativeFrame < rightPortion) return t;
		}
		return null;
	},
	setAll(list: TimelineTransition[]): void {
		transitions = list;
	},
	clear(): void {
		transitions = [];
	}
};

export type { TimelineItem };
