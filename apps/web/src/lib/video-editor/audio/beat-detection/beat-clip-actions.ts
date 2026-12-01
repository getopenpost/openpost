/**
 * The music clip's beat actions: Detect beats, Cut on beats and Sync clips to beats. Each runs
 * the shared beat service and beat-sync edits with the defaults a solo editor wants, and
 * reports through the shared task list like every other analysis job.
 */
import { m } from '#lib/paraglide/messages.js';
import { UserFacingError } from '#lib/errors.ts';
import { mediaTaskId, mediaTasks } from '../../media/media-tasks.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { effectiveMediaTracks } from '../../timeline/utils/track-groups';
import { beatDetectionService } from './beat-detection-service.svelte';
import {
	isBeatSyncEligibleItem,
	splitItemOnBeatMarkersAtomic,
	syncTracksToBeatMarkersAtomic
} from './beat-sync';

export type BeatClipAction = 'detect' | 'cut' | 'sync';

/** Cut on every bar of four beats so a montage does not flicker. */
const CUT_CADENCE = 4;

function clipBeatFrames(itemId: string): number[] {
	if (beatDetectionService.beatSourceItemId === itemId && beatDetectionService.beatFrames.length)
		return [...beatDetectionService.beatFrames];
	return timelineStore.markers
		.filter(
			(marker) =>
				(marker.kind === 'beat' || marker.kind === 'downbeat') && marker.sourceItemId === itemId
		)
		.map((marker) => marker.frame);
}

async function analyzeBeats(itemId: string): Promise<number[]> {
	const item = timelineStore.itemById.get(itemId);
	const taskId = mediaTaskId('beat-detection', itemId);
	const revision = mediaTasks.start({
		id: taskId,
		kind: 'beat-detection',
		mediaId: item?.mediaId,
		label: item?.label ?? '',
		progress: null,
		onCancel: () => beatDetectionService.cancel()
	});
	try {
		const result = await beatDetectionService.analyzeSelectedClip(itemId);
		if (result.status === 'cancelled') return [];
	} finally {
		mediaTasks.finish(taskId, revision);
	}
	return clipBeatFrames(itemId);
}

/** Cutting and syncing reuse the clip's beat markers and detect them only when missing. */
async function ensureBeats(itemId: string): Promise<number[]> {
	const existing = clipBeatFrames(itemId);
	return existing.length > 0 ? existing : analyzeBeats(itemId);
}

/** Run one beat action on a music clip. Returns the message for the completion toast. */
export async function runBeatClipAction(itemId: string, action: BeatClipAction): Promise<string> {
	if (action === 'detect') {
		const frames = await analyzeBeats(itemId);
		return frames.length > 0
			? m.video_editor_beat_success({ count: frames.length })
			: m.video_editor_beat_none_found();
	}
	const beats = await ensureBeats(itemId);
	if (beats.length === 0) throw new UserFacingError(m.video_editor_beat_none_found());
	if (action === 'cut') {
		const count = splitItemOnBeatMarkersAtomic(itemId, beats, CUT_CADENCE);
		return count > 0
			? m.video_editor_beat_split_result({ count })
			: m.video_editor_beat_split_none();
	}
	const source = timelineStore.itemById.get(itemId);
	const trackIds = effectiveMediaTracks(timelineStore.tracks)
		.filter((track) => track.kind !== 'audio' && track.id !== source?.trackId)
		.map((track) => track.id)
		.filter((trackId) =>
			timelineStore.items.some(
				(item) =>
					item.trackId === trackId &&
					isBeatSyncEligibleItem(item) &&
					(!source?.linkedGroupId || item.linkedGroupId !== source.linkedGroupId)
			)
		);
	const result = syncTracksToBeatMarkersAtomic({
		trackIds,
		beatFrames: beats,
		config: { mode: 'smart', cadence: 1, offsetFrames: 0 },
		excludedItemIds: [itemId]
	});
	if (result.changed > 0) return m.video_editor_beat_sync_result({ count: result.changed });
	return result.skippedLocked > 0
		? m.video_editor_beat_sync_locked()
		: m.video_editor_beat_sync_none();
}
