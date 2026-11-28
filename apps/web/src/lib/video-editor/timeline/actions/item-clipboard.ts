import { addItems, removeItems, setCurrentFrame } from './items';
import { planTimelineClipboardPaste } from '../item-clipboard';
import { itemClipboardStore } from '../stores/item-clipboard-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';
import { snapshotTimelineState } from '../utils/state-snapshot.svelte';
import type { TimelineActionResult } from './clip-edits';

function pasteTimelineItemClipboard(activeTrackId: string | null): string[] {
	if (!itemClipboardStore.hasItems) return [];
	const items = planTimelineClipboardPaste({
		clipboard: itemClipboardStore.items.map((item) => snapshotTimelineState(item)),
		currentFrame: timelineStore.currentFrame,
		existingItems: timelineStore.items,
		tracks: timelineStore.tracks,
		activeTrackId
	});
	if (items.length === 0) return [];
	addItems(items);
	if (itemClipboardStore.operation === 'cut') itemClipboardStore.clear();
	return items.map((item) => item.id);
}

/** Copies clips to the timeline clipboard; `cut` also removes the clips it copied. */
export function copyTimelineItems(input: {
	itemIds: readonly string[];
	cut: boolean;
	includeLinked: boolean;
}): TimelineActionResult<{ copied: number }, 'nothing-selected' | 'nothing-removed'> {
	const ids = input.includeLinked
		? expandSelectionWithLinkedItems(timelineStore.items, [...input.itemIds])
		: [...input.itemIds];
	const items = timelineStore.items.filter((item) => ids.includes(item.id));
	if (items.length === 0) return { ok: false, code: 'nothing-selected' };
	let copied = items.map((item) => snapshotTimelineState(item));
	if (input.cut) {
		const removed = new Set(removeItems(ids, false));
		if (removed.size === 0) return { ok: false, code: 'nothing-removed' };
		copied = copied.filter((item) => removed.has(item.id));
	}
	itemClipboardStore.copy(copied, input.cut ? 'cut' : 'copy');
	return { ok: true, copied: copied.length };
}

/** Pastes the timeline clipboard at a frame, preferring a track. */
export function pasteTimelineItems(input: {
	frame: number;
	trackId: string | null;
}): TimelineActionResult<{ pasted: string[] }, 'empty'> {
	setCurrentFrame(input.frame);
	const pasted = pasteTimelineItemClipboard(input.trackId);
	return pasted.length > 0 ? { ok: true, pasted } : { ok: false, code: 'empty' };
}
