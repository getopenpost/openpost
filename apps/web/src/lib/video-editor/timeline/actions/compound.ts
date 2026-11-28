/* Compound clip edits shared by editor commands and the agent. */
import type { SubComposition } from '../../project/types';
import { createCompoundClip, dissolveCompoundClip } from '../../sequences/sequence-actions';
import { timelineStore } from '../stores/timeline-store.svelte';
import type { TimelineActionResult } from './clip-edits';

/** Nests clips (and their linked companions) into a new compound sequence. */
export function createCompound(input: {
	itemIds: readonly string[];
	name: string;
	editorKind?: SubComposition['editorKind'];
}): TimelineActionResult<
	{ compositionId: string; wrapperIds: string[] },
	'nothing-selected' | 'rejected'
> {
	if (input.itemIds.length === 0) return { ok: false, code: 'nothing-selected' };
	const compositionId = createCompoundClip([...input.itemIds], input.name, input.editorKind);
	if (!compositionId) return { ok: false, code: 'rejected' };
	const wrapperIds = timelineStore.items
		.filter((item) => item.compositionId === compositionId)
		.map((item) => item.id);
	return { ok: true, compositionId, wrapperIds };
}

/** Replaces a compound clip with the clips it contains. */
export function dissolveCompound(input: {
	itemId: string;
}): TimelineActionResult<{ restored: string[] }, 'not-compound' | 'rejected'> {
	if (!timelineStore.itemById.get(input.itemId)?.compositionId)
		return { ok: false, code: 'not-compound' };
	const restored = dissolveCompoundClip(input.itemId);
	return restored.length > 0 ? { ok: true, restored } : { ok: false, code: 'rejected' };
}
