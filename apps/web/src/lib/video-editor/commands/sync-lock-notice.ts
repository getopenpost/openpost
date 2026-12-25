import { formatNumber } from '#lib/components/editor-density/scrub-math.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import type { SyncLockCut } from '../timeline/actions/sync-lock-ripple';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

/** Names what a ripple cut from clips on other, sync-locked tracks (TL-09). */
export function syncLockCutNotice(cuts: readonly SyncLockCut[]): string | undefined {
	if (cuts.length === 0) return undefined;
	const frames = cuts.reduce((sum, cut) => sum + cut.frames, 0);
	const seconds = formatNumber(frames / Math.max(1, timelineStore.fps), 1, getLocaleTag());
	return cuts.length === 1
		? m.video_editor_sync_lock_ripple_cut({ seconds, name: cuts[0]!.label })
		: m.video_editor_sync_lock_ripple_cut_many({ seconds, count: cuts.length });
}
