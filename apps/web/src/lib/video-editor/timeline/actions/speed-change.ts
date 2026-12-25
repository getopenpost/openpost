/**
 * Speed, speed-ramp, reverse and rate-stretch actions with ripple propagation,
 * caption rebuilding, marker shifting, overlay scaling and transition survival.
 */

import type {
	NamedEasing,
	SpeedRampPoint,
	TimelineItem,
	TimelineMarker,
	TimelineTrack
} from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { captureSnapshot } from '../commands/snapshot.svelte';
import type { TimelineSnapshot } from '../commands/types';
import { scaleItemKeyframes } from '../edit-constraints';
import { timelineOffsetToSourceFrame, variableSpeedDurationInFrames } from '../source-time-map';
import { timelineStore } from '../stores/timeline-store.svelte';
import {
	exclusivelyOccupiesTrack,
	updatesIntroduceExclusiveTrackOverlap
} from '../track-occupancy';
import { getSynchronizedLinkedSelection } from '../utils/linked-items';
import {
	clampSpeed,
	MAX_SPEED,
	MIN_SPEED,
	sourceToTimelineFrames,
	timelineToSourceFrames
} from '../utils/source-calculations';
import { effectiveMediaTracks, lockedMediaTrackIds } from '../utils/track-groups';
import { isTrackSyncLockEnabled } from '../utils/track-sync-lock';
import { scaleItemVectorKeyframes } from '../vector-keyframes';
import {
	buildCaptionPatchesForSpeedChange,
	type ClipRetimeChange
} from '../../transcript/retime-captions';
import {
	propagateInsertedGapToSyncLockedTracks,
	propagateRemovedIntervalsToSyncLockedTracks,
	syncLockCutsForRemovedIntervals,
	type SyncLockCut
} from './sync-lock-ripple';
import { pruneInvalidTransitions } from './transitions.svelte';
import { transitionsStore } from './transitions-store.svelte';

export interface SpeedChangeOptions {
	/** When true (default), later clips, sync-locked tracks and markers ripple with the change. */
	ripple?: boolean;
	/** Snapshot captured at the start of a live drag so intermediate values never accumulate drift. */
	baseline?: TimelineSnapshot;
}

export interface SetItemsSpeedResult {
	changed: number;
	locked: number;
	noop: number;
	blocked?: boolean;
	/** Slowest constant playback rate (largest slow-down) that fits without overlapping a following clip. */
	minFittingRate?: number;
	syncLockCuts?: SyncLockCut[];
}

export interface SpeedClipSummary {
	itemId: string;
	from: number;
	durationInFrames: number;
	startSeconds: number;
	durationSeconds: number;
	speed: number;
}

export interface SpeedRampClipSummary {
	itemId: string;
	from: number;
	durationInFrames: number;
	startSeconds: number;
	durationSeconds: number;
	speedRamp: SpeedRampPoint[];
}

export interface SpeedRampPointInput {
	/** Seconds in the clip's source media (clamped to the clip's source window). */
	sourceSeconds?: number;
	/** Seconds from the clip's current start in timeline playback. */
	clipSeconds?: number;
	/** Playback rate at this anchor (0.1 to 16). */
	rate: number;
	/** Outgoing easing curve to the next point. */
	easing?: NamedEasing;
}

export interface SpeedRampEditResult {
	changed: string[];
	occupied?: number;
	locked: number;
	blocked?: boolean;
	pointId?: string;
	syncLockCuts?: SyncLockCut[];
}

/** Items without a clock of their own, so they can be any length. */
const STILL_ITEM_TYPES: ReadonlySet<TimelineItem['type']> = new Set([
	'text',
	'image',
	'shape',
	'adjustment'
]);

interface TargetEditSpec {
	item: TimelineItem;
	patch: Partial<TimelineItem>;
	newDuration: number;
	retimed: boolean;
}

interface TimelineRippleEvent {
	oldFrom: number;
	oldEnd: number;
	newFrom: number;
	newEnd: number;
	delta: number;
}

function isMediaItem(item: TimelineItem | undefined): item is TimelineItem {
	return item !== undefined && (item.type === 'video' || item.type === 'audio');
}

function synchronizedMediaTargetsFrom(
	items: TimelineItem[],
	tracks: readonly TimelineTrack[],
	itemIds: readonly string[]
) {
	const byId = new Map<string, TimelineItem>();
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		byId.set(item.id, item);
	}
	const anchors = itemIds.filter((id) => isMediaItem(byId.get(id)));
	const expanded = getSynchronizedLinkedSelection(items, anchors).filter(isMediaItem);
	const lockedTracks = lockedMediaTrackIds(tracks);
	const targets = expanded.filter((item) => !lockedTracks.has(item.trackId));
	return { targets, locked: expanded.length - targets.length };
}

function retimedAnimation(
	candidate: TimelineItem,
	durationInFrames: number
): Partial<TimelineItem> {
	return {
		durationInFrames,
		keyframes: scaleItemKeyframes(
			candidate.keyframes,
			candidate.durationInFrames,
			durationInFrames
		),
		...(candidate.vectorKeyframes && {
			vectorKeyframes: scaleItemVectorKeyframes(
				candidate.vectorKeyframes,
				candidate.durationInFrames,
				durationInFrames
			)
		})
	};
}

function sourceFramesOf(candidate: TimelineItem, timelineFps: number): number {
	const sourceFps = candidate.sourceFps ?? timelineFps;
	const currentSpeed = candidate.speed ?? 1;
	return candidate.sourceStart !== undefined && candidate.sourceEnd !== undefined
		? Math.max(1, candidate.sourceEnd - candidate.sourceStart)
		: timelineToSourceFrames(candidate.durationInFrames, currentSpeed, timelineFps, sourceFps);
}

function hasConstantSpeed(item: TimelineItem, speed: number): boolean {
	return Math.abs((item.speed ?? 1) - speed) < 1e-9 && !item.speedRamp?.length;
}

/**
 * Largest slow-down (smallest playback rate) that fits every target clip in place
 * without colliding with a following exclusive clip on its track.
 */
export function computeMinFittingRate(
	items: readonly TimelineItem[],
	targets: readonly TimelineItem[],
	timelineFps: number
): number | undefined {
	let slowestRequired: number | undefined;
	for (const target of targets) {
		if (!exclusivelyOccupiesTrack(target)) continue;
		const targetEnd = target.from + target.durationInFrames;
		let nextFrom = Number.POSITIVE_INFINITY;
		for (let i = 0; i < items.length; i++) {
			const other = items[i]!;
			if (
				other.id === target.id ||
				other.trackId !== target.trackId ||
				!exclusivelyOccupiesTrack(other)
			)
				continue;
			if (other.from >= targetEnd && other.from < nextFrom) nextFrom = other.from;
		}
		if (!Number.isFinite(nextFrom)) continue;
		const maxDuration = Math.max(1, nextFrom - target.from);
		const sourceFps = target.sourceFps ?? timelineFps;
		const sourceFrames = sourceFramesOf(target, timelineFps);
		const rawRate = ((sourceFrames / sourceFps) * timelineFps) / maxDuration;
		let rate = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.ceil(rawRate * 100 - 1e-9) / 100));
		while (
			rate < MAX_SPEED &&
			Math.max(1, sourceToTimelineFrames(sourceFrames, rate, sourceFps, timelineFps)) > maxDuration
		) {
			rate = Math.min(MAX_SPEED, Math.round((rate + 0.01) * 100) / 100);
		}
		slowestRequired = slowestRequired === undefined ? rate : Math.max(slowestRequired, rate);
	}
	return slowestRequired;
}

export function buildConstantSpeedSpecs(
	targets: readonly TimelineItem[],
	speed: number,
	timelineFps: number
): TargetEditSpec[] {
	return targets.map((candidate) => {
		const sourceFps = candidate.sourceFps ?? timelineFps;
		const sourceFrames = sourceFramesOf(candidate, timelineFps);
		const durationInFrames = Math.max(
			1,
			sourceToTimelineFrames(sourceFrames, speed, sourceFps, timelineFps)
		);
		return {
			item: candidate,
			newDuration: durationInFrames,
			retimed: true,
			patch: {
				speed,
				speedRamp: undefined,
				...retimedAnimation(candidate, durationInFrames)
			}
		};
	});
}

function buildRampSpec(
	candidate: TimelineItem,
	speedRamp: SpeedRampPoint[] | undefined,
	timelineFps: number
): TargetEditSpec {
	const cleaned = speedRamp && speedRamp.length > 0 ? speedRamp : undefined;
	const nextItem: TimelineItem = { ...candidate, speedRamp: cleaned };
	const durationInFrames = cleaned
		? Math.max(1, Math.round(variableSpeedDurationInFrames(nextItem, timelineFps)))
		: Math.max(
				1,
				sourceToTimelineFrames(
					sourceFramesOf(candidate, timelineFps),
					candidate.speed ?? 1,
					candidate.sourceFps ?? timelineFps,
					timelineFps
				)
			);
	return {
		item: candidate,
		newDuration: durationInFrames,
		retimed: true,
		patch: {
			speedRamp: cleaned,
			...retimedAnimation(candidate, durationInFrames)
		}
	};
}

/** Deduplicate linked A/V target edits that share the same timeline range and duration delta. */
function deduplicateTimelineEvents(changes: readonly ClipRetimeChange[]): TimelineRippleEvent[] {
	const byKey = new Map<string, TimelineRippleEvent>();
	for (const change of changes) {
		const oldFrom = change.before.from;
		const oldEnd = change.before.from + change.before.durationInFrames;
		const newFrom = change.after.from;
		const newEnd = change.after.from + change.after.durationInFrames;
		const delta = change.after.durationInFrames - change.before.durationInFrames;
		if (delta === 0) continue;
		const key = `${oldFrom}:${oldEnd}:${delta}`;
		if (!byKey.has(key)) byKey.set(key, { oldFrom, oldEnd, newFrom, newEnd, delta });
	}
	return [...byKey.values()].sort(
		(left, right) => left.oldEnd - right.oldEnd || left.oldFrom - right.oldFrom
	);
}

/** Cumulative shift for a frame on one edited track using binary search over sorted track edits. */
function shiftForFrame(
	edits: readonly Array<{ oldEnd: number; cumulativeDelta: number }>[number][],
	frame: number
): number {
	let lo = 0;
	let hi = edits.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (edits[mid]!.oldEnd <= frame) lo = mid + 1;
		else hi = mid;
	}
	return lo > 0 ? edits[lo - 1]!.cumulativeDelta : 0;
}

/** Map a marker frame through sorted timeline ripple events. */
function mapMarkerFrame(frame: number, events: readonly TimelineRippleEvent[]): number {
	let shift = 0;
	for (let i = 0; i < events.length; i++) {
		const event = events[i]!;
		if (frame < event.oldFrom) return Math.max(0, frame + shift);
		if (frame === event.oldFrom) return Math.max(0, event.oldFrom + shift);
		if (frame < event.oldEnd) {
			const oldDur = event.oldEnd - event.oldFrom;
			const newDur = Math.max(1, oldDur + event.delta);
			const rel = oldDur > 0 ? (frame - event.oldFrom) / oldDur : 0;
			return Math.max(0, event.oldFrom + shift + Math.round(rel * newDur));
		}
		shift += event.delta;
	}
	return Math.max(0, frame + shift);
}

function updateMarkersForRipple(
	baselineMarkers: readonly TimelineMarker[],
	baselineItems: readonly TimelineItem[],
	events: readonly TimelineRippleEvent[],
	restoreMarkers: boolean
): void {
	if (baselineMarkers.length === 0) {
		if (restoreMarkers && timelineStore.markers.length > 0) timelineStore._setMarkers([]);
		return;
	}
	if (events.length === 0) {
		if (restoreMarkers && timelineStore.markers !== baselineMarkers) {
			timelineStore._setMarkers([...baselineMarkers]);
		}
		return;
	}
	const beforeById = new Map<string, TimelineItem>();
	for (let i = 0; i < baselineItems.length; i++) {
		const item = baselineItems[i]!;
		beforeById.set(item.id, item);
	}
	let changed = false;
	const nextMarkers = baselineMarkers.map((marker) => {
		let nextFrame: number;
		if (marker.sourceItemId) {
			const before = beforeById.get(marker.sourceItemId);
			const after = timelineStore.itemById.get(marker.sourceItemId);
			if (!before || !after) {
				nextFrame = marker.frame;
			} else if (before.from === after.from && before.durationInFrames === after.durationInFrames) {
				nextFrame = marker.frame;
			} else {
				const rel =
					before.durationInFrames > 0 ? (marker.frame - before.from) / before.durationInFrames : 0;
				nextFrame = Math.max(0, after.from + Math.round(rel * after.durationInFrames));
			}
		} else {
			nextFrame = mapMarkerFrame(marker.frame, events);
		}
		if (nextFrame !== marker.frame) changed = true;
		return nextFrame === marker.frame ? marker : { ...marker, frame: nextFrame };
	});
	if (changed || (restoreMarkers && timelineStore.markers !== baselineMarkers)) {
		timelineStore._setMarkers(nextMarkers);
	}
}

interface ApplySpeedResult {
	ok: boolean;
	blocked?: boolean;
	minFittingRate?: number;
	changedIds: string[];
	shiftedIds: string[];
	syncLockCuts: SyncLockCut[];
}

/**
 * Apply target clip speed/ramp/reverse specs to `timelineStore` from `baseline`.
 * Handles ripple vs in-place, sync-locked tracks, overlays, captions, markers and transitions.
 */
function applySpeedSpecsFromBaseline(params: {
	baseline: TimelineSnapshot;
	specs: readonly TargetEditSpec[];
	ripple: boolean;
	restoreFromBaseline: boolean;
	timelineFps: number;
}): ApplySpeedResult {
	const { baseline, specs, ripple, restoreFromBaseline, timelineFps } = params;
	if (specs.length === 0) {
		return { ok: true, changedIds: [], shiftedIds: [], syncLockCuts: [] };
	}

	const baselineItems = baseline.items;
	const tracks = effectiveMediaTracks(baseline.tracks);
	const trackById = new Map(tracks.map((track) => [track.id, track]));
	const lockedTracks = lockedMediaTrackIds(baseline.tracks);

	const targetIds = new Set(specs.map((spec) => spec.item.id));
	const editedTrackIds = new Set(specs.map((spec) => spec.item.trackId));
	const specsByTrack = new Map<string, TargetEditSpec[]>();
	for (const spec of specs) {
		const list = specsByTrack.get(spec.item.trackId);
		if (list) list.push(spec);
		else specsByTrack.set(spec.item.trackId, [spec]);
	}

	const afterTargetById = new Map<string, TimelineItem>();
	const trackEditsByTrack = new Map<string, Array<{ oldEnd: number; cumulativeDelta: number }>>();
	const changedClips: ClipRetimeChange[] = [];

	for (const [trackId, trackSpecs] of specsByTrack) {
		trackSpecs.sort((left, right) => left.item.from - right.item.from);
		let runningShift = 0;
		const edits: Array<{ oldEnd: number; cumulativeDelta: number }> = [];
		for (const spec of trackSpecs) {
			const oldFrom = spec.item.from;
			const oldEnd = oldFrom + spec.item.durationInFrames;
			const newFrom = ripple ? Math.max(0, oldFrom + runningShift) : oldFrom;
			const delta = spec.newDuration - spec.item.durationInFrames;
			if (ripple && delta !== 0) {
				runningShift += delta;
				edits.push({ oldEnd, cumulativeDelta: runningShift });
			}
			const afterItem: TimelineItem = {
				...spec.item,
				...spec.patch,
				from: newFrom,
				durationInFrames: spec.newDuration
			};
			afterTargetById.set(spec.item.id, afterItem);
			changedClips.push({ before: spec.item, after: afterItem, retimed: spec.retimed });
		}
		if (edits.length > 0) trackEditsByTrack.set(trackId, edits);
	}

	if (!ripple) {
		const updates = specs.map((spec) => ({
			id: spec.item.id,
			patch: { ...spec.patch, durationInFrames: spec.newDuration }
		}));
		if (updatesIntroduceExclusiveTrackOverlap(baselineItems, updates)) {
			return {
				ok: false,
				blocked: true,
				minFittingRate: computeMinFittingRate(
					baselineItems,
					specs.map((spec) => spec.item),
					timelineFps
				),
				changedIds: [],
				shiftedIds: [],
				syncLockCuts: []
			};
		}
	}

	const events = ripple ? deduplicateTimelineEvents(changedClips) : [];

	// Music and narration that play on across an edit point keep their track as it is:
	// following the picture would cut a piece out of a song or put silence in it.
	const editPoints = ripple
		? changedClips
				.filter(({ before, after }) => before.durationInFrames !== after.durationInFrames)
				.map(({ before }) => before.from + before.durationInFrames)
		: [];
	const unfollowedTrackIds = new Set(editedTrackIds);
	for (const item of baselineItems) {
		if (item.type !== 'audio' || item.linkedGroupId || targetIds.has(item.id)) continue;
		const itemEnd = item.from + item.durationInFrames;
		if (editPoints.some((point) => item.from < point && itemEnd > point))
			unfollowedTrackIds.add(item.trackId);
	}

	// Identify overlays/titles fully inside a changed clip and subtitles overlapping one,
	// so sync-lock ripple never cuts them and overlays keep their relative position.
	const ignoredForSyncLock = new Set<string>();
	const overlayPatches = new Map<string, Partial<TimelineItem>>();
	for (let i = 0; i < baselineItems.length; i++) {
		const item = baselineItems[i]!;
		if (targetIds.has(item.id)) continue;
		if (item.sequenceColorGrade) {
			ignoredForSyncLock.add(item.id);
			continue;
		}
		if (lockedTracks.has(item.trackId)) continue;
		const itemEnd = item.from + item.durationInFrames;

		if (item.type === 'subtitle') {
			const isAttachedTranscript =
				item.captionSource?.type === 'transcript' && item.captionSource.detached !== true;
			if (!isAttachedTranscript) {
				const overlapsChanged = changedClips.some(
					(change) =>
						item.from < change.before.from + change.before.durationInFrames &&
						itemEnd > change.before.from
				);
				if (overlapsChanged) ignoredForSyncLock.add(item.id);
			}
			continue;
		}

		if (editedTrackIds.has(item.trackId)) continue;
		const itemTrack = trackById.get(item.trackId);
		const containingChange = changedClips.find((change) => {
			if (
				item.from < change.before.from ||
				itemEnd > change.before.from + change.before.durationInFrames
			)
				return false;
			const clipTrack = trackById.get(change.before.trackId);
			const isAboveVisual =
				itemTrack !== undefined &&
				clipTrack !== undefined &&
				itemTrack.kind !== 'audio' &&
				clipTrack.kind !== 'audio' &&
				itemTrack.order < clipTrack.order;
			const isLinkedExtra =
				Boolean(item.linkedGroupId) &&
				item.linkedGroupId === change.before.linkedGroupId &&
				item.type !== 'video' &&
				item.type !== 'audio';
			return isAboveVisual || isLinkedExtra;
		});
		if (!containingChange) {
			// A logo or title that stays on screen across an edit point keeps covering the
			// same picture instead of being split around it.
			if (
				STILL_ITEM_TYPES.has(item.type) &&
				isTrackSyncLockEnabled(itemTrack) &&
				events.some((event) => item.from < event.oldEnd && itemEnd > event.oldEnd)
			) {
				ignoredForSyncLock.add(item.id);
				const from = mapMarkerFrame(item.from, events);
				const end = mapMarkerFrame(itemEnd, events);
				overlayPatches.set(item.id, { from, ...retimedAnimation(item, Math.max(1, end - from)) });
			}
			continue;
		}

		ignoredForSyncLock.add(item.id);
		const oldDur = containingChange.before.durationInFrames;
		const newDur = containingChange.after.durationInFrames;
		const oldClipFrom = containingChange.before.from;
		const newClipFrom = containingChange.after.from;
		if (oldDur <= 0 || (newDur === oldDur && newClipFrom === oldClipFrom)) continue;
		const scale = newDur / oldDur;
		const nextFrom = newClipFrom + Math.round((item.from - oldClipFrom) * scale);
		if (item.type === 'video' || item.type === 'audio') {
			const clampedFrom = Math.max(
				newClipFrom,
				Math.min(nextFrom, Math.max(newClipFrom, newClipFrom + newDur - item.durationInFrames))
			);
			overlayPatches.set(item.id, { from: clampedFrom });
		} else {
			const nextEnd = Math.min(
				newClipFrom + newDur,
				newClipFrom + Math.round((itemEnd - oldClipFrom) * scale)
			);
			const nextDur = Math.max(1, nextEnd - nextFrom);
			overlayPatches.set(item.id, {
				from: nextFrom,
				...retimedAnimation(item, nextDur)
			});
		}
	}

	// Direct shifts for non-target items on edited tracks (and their non-sync-locked linked companions).
	const directShiftById = new Map<string, number>();
	if (ripple) {
		for (let i = 0; i < baselineItems.length; i++) {
			const item = baselineItems[i]!;
			if (targetIds.has(item.id) || item.sequenceColorGrade) continue;
			const edits = trackEditsByTrack.get(item.trackId);
			if (!edits) continue;
			const shift = shiftForFrame(edits, item.from);
			if (shift !== 0) directShiftById.set(item.id, shift);
		}
		if (timelineStore.linkedSelectionEnabled && directShiftById.size > 0) {
			const byGroup = new Map<string, TimelineItem[]>();
			for (let i = 0; i < baselineItems.length; i++) {
				const item = baselineItems[i]!;
				if (!item.linkedGroupId) continue;
				const group = byGroup.get(item.linkedGroupId);
				if (group) group.push(item);
				else byGroup.set(item.linkedGroupId, [item]);
			}
			for (const [itemId, shift] of [...directShiftById]) {
				const anchor = baselineItems.find((candidate) => candidate.id === itemId);
				if (!anchor?.linkedGroupId) continue;
				for (const companion of byGroup.get(anchor.linkedGroupId) ?? []) {
					if (
						companion.id === anchor.id ||
						targetIds.has(companion.id) ||
						overlayPatches.has(companion.id) ||
						directShiftById.has(companion.id)
					)
						continue;
					const track = trackById.get(companion.trackId);
					if (track?.locked) continue;
					if (!unfollowedTrackIds.has(companion.trackId) && isTrackSyncLockEnabled(track)) continue;
					directShiftById.set(companion.id, shift);
				}
			}
		}
	}

	// Publish targets, contained overlays and edited-track shifts in one array pass.
	const firstPassItems = baselineItems.map((item) => {
		const targetAfter = afterTargetById.get(item.id);
		if (targetAfter) return targetAfter;
		const overlayPatch = overlayPatches.get(item.id);
		if (overlayPatch) return { ...item, ...overlayPatch };
		const shift = directShiftById.get(item.id);
		if (shift !== undefined) return { ...item, from: Math.max(0, item.from + shift) };
		return item;
	});

	timelineStore._setItems(firstPassItems);
	if (restoreFromBaseline && transitionsStore.list !== baseline.transitions) {
		transitionsStore.setAll(baseline.transitions);
	}

	let syncLockCuts: SyncLockCut[] = [];

	if (ripple && events.length > 0) {
		const hasSyncLockedCandidates = tracks.some(
			(track) =>
				!unfollowedTrackIds.has(track.id) &&
				isTrackSyncLockEnabled(track) &&
				(timelineStore.itemsByTrackId.get(track.id)?.length ?? 0) > 0
		);
		if (hasSyncLockedCandidates) {
			const removedIntervals = events
				.filter((event) => event.delta < 0)
				.map((event) => ({ start: event.oldEnd + event.delta, end: event.oldEnd }));
			if (removedIntervals.length > 0) {
				syncLockCuts = syncLockCutsForRemovedIntervals({
					items: baselineItems,
					tracks: baseline.tracks,
					editedTrackIds: unfollowedTrackIds,
					intervals: removedIntervals,
					ignoredItemIds: ignoredForSyncLock
				});
			}

			const allShrink = events.every((event) => event.delta < 0);
			if (allShrink) {
				propagateRemovedIntervalsToSyncLockedTracks({
					editedTrackIds: unfollowedTrackIds,
					intervals: removedIntervals,
					captionMode: 'source',
					ignoredItemIds: ignoredForSyncLock
				});
			} else {
				let runningShift = 0;
				for (const event of events) {
					if (event.delta < 0) {
						propagateRemovedIntervalsToSyncLockedTracks({
							editedTrackIds: unfollowedTrackIds,
							intervals: [
								{
									start: event.oldEnd + event.delta + runningShift,
									end: event.oldEnd + runningShift
								}
							],
							captionMode: 'source',
							ignoredItemIds: ignoredForSyncLock
						});
					} else if (event.delta > 0) {
						propagateInsertedGapToSyncLockedTracks({
							editedTrackIds: unfollowedTrackIds,
							cutFrame: event.oldEnd + runningShift,
							amount: event.delta,
							captionMode: 'source',
							ignoredItemIds: ignoredForSyncLock
						});
					}
					runningShift += event.delta;
				}
			}
		}
	}

	// Rebuild attached transcript captions, scale contained detached/imported captions,
	// and keep moved imported captions' absolute cues aligned.
	const captionPatches = buildCaptionPatchesForSpeedChange({
		beforeItems: baselineItems,
		afterItems: timelineStore.items,
		changedClips,
		lockedTrackIds: lockedTracks,
		timelineFps
	});
	if (captionPatches.length > 0) timelineStore._updateItems(captionPatches);

	if (ripple) {
		updateMarkersForRipple(baseline.markers, baselineItems, events, restoreFromBaseline);
	} else if (restoreFromBaseline && timelineStore.markers !== baseline.markers) {
		timelineStore._setMarkers([...baseline.markers]);
	}

	pruneInvalidTransitions();

	const beforeFromById = new Map<string, number>();
	for (let i = 0; i < baselineItems.length; i++) {
		const item = baselineItems[i]!;
		beforeFromById.set(item.id, item.from);
	}
	const shiftedIds: string[] = [];
	for (const item of timelineStore.items) {
		if (targetIds.has(item.id)) continue;
		const beforeFrom = beforeFromById.get(item.id);
		if (beforeFrom !== undefined && beforeFrom !== item.from) shiftedIds.push(item.id);
	}

	return {
		ok: true,
		changedIds: specs.map((spec) => spec.item.id),
		shiftedIds,
		syncLockCuts
	};
}

/** Apply constant speed during an inspector slider drag without growing undo history. */
export function setItemsSpeedLiveAction(
	itemIds: string[],
	speed: number,
	options: SpeedChangeOptions = {}
): SetItemsSpeedResult {
	const clamped = clampSpeed(speed);
	if (!Number.isFinite(clamped)) return { changed: 0, locked: 0, noop: 0 };
	const baseline = options.baseline ?? captureSnapshot();
	const restoreFromBaseline = options.baseline !== undefined;
	const { targets, locked } = synchronizedMediaTargetsFrom(
		baseline.items,
		baseline.tracks,
		itemIds
	);
	if (locked > 0) return { changed: 0, locked, noop: 0 };
	const toUpdate = restoreFromBaseline
		? targets
		: targets.filter((item) => !hasConstantSpeed(item, clamped));
	const noop = targets.length - toUpdate.length;
	if (toUpdate.length === 0) return { changed: 0, locked, noop };
	const ripple = options.ripple ?? true;
	const specs = buildConstantSpeedSpecs(toUpdate, clamped, timelineStore.fps);
	const result = applySpeedSpecsFromBaseline({
		baseline,
		specs,
		ripple,
		restoreFromBaseline,
		timelineFps: timelineStore.fps
	});
	if (!result.ok) {
		return {
			changed: 0,
			locked: 0,
			noop: 0,
			blocked: result.blocked,
			minFittingRate: result.minFittingRate
		};
	}
	return {
		changed: result.changedIds.length,
		locked: 0,
		noop,
		syncLockCuts: result.syncLockCuts
	};
}

export type ClipSpeedActionResult =
	| {
			ok: true;
			changed: string[];
			clips: SpeedClipSummary[];
			shifted: string[];
			syncLockCuts: SyncLockCut[];
	  }
	| {
			ok: false;
			code: 'missing' | 'locked' | 'unsupported' | 'occupied' | 'rejected';
			itemId?: string;
			minFittingRate?: number;
	  };

/** Change constant playback speed for one or many clips as one undoable edit. */
export function setClipsSpeedAction(input: {
	itemIds: readonly string[];
	rate: number;
	ripple?: boolean;
}): ClipSpeedActionResult {
	if (!Number.isFinite(input.rate) || input.rate <= 0) return { ok: false, code: 'rejected' };
	if (input.itemIds.length === 0) return { ok: false, code: 'missing' };

	const lockedTracks = lockedMediaTrackIds(timelineStore.tracks);
	const uniqueIds = [...new Set(input.itemIds)];
	for (const id of uniqueIds) {
		const item = timelineStore.itemById.get(id);
		if (!item) return { ok: false, code: 'missing', itemId: id };
		if (lockedTracks.has(item.trackId)) return { ok: false, code: 'locked', itemId: id };
		if (item.type !== 'video' && item.type !== 'audio')
			return { ok: false, code: 'unsupported', itemId: id };
	}

	const clamped = clampSpeed(input.rate);
	const { targets, locked } = synchronizedMediaTargetsFrom(
		timelineStore.items,
		timelineStore.tracks,
		uniqueIds
	);
	if (locked > 0) return { ok: false, code: 'locked' };
	const ripple = input.ripple ?? true;
	const fps = timelineStore.fps;

	if (targets.every((item) => hasConstantSpeed(item, clamped))) {
		return { ok: false, code: 'rejected' };
	}

	const baseline = captureSnapshot();
	const specs = buildConstantSpeedSpecs(targets, clamped, fps);
	if (!ripple) {
		const updates = specs.map((spec) => ({
			id: spec.item.id,
			patch: { ...spec.patch, durationInFrames: spec.newDuration }
		}));
		if (updatesIntroduceExclusiveTrackOverlap(baseline.items, updates)) {
			return {
				ok: false,
				code: 'occupied',
				minFittingRate: computeMinFittingRate(
					baseline.items,
					specs.map((spec) => spec.item),
					fps
				)
			};
		}
	}

	const applied = execute('SET_ITEM_SPEED', () =>
		applySpeedSpecsFromBaseline({
			baseline,
			specs,
			ripple,
			restoreFromBaseline: false,
			timelineFps: fps
		})
	);
	if (!applied.ok) {
		return {
			ok: false,
			code: applied.blocked ? 'occupied' : 'rejected',
			minFittingRate: applied.minFittingRate
		};
	}

	const clips: SpeedClipSummary[] = applied.changedIds.flatMap((id) => {
		const updated = timelineStore.itemById.get(id);
		if (!updated) return [];
		return [
			{
				itemId: updated.id,
				from: updated.from,
				durationInFrames: updated.durationInFrames,
				startSeconds: Math.round((updated.from / Math.max(1, fps)) * 1000) / 1000,
				durationSeconds: Math.round((updated.durationInFrames / Math.max(1, fps)) * 1000) / 1000,
				speed: updated.speed ?? 1
			}
		];
	});

	return {
		ok: true,
		changed: applied.changedIds,
		clips,
		shifted: applied.shiftedIds,
		syncLockCuts: applied.syncLockCuts
	};
}

export type ClipSpeedRampActionResult =
	| {
			ok: true;
			changed: string[];
			clips: SpeedRampClipSummary[];
			shifted: string[];
			syncLockCuts: SyncLockCut[];
	  }
	| {
			ok: false;
			code: 'missing' | 'locked' | 'unsupported' | 'invalid-points' | 'occupied' | 'rejected';
			itemId?: string;
			message?: string;
	  };

/** Set (or clear with empty `points`) a source-anchored speed ramp on one or many clips. */
export function setClipsSpeedRampAction(input: {
	itemIds: readonly string[];
	points: readonly SpeedRampPointInput[];
	easing?: NamedEasing;
	ripple?: boolean;
}): ClipSpeedRampActionResult {
	if (input.itemIds.length === 0) return { ok: false, code: 'missing' };

	const lockedTracks = lockedMediaTrackIds(timelineStore.tracks);
	const uniqueIds = [...new Set(input.itemIds)];
	for (const id of uniqueIds) {
		const item = timelineStore.itemById.get(id);
		if (!item) return { ok: false, code: 'missing', itemId: id };
		if (lockedTracks.has(item.trackId)) return { ok: false, code: 'locked', itemId: id };
		if (item.type !== 'video' && item.type !== 'audio')
			return { ok: false, code: 'unsupported', itemId: id };
	}

	for (const point of input.points) {
		const hasSource = point.sourceSeconds !== undefined;
		const hasClip = point.clipSeconds !== undefined;
		if (hasSource === hasClip) {
			return {
				ok: false,
				code: 'invalid-points',
				message: 'Each speed ramp point must set either sourceSeconds or clipSeconds.'
			};
		}
		if (!Number.isFinite(point.rate) || point.rate <= 0) {
			return {
				ok: false,
				code: 'invalid-points',
				message: 'Each speed ramp point requires a positive rate.'
			};
		}
	}

	const { targets, locked } = synchronizedMediaTargetsFrom(
		timelineStore.items,
		timelineStore.tracks,
		uniqueIds
	);
	if (locked > 0) return { ok: false, code: 'locked' };
	const fps = timelineStore.fps;
	const defaultEasing: NamedEasing = input.easing ?? 'linear';
	const ripple = input.ripple ?? true;

	const baseline = captureSnapshot();
	const specs: TargetEditSpec[] = [];
	for (const candidate of targets) {
		if (input.points.length === 0) {
			specs.push(buildRampSpec(candidate, undefined, fps));
			continue;
		}
		const sourceStart = candidate.sourceStart ?? 0;
		const sourceFps = candidate.sourceFps ?? fps;
		const sourceEnd = candidate.sourceEnd ?? sourceStart + sourceFramesOf(candidate, fps);
		const byFrame = new Map<number, SpeedRampPoint>();
		for (const point of input.points) {
			const rawSourceFrame =
				point.sourceSeconds !== undefined
					? Math.round(point.sourceSeconds * sourceFps)
					: Math.round(
							timelineOffsetToSourceFrame(candidate, point.clipSeconds! * fps, fps) +
								(candidate.isReversed ? 1 : 0)
						);
			const sourceFrame = Math.max(sourceStart, Math.min(sourceEnd, rawSourceFrame));
			byFrame.set(sourceFrame, {
				id: crypto.randomUUID(),
				sourceFrame,
				speed: clampSpeed(point.rate),
				easing: point.easing ?? defaultEasing
			});
		}
		const speedRamp = [...byFrame.values()].sort((a, b) => a.sourceFrame - b.sourceFrame);
		specs.push(buildRampSpec(candidate, speedRamp, fps));
	}

	if (!ripple) {
		const updates = specs.map((spec) => ({
			id: spec.item.id,
			patch: { ...spec.patch, durationInFrames: spec.newDuration }
		}));
		if (updatesIntroduceExclusiveTrackOverlap(baseline.items, updates)) {
			return { ok: false, code: 'occupied' };
		}
	}

	const applied = execute('SET_ITEMS_SPEED_RAMP', () =>
		applySpeedSpecsFromBaseline({
			baseline,
			specs,
			ripple,
			restoreFromBaseline: false,
			timelineFps: fps
		})
	);
	if (!applied.ok) return { ok: false, code: applied.blocked ? 'occupied' : 'rejected' };

	const clips: SpeedRampClipSummary[] = applied.changedIds.flatMap((id) => {
		const updated = timelineStore.itemById.get(id);
		if (!updated) return [];
		return [
			{
				itemId: updated.id,
				from: updated.from,
				durationInFrames: updated.durationInFrames,
				startSeconds: Math.round((updated.from / Math.max(1, fps)) * 1000) / 1000,
				durationSeconds: Math.round((updated.durationInFrames / Math.max(1, fps)) * 1000) / 1000,
				speedRamp: updated.speedRamp ?? []
			}
		];
	});

	return {
		ok: true,
		changed: applied.changedIds,
		clips,
		shifted: applied.shiftedIds,
		syncLockCuts: applied.syncLockCuts
	};
}

/** Apply UI speed-ramp point edits with ripple, captions, markers, overlays and transitions. */
export function applySpeedRampPointSpecs(params: {
	commandType: 'ADD_ITEMS_SPEED_POINT' | 'UPDATE_ITEMS_SPEED_POINT' | 'REMOVE_ITEMS_SPEED_POINT';
	specs: readonly TargetEditSpec[];
	ripple: boolean;
	locked: number;
	pointId?: string;
	occupied?: number;
}): SpeedRampEditResult {
	const { commandType, specs, ripple, locked, pointId, occupied } = params;
	if (specs.length === 0) return { changed: [], locked, pointId, occupied };
	const baseline = captureSnapshot();
	const fps = timelineStore.fps;
	if (!ripple) {
		const updates = specs.map((spec) => ({
			id: spec.item.id,
			patch: { ...spec.patch, durationInFrames: spec.newDuration }
		}));
		if (updatesIntroduceExclusiveTrackOverlap(baseline.items, updates)) {
			return { changed: [], locked, blocked: true, pointId, occupied };
		}
	}
	const applied = execute(commandType, () =>
		applySpeedSpecsFromBaseline({
			baseline,
			specs,
			ripple,
			restoreFromBaseline: false,
			timelineFps: fps
		})
	);
	if (!applied.ok) {
		return { changed: [], locked, blocked: applied.blocked, pointId, occupied };
	}
	return {
		changed: applied.changedIds,
		locked,
		pointId,
		occupied,
		syncLockCuts: applied.syncLockCuts
	};
}

/** Reverse media clips and rebuild their transcript captions in one undo step. */
export function setItemsReversedWithCaptions(ids: string[], isReversed: boolean): string[] {
	const { targets } = synchronizedMediaTargetsFrom(timelineStore.items, timelineStore.tracks, ids);
	const toChange = targets.filter((item) => item.isReversed !== isReversed);
	if (toChange.length === 0) return [];
	const baseline = captureSnapshot();
	const fps = timelineStore.fps;
	const specs: TargetEditSpec[] = toChange.map((item) => ({
		item,
		newDuration: item.durationInFrames,
		retimed: true,
		patch: { isReversed }
	}));
	execute('SET_ITEMS_REVERSED', () => {
		applySpeedSpecsFromBaseline({
			baseline,
			specs,
			ripple: false,
			restoreFromBaseline: false,
			timelineFps: fps
		});
	});
	return toChange.map((item) => item.id);
}

/**
 * Apply a planned rate-stretch drag or keyboard step from `baseline`, including
 * ripple propagation on sync-locked tracks, markers, captions and contained overlays.
 */
export function applyRateStretchFromBaseline(params: {
	baseline: TimelineSnapshot;
	anchorId: string;
	handle: 'start' | 'end';
	anchorPatch: Partial<TimelineItem>;
	linkedPatches?: ReadonlyArray<{ id: string; patch: Partial<TimelineItem> }>;
	moves?: ReadonlyArray<{ id: string; from: number }>;
	ripple: boolean;
}): ApplySpeedResult {
	const {
		baseline,
		anchorId,
		handle,
		anchorPatch,
		linkedPatches = [],
		moves = [],
		ripple
	} = params;
	const byId = new Map(baseline.items.map((item) => [item.id, item]));
	const entries = [{ id: anchorId, patch: anchorPatch }, ...linkedPatches];
	if (handle === 'start') {
		const moveById = new Map(moves.map((move) => [move.id, move.from]));
		const patchById = new Map(entries.map((entry) => [entry.id, entry.patch]));
		const changedClips: ClipRetimeChange[] = [];
		const nextItems = baseline.items.map((item) => {
			const patch = patchById.get(item.id);
			if (patch) {
				const after = { ...item, ...patch };
				changedClips.push({ before: item, after, retimed: true });
				return after;
			}
			const movedFrom = moveById.get(item.id);
			if (movedFrom !== undefined) return { ...item, from: movedFrom };
			return item;
		});
		timelineStore._setItems(nextItems);
		if (transitionsStore.list !== baseline.transitions) {
			transitionsStore.setAll(baseline.transitions);
		}
		const captionPatches = buildCaptionPatchesForSpeedChange({
			beforeItems: baseline.items,
			afterItems: timelineStore.items,
			changedClips,
			lockedTrackIds: lockedMediaTrackIds(baseline.tracks),
			timelineFps: timelineStore.fps
		});
		if (captionPatches.length > 0) timelineStore._updateItems(captionPatches);
		pruneInvalidTransitions();
		return {
			ok: true,
			changedIds: entries.map((entry) => entry.id),
			shiftedIds: moves.map((move) => move.id),
			syncLockCuts: []
		};
	}

	const specs: TargetEditSpec[] = [];
	for (const entry of entries) {
		const before = byId.get(entry.id);
		if (!before) continue;
		const newDuration = entry.patch.durationInFrames ?? before.durationInFrames;
		specs.push({
			item: before,
			patch: entry.patch,
			newDuration,
			retimed: entry.patch.speed !== undefined || entry.patch.durationInFrames !== undefined
		});
	}
	return applySpeedSpecsFromBaseline({
		baseline,
		specs,
		ripple,
		restoreFromBaseline: true,
		timelineFps: timelineStore.fps
	});
}

export { buildRampSpec, synchronizedMediaTargetsFrom };
