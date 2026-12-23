/**
 * Snapshot capture/restore/equality over the timeline store.
 *
 * All store updates happen synchronously so undo/redo never exposes
 * intermediate states. Timeline collections and sequence registry fields are
 * `$state.raw` immutable values, so capture and restore share them without
 * deep-cloning, and equality checks reference identity before JSON fallback.
 *
 * Ported from FreeCut (MIT) - commands/snapshot.ts.
 */

import { timelineStore } from '../stores/timeline-store.svelte';
import { transitionsStore } from '../actions/transitions-store.svelte';
import { sanitizeInOutPoints } from '../utils/in-out-points';
import type { TimelineSnapshot } from './types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import type { SequenceRegistrySnapshot } from '../../sequences/sequence-store.svelte';

export function captureSnapshot(): TimelineSnapshot {
	return {
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		transitions: transitionsStore.list,
		markers: timelineStore.markers,
		inPoint: timelineStore.inPoint,
		outPoint: timelineStore.outPoint,
		fps: timelineStore.fps,
		scrollPosition: timelineStore.scrollPosition,
		snapEnabled: timelineStore.snapEnabled,
		currentFrame: timelineStore.currentFrame,
		pointerTracks: timelineStore.pointerTracks,
		masterVolumeDb: timelineStore.masterVolumeDb,
		masterMuted: timelineStore.masterMuted,
		busAudioEq: timelineStore.busAudioEq ? { ...timelineStore.busAudioEq } : undefined,
		sequenceRegistry: sequenceStore.snapshotRegistry()
	};
}

export function restoreSnapshot(
	snapshot: TimelineSnapshot,
	registryFrom?: SequenceRegistrySnapshot,
	options: { preserveView?: boolean } = {}
): void {
	const currentFrame = options.preserveView ? timelineStore.currentFrame : snapshot.currentFrame;
	const scrollPosition = options.preserveView
		? timelineStore.scrollPosition
		: snapshot.scrollPosition;
	const snapEnabled = options.preserveView ? timelineStore.snapEnabled : snapshot.snapEnabled;

	if (registryFrom) {
		sequenceStore.applyRegistryDelta(registryFrom, snapshot.sequenceRegistry);
	} else {
		sequenceStore.restoreRegistry(snapshot.sequenceRegistry);
	}
	let maxFrame = 0;
	for (let i = 0; i < snapshot.items.length; i++) {
		const item = snapshot.items[i]!;
		const end = item.from + item.durationInFrames;
		if (end > maxFrame) maxFrame = end;
	}
	const sanitized = sanitizeInOutPoints({
		inPoint: snapshot.inPoint,
		outPoint: snapshot.outPoint,
		maxFrame
	});
	transitionsStore.setAll(snapshot.transitions);
	timelineStore.setAll({
		items: snapshot.items,
		tracks: snapshot.tracks,
		markers: snapshot.markers,
		inPoint: sanitized.inPoint,
		outPoint: sanitized.outPoint,
		currentFrame,
		fps: snapshot.fps,
		pointerTracks: snapshot.pointerTracks,
		masterVolumeDb: snapshot.masterVolumeDb,
		masterMuted: snapshot.masterMuted,
		busAudioEq: snapshot.busAudioEq
	});
	timelineStore._setScrollPosition(scrollPosition);
	timelineStore._setSnapEnabled(snapEnabled);
}

function sameSequenceRegistry(a: SequenceRegistrySnapshot, b: SequenceRegistrySnapshot): boolean {
	if (a === b) return true;
	return (
		sameCollection(a.compositions, b.compositions) &&
		sameStringArray(a.topLevelSequenceIds, b.topLevelSequenceIds) &&
		(a.rootTimeline === b.rootTimeline ||
			JSON.stringify(a.rootTimeline) === JSON.stringify(b.rootTimeline)) &&
		(a.rootResolution === b.rootResolution ||
			(a.rootResolution.width === b.rootResolution.width &&
				a.rootResolution.height === b.rootResolution.height &&
				a.rootResolution.fps === b.rootResolution.fps &&
				a.rootResolution.backgroundColor === b.rootResolution.backgroundColor)) &&
		(a.sequenceViewById === b.sequenceViewById ||
			JSON.stringify(a.sequenceViewById) === JSON.stringify(b.sequenceViewById))
	);
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function sameCollection<T extends readonly object[]>(a: T, b: T): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i] && JSON.stringify(a[i]) !== JSON.stringify(b[i])) return false;
	}
	return true;
}

export function snapshotsEqual(a: TimelineSnapshot, b: TimelineSnapshot): boolean {
	return (
		a.inPoint === b.inPoint &&
		a.outPoint === b.outPoint &&
		a.fps === b.fps &&
		a.scrollPosition === b.scrollPosition &&
		a.snapEnabled === b.snapEnabled &&
		a.currentFrame === b.currentFrame &&
		a.masterVolumeDb === b.masterVolumeDb &&
		a.masterMuted === b.masterMuted &&
		(a.busAudioEq === b.busAudioEq ||
			JSON.stringify(a.busAudioEq ?? null) === JSON.stringify(b.busAudioEq ?? null)) &&
		sameCollection(a.tracks, b.tracks) &&
		sameCollection(a.transitions, b.transitions) &&
		sameCollection(a.markers, b.markers) &&
		sameCollection(a.pointerTracks ?? [], b.pointerTracks ?? []) &&
		sameCollection(a.items, b.items) &&
		sameSequenceRegistry(a.sequenceRegistry, b.sequenceRegistry)
	);
}
