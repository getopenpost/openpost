/* Transition edits shared by editor commands, galleries and the agent. */
import type { TransitionDirection } from '../../project/types';
import { timelineStore } from '../stores/timeline-store.svelte';
import { resolveTransitionTargetFromSelection, touchingTransitionPair } from '../transition-drop';
import { effectiveMediaTracks, isTrackEffectivelyLocked } from '../utils/track-groups';
import type { TimelineActionResult } from './clip-edits';
import { addTransition, updateTransitionPresentation } from './transitions.svelte';
import { transitionsStore } from './transitions-store.svelte';

type TransitionFailure = 'missing' | 'locked' | 'no-neighbor' | 'no-handles' | 'rejected';

/** Adds a crossfade between a clip and the next clip that touches it on its track. */
export function addCrossfadeAfter(input: {
	itemId: string;
}): TimelineActionResult<{ transitionId: string }, TransitionFailure> {
	const item = timelineStore.itemById.get(input.itemId);
	if (!item) return { ok: false, code: 'missing' };
	const next = (timelineStore.itemsByTrackId.get(item.trackId) ?? [])
		.filter((other) => other.from >= item.from + item.durationInFrames - 1)
		.sort((a, b) => a.from - b.from)[0];
	if (!next) return { ok: false, code: 'no-neighbor' };
	try {
		return {
			ok: true,
			transitionId: addTransition(item.id, next.id, 'crossfade')
		};
	} catch {
		return { ok: false, code: 'rejected' };
	}
}

/** Changes an existing transition's presentation, keeping its timing where possible. */
export function setTransitionPresentation(input: {
	transitionId: string;
	presentation: string;
	direction?: TransitionDirection;
}): TimelineActionResult<{ transitionId: string }, TransitionFailure> {
	const transition = transitionsStore.list.find((entry) => entry.id === input.transitionId);
	if (!transition) return { ok: false, code: 'missing' };
	const locked = [transition.fromItemId, transition.toItemId].some((id) => {
		const item = timelineStore.itemById.get(id);
		return item !== undefined && isTrackEffectivelyLocked(item.trackId, timelineStore.tracks);
	});
	if (locked) return { ok: false, code: 'locked' };
	return updateTransitionPresentation(transition.id, input.presentation, input.direction)
		? { ok: true, transitionId: transition.id }
		: { ok: false, code: 'rejected' };
}

/**
 * Applies a transition presentation at the nearest editable edge of a clip:
 * its right edge first, then its left edge. An existing transition there is
 * restyled instead of duplicated.
 */
export function applyTransitionAtClip(input: {
	itemId: string;
	presentation: string;
	direction?: TransitionDirection;
}): TimelineActionResult<{ transitionId: string }, TransitionFailure> {
	const target = resolveTransitionTargetFromSelection({
		selectedItemId: input.itemId,
		items: timelineStore.items,
		tracks: effectiveMediaTracks(timelineStore.tracks),
		transitions: transitionsStore.list,
		fps: timelineStore.fps,
		presentation: input.presentation
	});
	if (!target) {
		const item = timelineStore.itemById.get(input.itemId);
		const touches =
			item !== undefined &&
			(['right', 'left'] as const).some((edge) =>
				touchingTransitionPair(item, edge, timelineStore.items)
			);
		return { ok: false, code: touches ? 'no-handles' : 'no-neighbor' };
	}
	if (target.existingTransitionId) {
		return updateTransitionPresentation(
			target.existingTransitionId,
			input.presentation,
			input.direction
		)
			? { ok: true, transitionId: target.existingTransitionId }
			: { ok: false, code: 'rejected' };
	}
	try {
		const transitionId = addTransition(
			target.fromItemId,
			target.toItemId,
			'crossfade',
			target.suggestedDurationInFrames,
			{
				presentation: input.presentation,
				direction: input.direction,
				alignment: target.alignment
			}
		);
		return { ok: true, transitionId };
	} catch {
		return { ok: false, code: 'rejected' };
	}
}
