/**
 * Moves existing timeline cuts to the nearest beat within a maximum shift limit
 * (reusing `planRollingTrimGesture` so reversed clips, speed ramps, multicam
 * clips, linked audio, keyframes and transitions follow the editor's exact trim
 * rules), or plans cut times for N clips over a requested duration on the beat
 * grid.
 */
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { execute } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { planRollingTrimGesture } from '#lib/video-editor/timeline/edit-gesture.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { effectiveMediaTracks } from '#lib/video-editor/timeline/utils/track-groups.ts';
import { getSynchronizedLinkedItems } from '#lib/video-editor/timeline/utils/linked-items.ts';
import {
	pruneInvalidTransitions,
	transitionsStore
} from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { updatesIntroduceExclusiveTrackOverlap } from '#lib/video-editor/timeline/track-occupancy.ts';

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

const MIN_CLIP_SECONDS = 0.2;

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
		const minAllowed = lastCut + Math.min(MIN_CLIP_SECONDS, idealStep * 0.25);
		const maxAllowed = endSeconds - remainingClips * Math.min(MIN_CLIP_SECONDS, idealStep * 0.25);

		let chosen: number | null = null;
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

function minSafeDurationFrames(originalDurationFrames: number, fps: number): number {
	return Math.max(1, Math.ceil(MIN_CLIP_SECONDS * fps), Math.ceil(originalDurationFrames / 2));
}

function mergePatch(
	existing: Partial<TimelineItem> | undefined,
	next: Partial<TimelineItem>
): Partial<TimelineItem> {
	return existing ? { ...existing, ...next } : { ...next };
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
	const transitions = transitionsStore.list;
	const originalDurationById = new Map<string, number>();
	const workingItems: TimelineItem[] = timelineStore.items.map((item) => {
		originalDurationById.set(item.id, item.durationInFrames);
		return { ...item };
	});
	const workingIndexById = new Map<string, number>(workingItems.map((item, idx) => [item.id, idx]));
	const cumulativePatches = new Map<string, Partial<TimelineItem>>();

	const applyStepToWorking = (id: string, patch: Partial<TimelineItem>) => {
		const idx = workingIndexById.get(id);
		if (idx === undefined) return;
		workingItems[idx] = { ...workingItems[idx]!, ...patch };
		cumulativePatches.set(id, mergePatch(cumulativePatches.get(id), patch));
	};

	for (const track of effectiveTracks) {
		if (!targetTrackIds.has(track.id)) continue;
		const trackClipIds = workingItems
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
			.sort((a, b) => a.from - b.from || a.id.localeCompare(b.id))
			.map((item) => item.id);

		if (lockedTrackIds.has(track.id)) {
			for (const id of trackClipIds) {
				const clip = workingItems[workingIndexById.get(id)!]!;
				skippedCuts.push({
					item_id: clip.id,
					frame: clip.from + clip.durationInFrames,
					reason: 'track is locked'
				});
			}
			continue;
		}

		for (let i = 0; i < trackClipIds.length - 1; i++) {
			const left = workingItems[workingIndexById.get(trackClipIds[i]!)!]!;
			const right = workingItems[workingIndexById.get(trackClipIds[i + 1]!)!]!;
			const cutFrame = left.from + left.durationInFrames;
			if (right.from !== cutFrame) continue;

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

			const leftLinked = getSynchronizedLinkedItems(workingItems, left.id);
			const rightLinked = getSynchronizedLinkedItems(workingItems, right.id);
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

			// Guard minimum clip duration: never shorter than max(0.2 s, half original length).
			const minLeft = minSafeDurationFrames(
				originalDurationById.get(left.id) ?? left.durationInFrames,
				fps
			);
			const minRight = minSafeDurationFrames(
				originalDurationById.get(right.id) ?? right.durationInFrames,
				fps
			);
			const nextLeftDur = beat - left.from;
			const nextRightDur = right.from + right.durationInFrames - beat;
			if (nextLeftDur < minLeft || nextRightDur < minRight) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'cut would make a clip shorter than the larger of 0.2s and half its length'
				});
				continue;
			}

			// Reuse the editor's authoritative rolling-trim planner (handles reverse, speed ramps,
			// multicam, linked audio, keyframes, and transition bounds).
			const plan = planRollingTrimGesture(
				left,
				right,
				delta,
				workingItems,
				fps,
				[],
				0,
				transitions
			);
			if (!plan) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'rolling trim is not available at this cut'
				});
				continue;
			}

			const plannedLeftDur = plan.leftPatch.durationInFrames ?? left.durationInFrames;
			const plannedRightFrom = plan.rightPatch.from ?? right.from;
			const plannedRightDur = plan.rightPatch.durationInFrames ?? right.durationInFrames;
			const actualDelta = left.from + plannedLeftDur - cutFrame;
			if (actualDelta !== delta || plannedRightFrom !== beat) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'source media or transition bounds prevented reaching the beat'
				});
				continue;
			}
			if (plannedLeftDur < minLeft || plannedRightDur < minRight) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'cut would make a clip shorter than the larger of 0.2s and half its length'
				});
				continue;
			}

			// Also verify linked companion patches keep safe duration and unlocked tracks.
			const linkedPatches = plan.linkedPatches ?? [];
			const linkedBlocked = linkedPatches.some(({ id, patch }) => {
				const comp = workingItems[workingIndexById.get(id)!];
				if (!comp) return false;
				if (lockedTrackIds.has(comp.trackId) || excluded.has(comp.id)) return true;
				const nextDur = patch.durationInFrames ?? comp.durationInFrames;
				const minComp = minSafeDurationFrames(
					originalDurationById.get(comp.id) ?? comp.durationInFrames,
					fps
				);
				return nextDur < minComp;
			});
			if (linkedBlocked) {
				skippedCuts.push({
					item_id: left.id,
					frame: cutFrame,
					reason: 'linked companion could not safely roll to the beat'
				});
				continue;
			}

			applyStepToWorking(left.id, plan.leftPatch);
			applyStepToWorking(right.id, plan.rightPatch);
			for (const linked of linkedPatches) {
				applyStepToWorking(linked.id, linked.patch);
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
	for (const [id, patch] of cumulativePatches) {
		plannedUpdates.push({ id, patch });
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
