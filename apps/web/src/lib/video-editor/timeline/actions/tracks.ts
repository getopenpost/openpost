/** Undoable timeline track creation, removal, and state controls. */

import type { TimelineTrack } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackSyncLockActive } from '../utils/track-sync-lock';
import {
	isAudioTrack,
	isTrackGroup,
	mediaTracks,
	normalizeTrackGroups,
	renumberTrackOrder,
	trackChildren
} from '../utils/track-groups';
import { emptyTrackIdsForRemoval } from '../track-removal';
import { pruneOrphanedTransitions } from './transitions.svelte';
import { reorderTrackList } from '../track-reorder';
import {
	DEFAULT_AUDIO_TRACK_HEIGHT,
	DEFAULT_VIDEO_TRACK_HEIGHT,
	resizeAllTracksInList,
	resizeTrackInList
} from '../track-resize';
import { nextTrackName } from './track-placement';

export type TrackKind = NonNullable<TimelineTrack['kind']>;

function updateTrack(id: string, patch: Partial<TimelineTrack>, commandType: string): boolean {
	return execute(commandType, () => {
		const current = timelineStore.tracks.find((track) => track.id === id);
		if (!current) return false;
		timelineStore._setTracks(
			timelineStore.tracks.map((track) => (track.id === id ? { ...track, ...patch } : track))
		);
		return true;
	});
}

/**
 * Adds a track of `kind`. Without a position, visual tracks stack on top and
 * audio tracks at the bottom; with one, the track lands directly above or
 * below that track. The name defaults to the next numbered track name.
 */
export function addTrack(
	kind: TrackKind,
	name?: string,
	position?: { trackId: string; where: 'above' | 'below' }
): string {
	return execute('ADD_TRACK', () => {
		const anchor = position
			? timelineStore.tracks.find((track) => track.id === position.trackId && !isTrackGroup(track))
			: undefined;
		const orders = timelineStore.tracks.map((track) => track.order);
		const order = anchor
			? anchor.order + (position?.where === 'below' ? 0.5 : -0.5)
			: kind === 'video'
				? (orders.length > 0 ? Math.min(...orders) : 0) - 1
				: (orders.length > 0 ? Math.max(...orders) : -1) + 1;
		const track: TimelineTrack = {
			id: crypto.randomUUID(),
			name: name?.trim() || nextTrackName(timelineStore.tracks, kind),
			kind,
			height: kind === 'video' ? DEFAULT_VIDEO_TRACK_HEIGHT : DEFAULT_AUDIO_TRACK_HEIGHT,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order
		};
		if (anchor?.parentTrackId) track.parentTrackId = anchor.parentTrackId;
		const next = [...timelineStore.tracks, track];
		timelineStore._setTracks(
			anchor ? renumberTrackOrder(next.toSorted((left, right) => left.order - right.order)) : next
		);
		return track.id;
	});
}

/** Sets one track's height, or every track's when `trackId` is null; one undo entry. */
export function setTrackHeights(trackId: string | null, height: number): boolean {
	const next =
		trackId === null
			? resizeAllTracksInList(timelineStore.tracks, height)
			: resizeTrackInList(timelineStore.tracks, trackId, height);
	if (next === timelineStore.tracks) return false;
	return execute('RESIZE_TRACK_HEIGHT', () => {
		timelineStore._setTracks(next);
		return true;
	});
}

function tracksForNewGroup(trackIds: readonly string[]): TimelineTrack[] {
	const ids = new Set(trackIds);
	const selected = timelineStore.tracks
		.filter((track) => ids.has(track.id) && !isTrackGroup(track))
		.sort((left, right) => left.order - right.order);
	const parentId = selected[0]?.parentTrackId;
	if (!parentId || selected.some((track) => track.parentTrackId !== parentId)) return selected;
	const parent = timelineStore.tracks.find((track) => track.id === parentId);
	if (!parent || !isTrackGroup(parent)) return selected;
	// Grouping all of a group's children again must preserve its identity and state.
	return trackChildren(timelineStore.tracks, parentId).length === selected.length ? [] : selected;
}

export function canCreateTrackGroup(trackIds: readonly string[]): boolean {
	return tracksForNewGroup(trackIds).length > 0;
}

export function createTrackGroup(trackIds: readonly string[], name: string): string | null {
	const selected = tracksForNewGroup(trackIds);
	if (selected.length === 0) return null;
	return execute('CREATE_TRACK_GROUP', () => {
		const groupId = crypto.randomUUID();
		const selectedIds = new Set(selected.map((track) => track.id));
		const ordered = [...timelineStore.tracks].sort((left, right) => left.order - right.order);
		const firstIndex = ordered.findIndex((track) => selectedIds.has(track.id));
		const group: TimelineTrack = {
			id: groupId,
			name,
			isGroup: true,
			isCollapsed: false,
			height: 96,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order: 0
		};
		const before = ordered.slice(0, firstIndex).filter((track) => !selectedIds.has(track.id));
		const after = ordered.slice(firstIndex).filter((track) => !selectedIds.has(track.id));
		let next = [
			...before,
			group,
			...selected.map((track) => ({ ...track, parentTrackId: groupId })),
			...after
		];
		const populatedGroupIds = new Set(
			next.filter((track) => track.parentTrackId).map((track) => track.parentTrackId)
		);
		next = next.filter((track) => !isTrackGroup(track) || populatedGroupIds.has(track.id));
		timelineStore._setTracks(renumberTrackOrder(next));
		return groupId;
	});
}

export function toggleTrackGroupCollapsed(id: string): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	return track && isTrackGroup(track)
		? updateTrack(id, { isCollapsed: !track.isCollapsed }, 'TOGGLE_TRACK_GROUP_COLLAPSED')
		: false;
}

export function renameTrack(id: string, name: string): boolean {
	const trimmed = name.trim();
	if (!trimmed) return false;
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	if (!track || track.name === trimmed) return false;
	return updateTrack(id, { name: trimmed }, 'RENAME_TRACK');
}

export function moveTrack(id: string, direction: -1 | 1): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	if (!track) return false;
	const siblings = timelineStore.tracks
		.filter((candidate) => candidate.parentTrackId === track.parentTrackId)
		.toSorted((left, right) => left.order - right.order);
	const target = siblings[siblings.findIndex((candidate) => candidate.id === id) + direction];
	return target ? moveTrackTo(id, target.id) : false;
}

export function moveTrackTo(id: string, targetId: string): boolean {
	const next = reorderTrackList(timelineStore.tracks, id, targetId);
	if (!next) return false;
	const track = timelineStore.tracks.find((track) => track.id === id)!;
	return execute(track.parentTrackId ? 'MOVE_TRACK' : 'MOVE_TRACK_BLOCK', () => {
		timelineStore._setTracks(next);
		return true;
	});
}

export function ungroupTracks(id: string): boolean {
	const group = timelineStore.tracks.find((track) => track.id === id);
	if (!group || !isTrackGroup(group)) return false;
	return execute('UNGROUP_TRACKS', () => {
		const next = timelineStore.tracks
			.filter((track) => track.id !== id)
			.map((track) => {
				if (track.parentTrackId !== id) return track;
				const { parentTrackId: _parentTrackId, ...child } = track;
				return child;
			});
		timelineStore._setTracks(renumberTrackOrder(next.sort((a, b) => a.order - b.order)));
		return true;
	});
}

export function removeTrackGroupWithContents(id: string): boolean {
	const group = timelineStore.tracks.find((track) => track.id === id);
	if (!group || !isTrackGroup(group)) return false;
	const children = trackChildren(timelineStore.tracks, id);
	const removingTrackIds = new Set(children.map((track) => track.id));
	if (mediaTracks(timelineStore.tracks).length - removingTrackIds.size < 1) return false;
	return execute('REMOVE_TRACK_GROUP_WITH_CONTENTS', () => {
		timelineStore._setTracks(
			renumberTrackOrder(
				timelineStore.tracks
					.filter((track) => track.id !== id && !removingTrackIds.has(track.id))
					.sort((a, b) => a.order - b.order)
			)
		);
		timelineStore._removeItems(
			timelineStore.items
				.filter((item) => removingTrackIds.has(item.trackId))
				.map((item) => item.id)
		);
		pruneOrphanedTransitions();
		return true;
	});
}

export function removeTrack(id: string): boolean {
	const target = timelineStore.tracks.find((track) => track.id === id);
	if (!target) return false;
	if (isTrackGroup(target)) return ungroupTracks(id);
	if (mediaTracks(timelineStore.tracks).length <= 1) {
		return false;
	}
	return execute('REMOVE_TRACK', () => {
		const parentId = target.parentTrackId;
		let next = timelineStore.tracks.filter((track) => track.id !== id);
		if (parentId && trackChildren(next, parentId).length === 0) {
			next = next.filter((track) => track.id !== parentId);
		}
		timelineStore._setTracks(renumberTrackOrder(next.sort((a, b) => a.order - b.order)));
		timelineStore._removeItems(
			timelineStore.items.filter((item) => item.trackId === id).map((item) => item.id)
		);
		pruneOrphanedTransitions();
		return true;
	});
}

export function removeEmptyTracks(contextTrackId: string): string[] {
	const removingIds = emptyTrackIdsForRemoval(
		timelineStore.tracks,
		timelineStore.items,
		contextTrackId
	);
	if (removingIds.length === 0) return [];
	const removingSet = new Set(removingIds);

	return execute('REMOVE_EMPTY_TRACKS', () => {
		const remainingTracks = normalizeTrackGroups(
			timelineStore.tracks.filter((track) => !removingSet.has(track.id))
		);
		timelineStore._setTracks(
			renumberTrackOrder(remainingTracks.toSorted((left, right) => left.order - right.order))
		);
		return removingIds;
	});
}

/**
 * Runs an edit that moves clips together and drops the tracks it leaves empty, in the same undo
 * step. Tracks that were empty before stay, and so does one track of each kind.
 */
export function withoutEmptiedTracks<Result>(edit: () => Result): Result {
	const used = () => new Set(timelineStore.items.map((item) => item.trackId));
	const usedBefore = used();
	const emptyBefore = new Set(
		mediaTracks(timelineStore.tracks).flatMap(({ id }) => (usedBefore.has(id) ? [] : [id]))
	);
	const result = edit();
	const usedNow = used();
	const media = mediaTracks(timelineStore.tracks).toSorted((a, b) => a.order - b.order);
	const isKept = ({ id }: TimelineTrack) => usedNow.has(id) || emptyBefore.has(id);
	const dropped = new Set(
		media.flatMap((track) => {
			const sameKind = media.filter((other) => isAudioTrack(other) === isAudioTrack(track));
			const isLastOfKind = !sameKind.some(isKept) && track === sameKind[0];
			return isKept(track) || isLastOfKind ? [] : [track.id];
		})
	);
	if (dropped.size > 0) {
		const remaining = normalizeTrackGroups(
			timelineStore.tracks.filter((track) => !dropped.has(track.id))
		);
		timelineStore._setTracks(
			renumberTrackOrder(remaining.toSorted((left, right) => left.order - right.order))
		);
	}
	return result;
}

export function toggleTrackLock(id: string): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	return track ? updateTrack(id, { locked: !track.locked }, 'TOGGLE_TRACK_LOCK') : false;
}

export function toggleTrackVisibility(id: string): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	return track ? updateTrack(id, { visible: !track.visible }, 'TOGGLE_TRACK_VISIBILITY') : false;
}

export function toggleTrackMute(id: string): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	return track ? updateTrack(id, { muted: !track.muted }, 'TOGGLE_TRACK_MUTE') : false;
}

export function toggleTrackSolo(id: string): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	return track ? updateTrack(id, { solo: !track.solo }, 'TOGGLE_TRACK_SOLO') : false;
}

export function toggleTrackSyncLock(id: string): boolean {
	const track = timelineStore.tracks.find((candidate) => candidate.id === id);
	return track
		? updateTrack(id, { syncLock: !isTrackSyncLockActive(track) }, 'TOGGLE_TRACK_SYNC_LOCK')
		: false;
}
