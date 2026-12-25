/* Transition edits shared by editor commands, galleries and the agent. */
import type { TransitionDirection, TransitionPropertyValue } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { resolveTransitionTargetFromSelection, touchingTransitionPair } from '../transition-drop';
import { effectiveMediaTracks, isTrackEffectivelyLocked } from '../utils/track-groups';
import type { TimelineActionResult } from './clip-edits';
import {
	addTransition,
	updateTransition,
	updateTransitionPresentation
} from './transitions.svelte';
import { transitionsStore } from './transitions-store.svelte';

type TransitionFailure = 'missing' | 'locked' | 'no-neighbor' | 'too-short' | 'rejected';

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
		return { ok: false, code: touches ? 'too-short' : 'no-neighbor' };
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

/** The clip before the cut closest to a frame, for a transition added with nothing selected. */
export function clipBeforeNearestCut(frame: number): string | null {
	let nearest: { itemId: string; distance: number } | null = null;
	for (const item of timelineStore.items) {
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) continue;
		if (!touchingTransitionPair(item, 'right', timelineStore.items)) continue;
		const distance = Math.abs(item.from + item.durationInFrames - frame);
		if (!nearest || distance < nearest.distance) nearest = { itemId: item.id, distance };
	}
	return nearest?.itemId ?? null;
}

/** Sets controls of a transition; the others keep their values. */
export function setTransitionProperties(
	transitionId: string,
	properties: Record<string, TransitionPropertyValue>
): boolean {
	const current = transitionsStore.list.find((entry) => entry.id === transitionId);
	return (
		current !== undefined &&
		updateTransition(transitionId, { properties: { ...current.properties, ...properties } })
	);
}

/** One transition for many clips, as one undo step. Clips without a fitting cut are named. */
export function applyTransitionAtClips(input: {
	itemIds: readonly string[];
	presentation: string;
	direction?: TransitionDirection;
	properties?: Record<string, TransitionPropertyValue>;
}): { transitionIds: string[]; skipped: { itemId: string; code: TransitionFailure }[] } {
	return execute('APPLY_TRANSITIONS', () => {
		const transitionIds: string[] = [];
		const skipped: { itemId: string; code: TransitionFailure }[] = [];
		for (const itemId of new Set(input.itemIds)) {
			const result = applyTransitionAtClip({ ...input, itemId });
			if (!result.ok) {
				skipped.push({ itemId, code: result.code });
				continue;
			}
			if (input.properties) setTransitionProperties(result.transitionId, input.properties);
			transitionIds.push(result.transitionId);
		}
		return { transitionIds, skipped };
	});
}
