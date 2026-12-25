/*
 * Lowering other audio, seen from the clip that gets lowered. The clip that plays over it keeps
 * the setting (`item.audioDucking`), so both sides show and edit the same value.
 */
import {
	DUCKING_DEFAULT_ATTACK_SEC,
	DUCKING_DEFAULT_RELEASE_SEC,
	normalizeAudioDucking
} from '../../audio/audio-ducking';
import { mediaPool } from '../../media/pool.svelte';
import type { AudioDuckingSettings, TimelineItem } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked, mediaTracks } from '../utils/track-groups';

export const DEFAULT_DUCKING: Readonly<AudioDuckingSettings> = {
	duckOthersDb: -9,
	attackSec: DUCKING_DEFAULT_ATTACK_SEC,
	releaseSec: DUCKING_DEFAULT_RELEASE_SEC
};

/** No explicit targets means every other track is lowered. */
export function lowersTrack(item: TimelineItem, trackId: string): boolean {
	const ducking = normalizeAudioDucking(item.audioDucking);
	if (!ducking || item.trackId === trackId) return false;
	return !ducking.targetTrackIds?.length || ducking.targetTrackIds.includes(trackId);
}

/** The setting after `trackIds` joined or left the tracks this clip lowers. */
export function duckingWithTracks(
	item: TimelineItem,
	trackIds: readonly string[],
	isLowered: boolean
): AudioDuckingSettings | undefined {
	const current = normalizeAudioDucking(item.audioDucking);
	const others = mediaTracks(timelineStore.tracks).flatMap(({ id }) =>
		id === item.trackId ? [] : [id]
	);
	const chosen = new Set(others.filter((id) => lowersTrack(item, id)));
	for (const id of trackIds) {
		if (isLowered) chosen.add(id);
		else chosen.delete(id);
	}
	// An empty list would mean every track, so nothing left to lower turns it off.
	if (chosen.size === 0) return undefined;
	const lowersAll = others.every((id) => chosen.has(id));
	return {
		...DEFAULT_DUCKING,
		...current,
		targetTrackIds: lowersAll && current ? undefined : [...chosen]
	};
}

function isHeard(item: TimelineItem): boolean {
	if (item.disabled) return false;
	if (item.type !== 'audio' && (item.type !== 'video' || item.audioDetached)) return false;
	return !item.mediaId || mediaPool.get(item.mediaId)?.hasAudio !== false;
}

/** Clips with sound on other tracks that play at the same time as any of these. */
export function soundsOver(items: readonly TimelineItem[]): TimelineItem[] {
	const ownTracks = new Set(items.map((item) => item.trackId));
	return timelineStore.items.filter(
		(other) =>
			!ownTracks.has(other.trackId) &&
			isHeard(other) &&
			items.some(
				(item) =>
					other.from < item.from + item.durationInFrames &&
					item.from < other.from + other.durationInFrames
			)
	);
}

/** Lets `overIds` lower the tracks of `itemIds`, or stop. Returns the clips it changed. */
export function lowerUnder(
	itemIds: readonly string[],
	overIds: readonly string[],
	options: { enabled: boolean; amountDb?: number }
): string[] {
	const lowered = itemIds.flatMap((id) => timelineStore.itemById.get(id) ?? []);
	const trackIds = [...new Set(lowered.map((item) => item.trackId))];
	const wanted = new Set(overIds);
	const updates = soundsOver(lowered).flatMap((item) => {
		if (!wanted.has(item.id) || isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
			return [];
		const next = duckingWithTracks(item, trackIds, options.enabled);
		const audioDucking =
			next && options.enabled && options.amountDb !== undefined
				? { ...next, duckOthersDb: options.amountDb }
				: next;
		return [{ id: item.id, patch: { audioDucking } }];
	});
	if (updates.length > 0)
		execute('UPDATE_CLIP_AUDIO_DUCKING', () => timelineStore._updateItems(updates));
	return updates.map(({ id }) => id);
}
