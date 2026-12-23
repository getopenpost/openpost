/**
 * Pure timeline snapping rules shared by move, trim, and later edit tools.
 *
 * Ported from FreeCut (MIT) timeline-snap-utils.ts and use-snap-calculator.ts,
 * adapted to OpenPost frame-native coordinates and transition model.
 */

import type {
	TimelineItem,
	TimelineMarker,
	TimelineTrack,
	TimelineTransition
} from '../project/types';
import { resolveTransitionWindow } from './transition-planner';
import { effectiveMediaTracks } from './utils/track-groups';

const BASE_SNAP_THRESHOLD_PIXELS = 8;
const MAX_SNAP_THRESHOLD_PIXELS = 12;
const MAX_SNAP_THRESHOLD_FRAMES = 120;

export type SnapTargetType =
	| 'grid'
	| 'item-start'
	| 'item-end'
	| 'playhead'
	| 'marker'
	| 'keyframe';

export interface SnapTarget {
	frame: number;
	type: SnapTargetType;
	itemId?: string;
	/** The outgoing clip, for the target in the middle of a transition. */
	fromItemId?: string;
	markerId?: string;
}

export interface SnapResult {
	snappedFrame: number;
	snapTarget: SnapTarget | null;
	didSnap: boolean;
}

const sortedSnapTargets = new WeakSet<SnapTarget[]>();

export function sortSnapTargets(targets: SnapTarget[]): SnapTarget[] {
	targets.sort((left, right) => left.frame - right.frame);
	sortedSnapTargets.add(targets);
	return targets;
}

export function calculateAdaptiveSnapThreshold(
	zoomLevel: number,
	pixelsPerFrame: number,
	baseThresholdPixels = BASE_SNAP_THRESHOLD_PIXELS
): number {
	const safeZoom = Math.max(0.01, zoomLevel);
	const safePixelsPerFrame = Math.max(0.001, pixelsPerFrame);
	const thresholdPixels = Math.min(
		baseThresholdPixels / Math.sqrt(safeZoom),
		MAX_SNAP_THRESHOLD_PIXELS
	);
	return Math.min(
		MAX_SNAP_THRESHOLD_FRAMES,
		Math.max(1, Math.ceil(thresholdPixels / safePixelsPerFrame))
	);
}

let cachedGridKey = '';
let cachedGridTargets: SnapTarget[] = [];

function getGridSnapTargets(
	durationInFrames: number,
	fps: number,
	zoomLevel: number
): SnapTarget[] {
	const intervalSeconds = zoomLevel > 2 ? 1 : zoomLevel > 0.5 ? 5 : 10;
	const intervalFrames = Math.max(1, Math.round(intervalSeconds * fps));
	const key = `${durationInFrames}:${intervalFrames}`;
	if (key === cachedGridKey) return cachedGridTargets;
	const points: SnapTarget[] = [];
	for (let frame = 0; frame <= durationInFrames; frame += intervalFrames) {
		points.push({ frame, type: 'grid' });
	}
	cachedGridKey = key;
	cachedGridTargets = points;
	return points;
}

function targetPriority(target: SnapTarget): number {
	switch (target.type) {
		case 'keyframe':
			return 5;
		case 'item-start':
		case 'item-end':
			return 4;
		case 'marker':
			return 3;
		case 'playhead':
			return 2;
		default:
			return 1;
	}
}

export function findNearestSnapTarget(
	targetFrame: number,
	snapTargets: SnapTarget[],
	thresholdFrames: number
): SnapTarget | null {
	let nearest: SnapTarget | null = null;
	let nearestDistance = thresholdFrames;
	let startIndex = 0;
	let endIndex = snapTargets.length;
	if (sortedSnapTargets.has(snapTargets)) {
		const minimumFrame = targetFrame - thresholdFrames;
		const maximumFrame = targetFrame + thresholdFrames;
		let low = 0;
		let high = snapTargets.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (snapTargets[middle]!.frame <= minimumFrame) low = middle + 1;
			else high = middle;
		}
		startIndex = low;
		low = startIndex;
		high = snapTargets.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (snapTargets[middle]!.frame < maximumFrame) low = middle + 1;
			else high = middle;
		}
		endIndex = low;
	}
	for (let index = startIndex; index < endIndex; index++) {
		const target = snapTargets[index]!;
		const distance = Math.abs(targetFrame - target.frame);
		if (
			distance < nearestDistance ||
			(distance === nearestDistance && nearest && targetPriority(target) > targetPriority(nearest))
		) {
			nearest = target;
			nearestDistance = distance;
		}
	}
	return nearest;
}

export function calculateMoveSnap(
	targetStartFrame: number,
	itemDurationInFrames: number,
	snapTargets: SnapTarget[],
	thresholdFrames: number
): SnapResult {
	const targetEndFrame = targetStartFrame + itemDurationInFrames;
	const nearestStart = findNearestSnapTarget(targetStartFrame, snapTargets, thresholdFrames);
	const nearestEnd = findNearestSnapTarget(targetEndFrame, snapTargets, thresholdFrames);
	const startDistance = nearestStart ? Math.abs(targetStartFrame - nearestStart.frame) : Infinity;
	const endDistance = nearestEnd ? Math.abs(targetEndFrame - nearestEnd.frame) : Infinity;

	if (startDistance < endDistance && nearestStart) {
		return {
			snappedFrame: nearestStart.frame,
			snapTarget: nearestStart,
			didSnap: true
		};
	}
	if (nearestEnd) {
		return {
			snappedFrame: nearestEnd.frame - itemDurationInFrames,
			snapTarget: nearestEnd,
			didSnap: true
		};
	}
	return { snappedFrame: targetStartFrame, snapTarget: null, didSnap: false };
}

export function calculateEdgeSnap(
	targetFrame: number,
	snapTargets: SnapTarget[],
	thresholdFrames: number
): SnapResult {
	const target = findNearestSnapTarget(targetFrame, snapTargets, thresholdFrames);
	return target
		? { snappedFrame: target.frame, snapTarget: target, didSnap: true }
		: { snappedFrame: targetFrame, snapTarget: null, didSnap: false };
}

interface ItemSnapTargetOptions {
	items: TimelineItem[];
	tracks: TimelineTrack[];
	transitions: TimelineTransition[];
	excludeItemIds?: string[];
	itemById?: ReadonlyMap<string, TimelineItem>;
}

function buildItemSnapTargets(options: ItemSnapTargetOptions): SnapTarget[] {
	const excluded = new Set(options.excludeItemIds ?? []);
	const visibleTrackIds = new Set(
		effectiveMediaTracks(options.tracks)
			.filter((track) => track.visible !== false)
			.map((track) => track.id)
	);
	const itemById = options.itemById ?? new Map(options.items.map((item) => [item.id, item]));
	const suppressEnd = new Set<string>();
	const suppressStart = new Set<string>();
	const targets: SnapTarget[] = [];

	for (const transition of options.transitions) {
		suppressEnd.add(transition.fromItemId);
		suppressStart.add(transition.toItemId);
		const from = itemById.get(transition.fromItemId);
		const to = itemById.get(transition.toItemId);
		if (
			from &&
			to &&
			visibleTrackIds.has(from.trackId) &&
			visibleTrackIds.has(to.trackId) &&
			!excluded.has(from.id) &&
			!excluded.has(to.id)
		) {
			const window = resolveTransitionWindow(transition, from, to);
			if (!window) continue;
			targets.push({
				frame: window.startFrame + Math.floor(window.durationInFrames / 2),
				type: 'item-start',
				itemId: to.id,
				fromItemId: from.id
			});
		}
	}

	for (const item of options.items) {
		if (!visibleTrackIds.has(item.trackId) || excluded.has(item.id)) continue;
		if (!suppressStart.has(item.id)) {
			targets.push({ frame: item.from, type: 'item-start', itemId: item.id });
		}
		if (!suppressEnd.has(item.id)) {
			targets.push({
				frame: item.from + item.durationInFrames,
				type: 'item-end',
				itemId: item.id
			});
		}
	}
	return targets;
}

export interface TimelineNavigationSnapPointOptions extends ItemSnapTargetOptions {
	markers: TimelineMarker[];
}

export function timelineNavigationSnapPoints(
	options: TimelineNavigationSnapPointOptions
): number[] {
	const points = new Set(buildItemSnapTargets(options).map((target) => target.frame));
	for (const marker of options.markers) points.add(marker.frame);
	return [...points].toSorted((left, right) => left - right);
}

interface BuildSnapTargetsOptions extends TimelineNavigationSnapPointOptions {
	currentFrame: number;
	durationInFrames: number;
	fps: number;
	zoomLevel: number;
}

interface CachedBaseSnapTargets {
	tracks: TimelineTrack[];
	transitions: TimelineTransition[];
	markers: TimelineMarker[];
	targets: SnapTarget[];
}

const baseSnapTargetCache = new WeakMap<TimelineItem[], CachedBaseSnapTargets>();

function getSortedBaseSnapTargets(options: TimelineNavigationSnapPointOptions): SnapTarget[] {
	const cached = baseSnapTargetCache.get(options.items);
	if (
		cached &&
		cached.tracks === options.tracks &&
		cached.transitions === options.transitions &&
		cached.markers === options.markers
	) {
		return cached.targets;
	}
	const targets = buildItemSnapTargets({
		items: options.items,
		tracks: options.tracks,
		transitions: options.transitions,
		itemById: options.itemById
	});
	for (let i = 0; i < options.markers.length; i++) {
		const marker = options.markers[i]!;
		targets.push({ frame: marker.frame, type: 'marker', markerId: marker.id });
	}
	targets.sort((left, right) => left.frame - right.frame);
	baseSnapTargetCache.set(options.items, {
		tracks: options.tracks,
		transitions: options.transitions,
		markers: options.markers,
		targets
	});
	return targets;
}

function isExcludedTarget(target: SnapTarget, excluded: ReadonlySet<string>): boolean {
	return (
		(target.itemId !== undefined && excluded.has(target.itemId)) ||
		(target.fromItemId !== undefined && excluded.has(target.fromItemId))
	);
}

export function buildSnapTargets(options: BuildSnapTargetsOptions): SnapTarget[] {
	const excluded =
		options.excludeItemIds && options.excludeItemIds.length > 0
			? new Set(options.excludeItemIds)
			: null;
	const base = getSortedBaseSnapTargets(options);
	const gridTargets = getGridSnapTargets(options.durationInFrames, options.fps, options.zoomLevel);
	// Merge already-sorted base targets, sorted grid points, and playhead in O(N).
	const targets: SnapTarget[] = [];
	const playheadFrame = options.currentFrame;
	let playheadInserted = false;
	let bi = 0;
	let gi = 0;

	const emitPlayheadBefore = (frame: number) => {
		if (!playheadInserted && playheadFrame <= frame) {
			targets.push({ frame: playheadFrame, type: 'playhead' });
			playheadInserted = true;
		}
	};

	while (bi < base.length || gi < gridTargets.length) {
		while (bi < base.length && excluded && isExcludedTarget(base[bi]!, excluded)) bi++;
		if (
			bi < base.length &&
			(gi >= gridTargets.length || base[bi]!.frame <= gridTargets[gi]!.frame)
		) {
			const next = base[bi++]!;
			emitPlayheadBefore(next.frame);
			targets.push(next);
		} else if (gi < gridTargets.length) {
			const next = gridTargets[gi++]!;
			emitPlayheadBefore(next.frame);
			targets.push(next);
		}
	}
	if (!playheadInserted) {
		targets.push({ frame: playheadFrame, type: 'playhead' });
	}
	sortedSnapTargets.add(targets);
	return targets;
}
