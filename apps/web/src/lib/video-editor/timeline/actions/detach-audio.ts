import { mediaPool } from '../../media/pool.svelte';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { effectiveMediaTracks, isTrackEffectivelyLocked } from '../utils/track-groups';
import { snapshotTimelineState } from '../utils/state-snapshot.svelte';
import { hasLinkedAudioCompanion } from '../../audio/transition-crossfade';

const SHARED_AUDIO_FIELDS = new Set([
	'mediaId',
	'from',
	'durationInFrames',
	'sourceStart',
	'sourceEnd',
	'sourceDuration',
	'sourceFps',
	'speed',
	'speedRamp',
	'isReversed',
	'volume'
]);

export function canDetachAudio(item: TimelineItem): boolean {
	if (item.type !== 'video' || !item.mediaId || item.audioDetached) return false;
	if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) return false;
	if (hasLinkedAudioCompanion(item, timelineStore.items)) return false;
	const media = mediaPool.get(item.mediaId);
	return Boolean(media?.hasAudio || media?.audioCodec);
}

/** An empty sound track that plays like the track of a video, below all others. */
export function soundTrackFor(trackId: string, name: string, order: number): TimelineTrack | null {
	const sourceTrack = effectiveMediaTracks(timelineStore.tracks).find(
		(track) => track.id === trackId
	);
	if (!sourceTrack) return null;
	return {
		id: crypto.randomUUID(),
		name,
		kind: 'audio',
		height: 72,
		order,
		locked: false,
		syncLock: sourceTrack.syncLock,
		visible: sourceTrack.visible,
		muted: sourceTrack.muted,
		solo: sourceTrack.solo,
		volume: sourceTrack.volume,
		audioEq: snapshotTimelineState(sourceTrack.audioEq)
	};
}

export const nextTrackOrder = () =>
	Math.max(-1, ...timelineStore.tracks.map((track) => track.order)) + 1;

interface SeparatedSound {
	video: TimelineItem;
	audio: TimelineItem;
}

/** A video without its sound, and the clip that plays that sound on another track. */
export function separatedSound(item: TimelineItem, trackId: string): SeparatedSound {
	const linkedGroupId = item.linkedGroupId ?? crypto.randomUUID();
	const originId = item.originId ?? item.id;
	const source = snapshotTimelineState(item);
	const audioFields = Object.fromEntries(
		Object.entries(source).filter(
			([key]) =>
				SHARED_AUDIO_FIELDS.has(key) || (key.startsWith('audio') && key !== 'audioDetached')
		)
	);
	return {
		video: { ...item, originId, linkedGroupId, audioDetached: true },
		audio: {
			...audioFields,
			id: crypto.randomUUID(),
			type: 'audio',
			label: item.label,
			trackId,
			from: item.from,
			durationInFrames: item.durationInFrames,
			originId,
			linkedGroupId,
			keyframes: source.keyframes?.volume ? { volume: source.keyframes.volume } : undefined
		}
	};
}

/** Music that got quieter under a video's sound does so under the track the sound moved to. */
export function duckingUnder(item: TimelineItem, from: string, to: string): TimelineItem {
	if (!item.audioDucking?.targetTrackIds?.includes(from)) return item;
	return {
		...item,
		audioDucking: {
			...item.audioDucking,
			targetTrackIds: [...item.audioDucking.targetTrackIds, to]
		}
	};
}

/** Separate the source without changing its sound or making edit links own audio playback. */
export function detachAudio(itemId: string): string | null {
	const item = timelineStore.itemById.get(itemId);
	if (!item || !canDetachAudio(item)) return null;
	const track = soundTrackFor(item.trackId, item.label, nextTrackOrder());
	if (!track) return null;
	return execute('DETACH_AUDIO', () => {
		const { video, audio } = separatedSound(item, track.id);
		timelineStore._setTracks([...timelineStore.tracks, track]);
		timelineStore._setItems(
			[
				...timelineStore.items.map((candidate) => (candidate.id === itemId ? video : candidate)),
				audio
			].map((candidate) => duckingUnder(candidate, item.trackId, track.id))
		);
		return audio.id;
	});
}
