import { editorSelection } from '../editor-selection.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

/**
 * Cutting words out of a selected clip leaves several pieces. All of them stay selected, so the
 * text of "This clip" does not disappear after the first cut.
 */
export function keepPiecesSelected<T>(edit: () => T): T {
	const selected = editorSelection.ids.flatMap((id) => timelineStore.itemById.get(id) ?? []);
	const before = new Set(timelineStore.items.map((item) => item.id));
	const primary = editorSelection.itemId;
	const result = edit();
	const ids = timelineStore.items
		.filter((item) =>
			selected.some(
				(clip) =>
					clip.id === item.id ||
					(!before.has(item.id) &&
						clip.trackId === item.trackId &&
						clip.mediaId === item.mediaId &&
						(clip.originId ?? clip.id) === item.originId &&
						(item.sourceStart ?? 0) >= (clip.sourceStart ?? 0) &&
						(item.sourceStart ?? 0) < (clip.sourceEnd ?? Number.POSITIVE_INFINITY))
			)
		)
		.map((item) => item.id);
	const same = ids.length === selected.length && selected.every((clip) => ids.includes(clip.id));
	if (ids.length > 0 && !same)
		editorSelection.selectItems(ids, primary && ids.includes(primary) ? primary : ids[0]);
	return result;
}
