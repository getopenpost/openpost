import { m } from '$lib/paraglide/messages';
import type { TimelineItemKind, TimelineTrack } from '../../project/types';
import { planOpenTrackForRange } from '../track-occupancy';
import { timelineStore } from '../stores/timeline-store.svelte';
import { trackTargets } from '../stores/track-target-store.svelte';
import { effectiveMediaTracks, isAudioTrack, mediaTracks } from '../utils/track-groups';
import { MIN_TRACK_HEIGHT } from '../track-resize';

/** The default name of the next track of a kind, numbered like its badge. */
export function nextTrackName(tracks: readonly TimelineTrack[], kind: 'video' | 'audio'): string {
	const number =
		mediaTracks(tracks).filter((track) => isAudioTrack(track) === (kind === 'audio')).length + 1;
	return kind === 'audio'
		? m.video_editor_track_audio_name({ number })
		: m.video_editor_track_video_name({ number });
}

/**
 * Applies the placement rule (`planOpenTrackForRange`) to the live timeline:
 * media starts on the targeted track of its kind, and a new track is added
 * when every candidate is occupied.
 */
export function ensureOpenTrackForRange(options: {
	kind: 'video' | 'audio';
	itemType: TimelineItemKind;
	from: number;
	durationInFrames: number;
	/** The name of a created track; defaults to the next numbered track name. */
	label?: string;
	preferredTrackId?: string;
	ignoredItemIds?: ReadonlySet<string>;
	stacking?: 'top' | 'bottom';
}): TimelineTrack {
	const stacking = options.stacking ?? (options.itemType === 'subtitle' ? 'top' : undefined);
	const preferredTrackId =
		options.preferredTrackId ??
		(stacking ? undefined : trackTargets.resolve(timelineStore.tracks, options.kind));
	const plan = planOpenTrackForRange({
		...options,
		label: options.label ?? nextTrackName(timelineStore.tracks, options.kind),
		preferredTrackId,
		stacking,
		tracks: effectiveMediaTracks(timelineStore.tracks),
		items: timelineStore.items,
		createId: () => crypto.randomUUID()
	});
	if (
		options.itemType === 'subtitle' &&
		(plan.created || !timelineStore.items.some((item) => item.trackId === plan.track.id))
	) {
		plan.track = { ...plan.track, height: MIN_TRACK_HEIGHT };
		if (!plan.created) {
			timelineStore._setTracks(
				timelineStore.tracks.map((track) =>
					track.id === plan.track.id ? { ...track, height: MIN_TRACK_HEIGHT } : track
				)
			);
		}
	}
	if (plan.created) timelineStore._setTracks([...timelineStore.tracks, plan.track]);
	return plan.track;
}
