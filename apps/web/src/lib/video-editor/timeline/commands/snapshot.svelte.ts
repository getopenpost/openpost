/**
 * Snapshot capture/restore/equality over the timeline store.
 *
 * All store updates happen synchronously so undo/redo never exposes
 * intermediate states. Capture deep-copies authored state because timeline
 * actions can mutate items in place. Equality compares those copies
 * structurally before recording an undo entry.
 *
 * Ported from FreeCut (MIT) — commands/snapshot.ts.
 */

import { timelineStore } from '../stores/timeline-store.svelte';
import { transitionsStore } from '../actions/transitions-store.svelte';
import { sanitizeInOutPoints } from '../utils/in-out-points';
import type { TimelineSnapshot } from './types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import type { SequenceRegistrySnapshot } from '../../sequences/sequence-store.svelte';

export function captureSnapshot(): TimelineSnapshot {
	// The timeline collections are immutable (published wholesale, never
	// mutated in place), so a snapshot shares them instead of deep-copying.
	// Consumers that edit a snapshot copy it first (export, agent previews).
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
		busAudioEq: $state.snapshot(timelineStore.busAudioEq),
		sequenceRegistry: sequenceStore.snapshotRegistry()
	};
}

export function restoreSnapshot(
	snapshot: TimelineSnapshot,
	registryFrom?: SequenceRegistrySnapshot,
	options: { preserveView?: boolean } = {}
): void {
	const plainSnapshot = $state.snapshot(snapshot);
	if (options.preserveView) {
		plainSnapshot.currentFrame = timelineStore.currentFrame;
		plainSnapshot.scrollPosition = timelineStore.scrollPosition;
		plainSnapshot.snapEnabled = timelineStore.snapEnabled;
	}
	if (registryFrom) {
		sequenceStore.applyRegistryDelta($state.snapshot(registryFrom), plainSnapshot.sequenceRegistry);
	} else {
		sequenceStore.restoreRegistry(plainSnapshot.sequenceRegistry);
	}
	const sanitized = sanitizeInOutPoints({
		inPoint: plainSnapshot.inPoint,
		outPoint: plainSnapshot.outPoint,
		maxFrame: plainSnapshot.items.reduce(
			(max, item) => Math.max(max, item.from + item.durationInFrames),
			0
		)
	});
	transitionsStore.setAll(plainSnapshot.transitions);
	timelineStore.setAll({
		items: plainSnapshot.items,
		tracks: plainSnapshot.tracks,
		markers: plainSnapshot.markers,
		inPoint: sanitized.inPoint,
		outPoint: sanitized.outPoint,
		currentFrame: plainSnapshot.currentFrame,
		fps: plainSnapshot.fps,
		pointerTracks: plainSnapshot.pointerTracks,
		masterVolumeDb: plainSnapshot.masterVolumeDb,
		masterMuted: plainSnapshot.masterMuted,
		busAudioEq: plainSnapshot.busAudioEq
	});
	timelineStore._setScrollPosition(plainSnapshot.scrollPosition);
	timelineStore._setSnapEnabled(plainSnapshot.snapEnabled);
}

export function snapshotsEqual(a: TimelineSnapshot, b: TimelineSnapshot): boolean {
	// Snapshots share the store's immutable collections, so an unchanged
	// collection is the same array. Otherwise compare structurally, scalars and
	// small collections first so marker, track and master-bus edits return early.
	return (
		a.inPoint === b.inPoint &&
		a.outPoint === b.outPoint &&
		a.fps === b.fps &&
		a.scrollPosition === b.scrollPosition &&
		a.snapEnabled === b.snapEnabled &&
		a.currentFrame === b.currentFrame &&
		a.masterVolumeDb === b.masterVolumeDb &&
		a.masterMuted === b.masterMuted &&
		JSON.stringify(a.busAudioEq ?? null) === JSON.stringify(b.busAudioEq ?? null) &&
		sameJson(a.tracks, b.tracks) &&
		sameJson(a.transitions, b.transitions) &&
		sameJson(a.markers, b.markers) &&
		sameJson(a.pointerTracks ?? [], b.pointerTracks ?? []) &&
		sameJson(a.items, b.items) &&
		JSON.stringify(a.sequenceRegistry) === JSON.stringify(b.sequenceRegistry)
	);
}

function sameJson<T extends readonly object[]>(a: T, b: T): boolean {
	return a === b || JSON.stringify(a) === JSON.stringify(b);
}
