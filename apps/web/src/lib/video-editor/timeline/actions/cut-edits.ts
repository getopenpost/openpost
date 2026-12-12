/*
 * The one-key cutting gestures merged from Quick Cut: Extract In/Out removes
 * the marked range and closes it, and disabling a clip keeps its place while
 * playback and export skip it.
 */
import { timelineStore } from '../stores/timeline-store.svelte';
import { executeAtomic, execute } from '../commands/command-store.svelte';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { rippleDeleteItems, splitItemsAtFrame } from './items';
import type { TimelineActionResult } from './clip-edits';

export type ExtractRangeFailure = 'no-range' | 'nothing-removed';

/**
 * Remove the timeline between `startFrame` and `endFrame` on every unlocked
 * track and ripple the remainder left, as one undo entry. Clears In/Out and
 * parks the playhead at the cut.
 */
export function extractRange(input: {
	startFrame: number;
	endFrame: number;
}): TimelineActionResult<{ removed: string[]; frame: number }, ExtractRangeFailure> {
	const startFrame = Math.max(0, Math.round(input.startFrame));
	const endFrame = Math.round(input.endFrame);
	if (endFrame <= startFrame) return { ok: false, code: 'no-range' };
	let removed: string[] = [];
	executeAtomic('EXTRACT_RANGE', () => {
		splitItemsAtFrame(startFrame);
		splitItemsAtFrame(endFrame);
		const inside = timelineStore.items
			.filter(
				(item) =>
					!item.sequenceColorGrade &&
					item.from >= startFrame &&
					item.from + item.durationInFrames <= endFrame &&
					!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
			)
			.map((item) => item.id);
		removed = inside.length > 0 ? rippleDeleteItems(inside, true).removed : [];
		if (removed.length > 0) {
			timelineStore._setInPoint(null);
			timelineStore._setOutPoint(null);
			timelineStore._setCurrentFrame(startFrame);
		}
	});
	return removed.length > 0
		? { ok: true, removed, frame: startFrame }
		: { ok: false, code: 'nothing-removed' };
}

/**
 * Enable or disable clips and their linked companions. Without `disabled`, the
 * first clip's state flips for all of them.
 */
export function setClipsDisabled(input: {
	itemIds: readonly string[];
	disabled?: boolean;
}): TimelineActionResult<{ itemIds: string[]; disabled: boolean }, 'missing' | 'locked'> {
	const ids = expandSelectionWithLinkedItems(timelineStore.items, [...input.itemIds]);
	const items = ids.map((id) => timelineStore.itemById.get(id));
	const missing = ids.find((_, index) => !items[index]);
	if (missing || ids.length === 0) return { ok: false, code: 'missing', itemId: missing };
	const locked = items.find((item) =>
		isTrackEffectivelyLocked(item!.trackId, timelineStore.tracks)
	);
	if (locked) return { ok: false, code: 'locked', itemId: locked.id };
	const first = timelineStore.itemById.get(input.itemIds[0] ?? ids[0]!);
	const disabled = input.disabled ?? !first?.disabled;
	execute(disabled ? 'DISABLE_CLIPS' : 'ENABLE_CLIPS', () =>
		timelineStore._updateItems(
			ids.map((id) => ({
				id,
				patch: { disabled: disabled ? true : undefined }
			}))
		)
	);
	return { ok: true, itemIds: ids, disabled };
}

/** Play another audio stream of the clips' source file, as one undo entry. */
export function setAudioStream(
	itemIds: readonly string[],
	audioStreamIndex: number | undefined
): void {
	execute('SET_AUDIO_STREAM', () =>
		timelineStore._updateItems(itemIds.map((id) => ({ id, patch: { audioStreamIndex } })))
	);
}
