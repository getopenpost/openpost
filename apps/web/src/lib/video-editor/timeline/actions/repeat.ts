/*
 * Repeat a clip selection: copies placed back to back after the selection,
 * with an optional gap and end boundary, as one undoable edit. Linked clips
 * and transitions between selected clips repeat with it.
 */
import { execute } from '../commands/command-store.svelte';
import { planRepeatedItems } from '../repeat-items';
import { timelineStore } from '../stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';
import { transitionsStore } from './transitions.svelte';

export interface RepeatOptions {
	itemIds: readonly string[];
	copies: number;
	gapSeconds: number;
	/** Every copy must end by this time, in seconds. */
	endSeconds?: number;
}

/** The planned copies for the live timeline, or null when they do not fit. */
export function planRepeat(options: RepeatOptions) {
	const fps = timelineStore.fps;
	return planRepeatedItems({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		transitions: transitionsStore.list,
		selectedIds: expandSelectionWithLinkedItems(timelineStore.items, [...options.itemIds]),
		copies: options.copies,
		gapFrames: Math.round(options.gapSeconds * fps),
		endFrame: options.endSeconds === undefined ? undefined : Math.round(options.endSeconds * fps)
	});
}

/** Adds the copies in one undo entry; returns the new item ids, or null when they do not fit. */
export function repeatItems(options: RepeatOptions): string[] | null {
	const plan = planRepeat(options);
	if (!plan) return null;
	execute('REPEAT_ITEMS', () => {
		timelineStore._setItems([...timelineStore.items, ...plan.items]);
		if (plan.transitions.length > 0) {
			transitionsStore.setAll([...transitionsStore.list, ...plan.transitions]);
		}
	});
	return plan.items.map((item) => item.id);
}
