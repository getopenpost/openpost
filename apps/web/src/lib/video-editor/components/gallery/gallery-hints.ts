/**
 * The gallery's one click rule in words: an asset that supports the current
 * selection applies to it, anything else is added at the playhead. These read
 * the stores only when a hint is shown, never per frame.
 */
import { m } from '#lib/paraglide/messages.js';
import { formatMediaDuration } from '../../media/library-view';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';

export function addAtPlayheadHint(): string {
	const seconds = timelineStore.currentFrame / Math.max(1, timelineStore.fps);
	return m.video_editor_gallery_add_at({ time: formatMediaDuration(seconds) });
}

export function applyToHint(itemIds: readonly string[]): string {
	const first = timelineStore.itemById.get(itemIds[0] ?? '');
	if (itemIds.length > 1) return m.video_editor_gallery_apply_to_count({ count: itemIds.length });
	return m.video_editor_gallery_apply_to({ name: first?.label ?? '' });
}

/** "Apply to <clip>" when `targets` is non-empty, otherwise "Add at <playhead>". */
export function applyOrAddHint(targets: readonly string[]): string {
	return targets.length > 0 ? applyToHint(targets) : addAtPlayheadHint();
}
