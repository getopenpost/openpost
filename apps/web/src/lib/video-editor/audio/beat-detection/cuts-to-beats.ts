/**
 * Moves existing timeline cuts to the nearest beat within a maximum shift limit,
 * or plans cut times for N clips over a requested duration on the beat grid.
 */
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { execute } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { effectiveMediaTracks } from '#lib/video-editor/timeline/utils/track-groups.ts';
import { getSynchronizedLinkedItems } from '#lib/video-editor/timeline/utils/linked-items.ts';
import {
	getMaxTimelineDuration,
	timelineToSourceFrames
} from '#lib/video-editor/timeline/utils/source-calculations.ts';
import { pruneInvalidTransitions } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { updatesIntroduceExclusiveTrackOverlap } from '#lib/video-editor/timeline/track-occupancy.ts';
import { scaleItemKeyframes } from '#lib/video-editor/timeline/edit-constraints.ts';
import { scaleItemVectorKeyframes } from '#lib/video-editor/timeline/vector-keyframes.ts';

export interface PlannedBeatClip {
	index: number;
	start_seconds: number;
	end_seconds: number;
	duration_seconds: number;
	start_frame: number;
	end_frame: number;
	duration_frames: number;
	starts_on_strong_beat: boolean;
}

export interface PlannedCutsOnBeats {
	clip_count: number;
	fps: number;
	clips: PlannedBeatClip[];
	cut_times_seconds: number[];
	cut_frames: number[];
}

export interface MovedCutRecord {
	track_id: string;
	outgoing_item_id: string;
	incoming_item_id: string | null;
	from_frame: number;
	to_frame: number;
	delta_frames: number;
	delta_seconds: number;
	on_strong_beat: boolean;
}

export interface SkippedCutRecord {
	item_id: string;
	frame: number;
	reason: string;
}

export interface SnapCutsToBeatsResult {
	changed: boolean;
	applied: boolean;
	moved_cuts: MovedCutRecord[];
	skipped_cuts: SkippedCutRecord[];
}

function round(value: number, digits = 3): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

/**
 * Plan cut times for `clipCount` clips covering `[startSeconds, startSeconds + durationSeconds]`,
 * placing internal cut boundaries on beats (preferring strong beats when close to ideal spacing).
 */
export function planClipCutsOnBeats(options: {
	clipCount: number;
	startSeconds: number;
	durationSeconds: number;
	fps: number;
	beatTimesSeconds: readonly number[];
	strongBeatTimesSeconds?: readonly number[];
	bpm?: number;
	strongOnly?: boolean;
}): PlannedCutsOnBeats {
	const { clipCount, startSeconds, durationSeconds, fps, strongOnly = false } = options;
	const endSeconds = startSeconds + durationSeconds;
	const strongSet = new Set(
		(options.strongBeatTimesSeconds ?? []).map((t) => Math.round(t * 1000))
	);
	let candidates = (
		strongOnly && options.strongBeatTimesSeconds && options.strongBeatTimesSeconds.length > 0
			? [...options.strongBeatTimesSeconds]
			: [...options.beatTimesSeconds]
	)
		.filter((t) => t > startSeconds + 0.05 && t < endSeconds - 0.05)
		.sort((a, b) => a - b);

	// If no beat list was provided but a BPM was given, synthesize a regular beat grid.
	if (candidates.length === 0 && options.bpm && options.bpm > 0) {
		const step = (strongOnly ? 4 : 1) * (60 / options.bpm);
		candidates = [];
		for (let t = startSeconds + step; t < endSeconds - 0.05; t += step) {
			candidates.push(round(t, 3));
			if (strongOnly) strongSet.add(Math.round(t * 1000));
		}
	}

	const idealStep = durationSeconds / clipCount;
	const searchRadius = idealStep * 0.45;
	const strongRadius = idealStep * 0.28;
	const cuts: number[] = [startSeconds];
	let lastCut = startSeconds;

	for (let k = 1; k < clipCount; k++) {
		const ideal = startSeconds + k * idealStep;
		const remainingClips = clipCount - k;
		const minAllowed = lastCut + Math.min(0.2, idealStep * 0.25);
		const maxAllowed = endSeconds - remainingClips * Math.min(0.2, idealStep * 0.25);

		let chosen: number | null = null;
		// Prefer a strong beat if one sits close to the ideal cut point.
		if (!strongOnly && strongSet.size > 0) {
			let bestStrongDist = strongRadius;
			for (const beat of candidates) {
				if (beat < minAllowed || beat > maxAllowed) continue;
				if (!strongSet.has(Math.round(beat * 1000))) continue;
				const dist = Math.abs(beat - ideal);
				if (dist <= bestStrongDist) {
					bestStrongDist = dist;
					chosen = beat;
				}
			}
		}
		if (chosen === null) {
			let bestDist = searchRadius;
			for (const beat of candidates) {
				if (beat < minAllowed || beat > maxAllowed) continue;
				const dist = Math.abs(beat - ideal);
				if (dist <= bestDist) {
					bestDist = dist;
					chosen = beat;
				}
			}
		}
		const boundary = chosen ?? ideal;
		cuts.push(boundary);
		lastCut = boundary;
	}
	cuts.push(endSeconds);

	const clips: PlannedBeatClip[] = [];
	for (let i = 0; i < clipCount; i++) {
		const cStart = cuts[i]!;
		const cEnd = cuts[i + 1]!;
		const startFrame = Math.round(cStart * fps);
		const endFrame = Math.max(startFrame + 1, Math.round(cEnd * fps));
		clips.push({
			index: i,
			start_seconds: round(cStart, 3),
			end_seconds: round(cEnd, 3),
			duration_seconds: round(cEnd - cStart, 3),
			start_frame: startFrame,
			end_frame: endFrame,
			duration_frames: endFrame - startFrame,
			starts_on_strong_beat: i > 0 && strongSet.has(Math.round(cStart * 1000))
		});
	}

	const internalCuts = cuts.slice(1, -1);
	return {
		clip_count: clipCount,
		fps,
		clips,
		cut_times_seconds: internalCuts.map((t) => round(t, 3)),
		cut_frames: internalCuts.map((t) => Math.round(t * fps))
	};
}

function nearestBeatWithin(
	frame: number,
	beats: readonly number[],
	maxShiftFrames: number
): number | null {
	let best: number | null = null;
	let bestDist = maxShiftFrames;
	for (const beat of beats) {
		const dist = Math.abs(beat - frame);
		if (dist <= bestDist) {
			bestDist = dist;
			best = beat;
		}
	}
	return best;
}

function maxEndExtensionFrames(item: TimelineItem, fps: number): number {
	if (
		(item.type !== 'video' && item.type !== 'audio' && item.type !== 'composition') ||
		item.sourceDuration === undefined
	) {
		return Number.POSITIVE_INFINITY;
	}
	const maxDur = getMaxTimelineDuration(
		item.sourceDuration,
		item.sourceStart ?? 0,
		item.speed ?? 1,
		item.sourceFps ?? fps,
		fps
	);
	return Math.max(0, maxDur - item.durationInFrames);
}

function maxStartRetreatFrames(item: TimelineItem, fps: number): number {
	if (
		(item.type !== 'video' && item.type !== 'audio' && item.type !== 'composition') ||
		item.sourceStart === undefined
	) {
		return Number.POSITIVE_INFINITY;
	}
	const speed = item.speed ?? 1;
	const sourceFps = item.sourceFps ?? fps;
	if (speed <= 0 || sourceFps <= 0) return 0;
	return Math.max(0, Math.floor((item.sourceStart / sourceFps) * (fps / speed)));
}

function buildTrimPatch(
	item: TimelineItem,
	nextFrom: number,
	nextDuration: number,
	fps: number
): Partial<TimelineItem> {
	const deltaStart = nextFrom - item.from;
	const patch: Partial<TimelineItem> = {
		from: nextFrom,
		durationInFrames: nextDuration,
		keyframes: scaleItemKeyframes(item.keyframes, item.durationInFrames, nextDuration),
		...(item.vectorKeyframes && {
			vectorKeyframes: scaleItemVectorKeyframes(
				item.vectorKeyframes,
				item.durationInFrames,
				nextDuration
			)
		})
	};
	if (item.type === 'video' || item.type === 'audio' || item.type === 'composition') {
		const sourceFps = item.sourceFps ?? fps;
		const speed = item.speed ?? 1;
		const baseSourceStart = item.sourceStart ?? 0;
		const deltaSourceStart =
			deltaStart === 0
				? 0
				: Math.sign(deltaStart) *
					timelineToSourceFrames(Math.abs(deltaStart), speed, fps, sourceFps);
		const nextSourceStart = Math.max(0, baseSourceStart + deltaSourceStart);
		const nextSourceEnd =
			nextSourceStart + timelineToSourceFrames(nextDuration, speed, fps, sourceFps);
		patch.sourceStart = nextSourceStart;
		patch.sourceEnd = item.sourceDuration
			? Math.min(item.sourceDuration, nextSourceEnd)
			: nextSourceEnd;
	}
	return patch;
}

/**
 * Snap existing cuts between adjacent clips on target tracks to the nearest beat
 * within `maxShiftFrames` as a single undoable rolling edit.
 */
export function snapExistingCutsToBeatsAtomic(options: {
	beatFrames: readonly number[];
	strongBeatFrames?: readonly number[];
	trackIds?: readonly string[];
	itemIds?: readonly string[];
	excludedItemIds?: readonly string[];
	maxShiftFrames: number;
	strongOnly?: boolean;
	apply?: boolean;
}): SnapCutsToBeatsResult {
	const fps = timelineStore.fps;
	const apply = options.apply !== false;
	const strongSet = new Set(options.strongBeatFrames ?? []);
	const targetBeats = (
		options.strongOnly && options.strongBeatFrames && options.strongBeatFrames.length > 0
			? [...options.strongBeatFrames]
			: [...options.beatFrames]
	)
		.map((f) => Math.max(0, Math.round(f)))
		.sort((a, b) => a - b);

	const excluded = new Set(options.excludedItemIds ?? []);
	const effectiveTracks = effectiveMediaTracks(timelineStore.tracks);
	const lockedTrackIds = new Set(effectiveTracks.filter((t) => t.locked).map((t) => t.id));
	const itemFilter = options.itemIds ? new Set(options.itemIds) : null;
	const targetTrackIds = options.trackIds
		? new Set(options.trackIds)
		: itemFilter
			? new Set(
					timelineStore.items.filter((item) => itemFilter.has(item.id)).map((item) => item.trackId)
				)
			: new Set(
					effectiveTracks.filter((t) => t.kind === 'video' && t.visible !== false).map((t) => t.id)
				);

	const movedCuts: MovedCutRecord[] = [];
	const skippedCuts: SkippedCutRecord[] = [];
	// Working bounds per item id so consecutive cuts on the same clip stay consistent.
	const bounds = new Map<string, { from: number; end: number }>();
	for (const item of timelineStore.items) {
		bounds.set(item.id, { from: item.from, end: item.from + item.durationInFrames });
	}

	const touchedItems = new Set<string>();

	for (const track of effectiveTracks) {
		if (!targetTrackIds.has(track.id)) continue;
		const trackClips = timelineStore.items
			.filter(
				(item) =>
					item.trackId === track.id &&
					!excluded.has(item.id) &&
					(!itemFilter || itemFilter.has(item.id)) &&
					(item.type === 'video' ||
						item.type === 'image' ||
						item.type === 'audio' ||
						item.type === 'composition')
			)
			.sort((a, b) => a.from - b.from || a.id.localeCompare(b.id));

		if (lockedTrackIds.has(track.id)) {
			for (const clip of trackClips) {
				skippedCuts.push({
					item_id: clip.id,
					frame: clip.from + clip.durationInFrames,
					reason: 'track is locked'
				});
			}
			continue;
		}

		// Adjacent cut boundaries between consecutive clips on this track.
		for (let i = 0; i < trackClips.length - 1; i++) {
			const left = trackClips[i]!;
			const right = trackClips[i + 1]!;
			const leftBound = bounds.get(left.id)!;
			const rightBound = bounds.get(right.id)!;
			if (Math.abs(leftBound.end - rightBound.from) > 1) continue;

			const cutFrame = leftBound.end;
			const beat = nearestBeatWithin(cutFrame, targetBeats, options.maxShiftFrames);
			if (beat === null) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: `no beat within ${options.maxShiftFrames} frames`
				});
				continue;
			}
			const delta = beat - cutFrame;
			if (delta === 0) continue;

			const leftLinked = getSynchronizedLinkedItems(timelineStore.items, left.id);
			const rightLinked = getSynchronizedLinkedItems(timelineStore.items, right.id);
			if (
				leftLinked.some((item) => lockedTrackIds.has(item.trackId) || excluded.has(item.id)) ||
				rightLinked.some((item) => lockedTrackIds.has(item.trackId) || excluded.has(item.id))
			) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'linked companion is locked or excluded'
				});
				continue;
			}

			// Verify rolling trim bounds on outgoing (left) and incoming (right) items.
			const nextLeftDur = beat - leftBound.from;
			const nextRightDur = rightBound.end - beat;
			if (nextLeftDur < 1 || nextRightDur < 1) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'clip would become shorter than 1 frame'
				});
				continue;
			}
			if (delta > 0) {
				const maxExt = Math.min(...leftLinked.map((item) => maxEndExtensionFrames(item, fps)));
				if (delta > maxExt) {
					skippedCuts.push({
						item_id: left.id,
						frame: cutFrame,
						reason: 'outgoing clip does not have enough source media'
					});
					continue;
				}
			} else {
				const maxRetreat = Math.min(...rightLinked.map((item) => maxStartRetreatFrames(item, fps)));
				if (-delta > maxRetreat) {
					skippedCuts.push({
						item_id: right.id,
						frame: cutFrame,
						reason: 'incoming clip does not have enough source media before its start'
					});
					continue;
				}
			}

			for (const item of leftLinked) {
				const b = bounds.get(item.id)!;
				if (b.end === cutFrame) {
					b.end = beat;
					touchedItems.add(item.id);
				}
			}
			for (const item of rightLinked) {
				const b = bounds.get(item.id)!;
				if (b.from === cutFrame) {
					b.from = beat;
					touchedItems.add(item.id);
				}
			}

			movedCuts.push({
				track_id: track.id,
				outgoing_item_id: left.id,
				incoming_item_id: right.id,
				from_frame: cutFrame,
				to_frame: beat,
				delta_frames: delta,
				delta_seconds: round(delta / fps, 3),
				on_strong_beat: strongSet.has(beat)
			});
		}
	}

	if (!apply || movedCuts.length === 0) {
		return {
			changed: false,
			applied: false,
			moved_cuts: movedCuts,
			skipped_cuts: skippedCuts
		};
	}

	const plannedUpdates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const id of touchedItems) {
		const item = timelineStore.itemById.get(id);
		const next = bounds.get(id);
		if (!item || !next) continue;
		const nextDuration = next.end - next.from;
		if (next.from === item.from && nextDuration === item.durationInFrames) continue;
		plannedUpdates.push({
			id,
			patch: buildTrimPatch(item, next.from, nextDuration, fps)
		});
	}

	if (
		plannedUpdates.length === 0 ||
		updatesIntroduceExclusiveTrackOverlap(timelineStore.items, plannedUpdates)
	) {
		return {
			changed: false,
			applied: false,
			moved_cuts: [],
			skipped_cuts: [
				...skippedCuts,
				{ item_id: '', frame: 0, reason: 'rolling snap would create a track overlap' }
			]
		};
	}

	execute('SNAP_CUTS_TO_BEATS', () => {
		timelineStore._updateItems(plannedUpdates);
		pruneInvalidTransitions();
	});

	return {
		changed: true,
		applied: true,
		moved_cuts: movedCuts,
		skipped_cuts: skippedCuts
	};
}
