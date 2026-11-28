/* Splits a video clip at the scene changes detected in its source. */
import { cutFramesForItem } from '../../media/scene-math';
import { scanSceneCuts } from '../../media/scene-scan';
import { mediaPool } from '../../media/pool.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import type { TimelineActionResult } from './clip-edits';
import { splitAtScenes } from './items';

/**
 * Scans the clip's source and splits it at every cut inside the clip. Scan
 * failures other than cancellation reject.
 */
export async function splitClipAtScenes(input: {
	itemId: string;
	signal: AbortSignal;
}): Promise<
	TimelineActionResult<{ cuts: number }, 'missing' | 'locked' | 'aborted' | 'no-scenes'>
> {
	const item = timelineStore.itemById.get(input.itemId);
	const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
	if (!item || !media) return { ok: false, code: 'missing' };
	if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
		return { ok: false, code: 'locked' };
	const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : media.fps;
	const cutSourceFrames = await scanSceneCuts(media, {
		sourceFps,
		signal: input.signal
	});
	if (input.signal.aborted) return { ok: false, code: 'aborted' };
	const frames = cutFramesForItem({
		cutSourceFrames,
		sourceFps,
		sourceStart: item.sourceStart,
		speed: item.speed,
		from: item.from,
		timelineFps: timelineStore.fps
	}).filter((frame) => frame > item.from && frame < item.from + item.durationInFrames);
	if (frames.length === 0) return { ok: false, code: 'no-scenes' };
	splitAtScenes(item.id, frames);
	return { ok: true, cuts: frames.length };
}
