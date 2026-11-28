/*
 * Track targets: the visual and audio track that Place, Paste, source
 * monitor edits and agent inserts start from (Premiere's source patching).
 * Targets are view state, never authored. Without an explicit target, or
 * when the targeted track is gone, V1 and A1 are the targets.
 */
import type { TimelineTrack } from '../../project/types';
import { isAudioTrack, stackedMediaTracks } from '../utils/track-groups';

export type TrackTargetKind = 'video' | 'audio';

function defaultTarget(
	tracks: readonly TimelineTrack[],
	kind: TrackTargetKind
): TimelineTrack | undefined {
	const stacked = stackedMediaTracks(tracks);
	return kind === 'audio'
		? stacked.find(isAudioTrack)
		: stacked.findLast((track) => !isAudioTrack(track));
}

class TrackTargets {
	video = $state<string | null>(null);
	audio = $state<string | null>(null);

	/** The targeted track id of a kind in `tracks`, falling back to V1 or A1. */
	resolve(tracks: readonly TimelineTrack[], kind: TrackTargetKind): string | undefined {
		const explicit = kind === 'audio' ? this.audio : this.video;
		const track = explicit ? tracks.find((candidate) => candidate.id === explicit) : undefined;
		if (track && !track.isGroup && isAudioTrack(track) === (kind === 'audio')) return track.id;
		return defaultTarget(tracks, kind)?.id;
	}

	/** Targets the track, or returns its kind to the default when it is already the explicit target. */
	toggle(track: TimelineTrack): void {
		const kind: TrackTargetKind = isAudioTrack(track) ? 'audio' : 'video';
		const current = kind === 'audio' ? this.audio : this.video;
		this.set(kind, current === track.id ? null : track.id);
	}

	set(kind: TrackTargetKind, trackId: string | null): void {
		if (kind === 'audio') this.audio = trackId;
		else this.video = trackId;
	}

	reset(): void {
		this.video = null;
		this.audio = null;
	}
}

export const trackTargets = new TrackTargets();
