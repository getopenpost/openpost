/**
 * Plays another version of a recording where the first one played: a file somebody cleaned, graded
 * or repaired in another program. Cuts stay, because every clip keeps its moments.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import {
	canDetachAudio,
	duckingUnder,
	nextTrackOrder,
	separatedSound,
	soundTrackFor
} from './detach-audio';
import { availableFrames } from './fit-media';
import { mediaItemType } from './insert-media';
import { enhancedClipPatch } from './replace-clip-media';

export type MediaVersionResult =
	| { ok: true; itemIds: string[] }
	| { ok: false; reason: 'unused' | 'locked' | 'camera-group' | 'silent' };

function versionOf(item: TimelineItem, media: MediaMetadata): TimelineItem {
	const { fps } = timelineStore;
	const next = { ...item, ...enhancedClipPatch(item, media, fps), label: media.fileName };
	// Another program may round the end of a file by a few milliseconds.
	const last = next.sourceDuration!;
	if (next.sourceEnd === undefined || next.sourceEnd <= last) return next;
	return {
		...next,
		sourceEnd: last,
		durationInFrames: Math.min(
			next.durationInFrames,
			availableFrames(last - (next.sourceStart ?? 0), next.sourceFps!, fps, next.speed ?? 1)
		)
	};
}

/** A sound file takes over only the sound, on one track per video track. */
export function playMediaVersion(previousId: string, media: MediaMetadata): MediaVersionResult {
	const clips = timelineStore.items.filter(
		(item) => item.mediaId === previousId && (item.type === 'video' || item.type === 'audio')
	);
	if (clips.length === 0) return { ok: false, reason: 'unused' };
	if (clips.some((item) => item.multicam)) return { ok: false, reason: 'camera-group' };
	const soundOnly = mediaItemType(media) === 'audio';
	const targets = soundOnly
		? clips.filter((item) => item.type === 'audio' || canDetachAudio(item))
		: clips;
	if (clips.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)))
		return { ok: false, reason: 'locked' };
	if (targets.length === 0) return { ok: false, reason: 'silent' };
	return execute('REPLACE_CLIP_MEDIA', () => {
		const changed = new Map<string, TimelineItem>();
		const sounds: TimelineItem[] = [];
		const soundTracks = new Map<string, TimelineTrack>();
		for (const item of targets) {
			if (!soundOnly || item.type === 'audio') {
				changed.set(item.id, versionOf(item, media));
				continue;
			}
			const track =
				soundTracks.get(item.trackId) ??
				soundTrackFor(item.trackId, media.fileName, nextTrackOrder() + soundTracks.size);
			if (!track) continue;
			soundTracks.set(item.trackId, track);
			const { video, audio } = separatedSound(item, track.id);
			changed.set(item.id, video);
			sounds.push(versionOf(audio, media));
		}
		if (soundTracks.size > 0)
			timelineStore._setTracks([...timelineStore.tracks, ...soundTracks.values()]);
		timelineStore._setItems(
			[...timelineStore.items.map((item) => changed.get(item.id) ?? item), ...sounds].map(
				(item) => {
					let next = item;
					for (const [from, track] of soundTracks) next = duckingUnder(next, from, track.id);
					const source = next.captionSource;
					return !soundOnly && source?.type === 'transcript' && source.mediaId === previousId
						? { ...next, captionSource: { ...source, mediaId: media.id } }
						: next;
				}
			)
		);
		return { ok: true, itemIds: [...changed.keys(), ...sounds.map((item) => item.id)] };
	});
}
