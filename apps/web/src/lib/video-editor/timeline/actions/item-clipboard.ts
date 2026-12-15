import { checkPointerBudget } from '../../demo/cursor-import.ts';
import { sequenceStore } from '../../sequences/sequence-store.svelte.ts';
import { addItems, removeItems, setCurrentFrame } from './items';
import { planTimelineClipboardPaste } from '../item-clipboard';
import { itemClipboardStore } from '../stores/item-clipboard-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';
import { snapshotTimelineState } from '../utils/state-snapshot.svelte';
import type { TimelineActionResult } from './clip-edits';
import { execute } from '../commands/command-store.svelte';
import { ensureOpenTrackForRange } from './track-placement';

/**
 * A clipboard from one track pastes by the placement rule: the track the
 * caller names, else the targeted track, stacking outward when the range at
 * the playhead is occupied. Multi-track clipboards keep their tracks.
 */
function pasteTrackId(activeTrackId: string | null): string | null {
	const clipboard = itemClipboardStore.items;
	if (new Set(clipboard.map((item) => item.trackId)).size !== 1) return activeTrackId;
	const first = clipboard[0]!;
	const start = Math.min(...clipboard.map((item) => item.from));
	const end = Math.max(...clipboard.map((item) => item.from + item.durationInFrames));
	return ensureOpenTrackForRange({
		kind: first.type === 'audio' ? 'audio' : 'video',
		itemType: first.type,
		from: timelineStore.currentFrame,
		durationInFrames: Math.max(1, end - start),
		preferredTrackId: activeTrackId ?? undefined
	}).id;
}

function pasteTimelineItemClipboard(activeTrackId: string | null): string[] {
	if (!itemClipboardStore.hasItems) return [];
	const missing = itemClipboardStore.pointerTracks.filter(
		(t) => !timelineStore.pointerTracks.some((existing) => existing.id === t.id)
	);
	if (missing.length) {
		const project = sequenceStore.projectTimeline();
		try {
			checkPointerBudget([
				...(project.pointerTracks ?? []),
				...(project.compositions?.flatMap((c) => c.pointerTracks ?? []) ?? []),
				...missing
			]);
		} catch {
			return [];
		}
	}
	return execute('PASTE_ITEMS', () => {
		const items = planTimelineClipboardPaste({
			clipboard: itemClipboardStore.items.map((item) => snapshotTimelineState(item)),
			currentFrame: timelineStore.currentFrame,
			existingItems: timelineStore.items,
			tracks: timelineStore.tracks,
			activeTrackId: pasteTrackId(activeTrackId)
		});
		if (items.length === 0) return [];
		if (missing.length)
			timelineStore._setPointerTracks([...timelineStore.pointerTracks, ...missing]);
		addItems(items);
		if (itemClipboardStore.operation === 'cut') itemClipboardStore.clear();
		return items.map((item) => item.id);
	});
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
	itemClipboardStore.copy(copied, input.cut ? 'cut' : 'copy', timelineStore.pointerTracks);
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
