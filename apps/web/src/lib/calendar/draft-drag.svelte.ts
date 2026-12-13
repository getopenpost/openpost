import type { PlannableDraft } from './draft-plan.ts';

/**
 * The sidebar draft being dragged. Browsers hide drag data until drop, so
 * Calendar drop targets read this to decide whether to accept the draft.
 */
export const draftDrag = $state<{ current: PlannableDraft | null }>({
	current: null
});
