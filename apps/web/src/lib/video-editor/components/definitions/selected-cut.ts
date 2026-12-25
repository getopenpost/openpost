/* The two pictures of the cut someone is working on, for previews. */
import { editorSelection } from '../../editor-selection.svelte';
import type { SheetPictures } from '../../definitions/sheet';
import type { TimelineItem } from '../../project/types';
import { transitionsStore } from '../../timeline/actions/transitions-store.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { mediaPosterBitmap } from '../gallery/selected-clip-poster';

function selectedPair(): [TimelineItem | undefined, TimelineItem | undefined] {
	const item = (id: string) => timelineStore.itemById.get(id);
	const cut = transitionsStore.list.find(({ id }) => id === editorSelection.transitionId);
	if (cut) return [item(cut.fromItemId), item(cut.toItemId)];
	const selected = editorSelection.itemId ? item(editorSelection.itemId) : undefined;
	if (!selected) return [undefined, undefined];
	const end = selected.from + selected.durationInFrames;
	const next = timelineStore.items.find(
		(other) => other.trackId === selected.trackId && other.from === end
	);
	return [selected, next];
}

/** Null when there is no such cut; `single` needs only the first clip. */
export async function selectedCutPictures(single: boolean): Promise<SheetPictures | null> {
	const [a, b] = await Promise.all(
		selectedPair().map((entry) => (entry?.mediaId ? mediaPosterBitmap(entry.mediaId) : null))
	);
	return a && (b || single) ? { a, b: b ?? a } : null;
}
