import type { TimelineItem, TimelineItemKind, TimelineTrack } from '../project/types';
import { stackedMediaTracks } from './utils/track-groups';
import { DEFAULT_AUDIO_TRACK_HEIGHT, DEFAULT_VIDEO_TRACK_HEIGHT } from './track-resize';

export type TimelineOccupancyItem = Pick<
	TimelineItem,
	'id' | 'trackId' | 'from' | 'durationInFrames' | 'type'
>;

interface OccupancyIndex {
	byId: Map<string, TimelineOccupancyItem>;
	exclusiveByTrack: Map<string, TimelineOccupancyItem[]>;
}

const occupancyIndexCache = new WeakMap<readonly TimelineOccupancyItem[], OccupancyIndex>();

function getOccupancyIndex(items: readonly TimelineOccupancyItem[]): OccupancyIndex {
	let cached = occupancyIndexCache.get(items);
	if (cached) return cached;
	const byId = new Map<string, TimelineOccupancyItem>();
	const exclusiveByTrack = new Map<string, TimelineOccupancyItem[]>();
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		byId.set(item.id, item);
		if (!exclusivelyOccupiesTrack(item)) continue;
		const list = exclusiveByTrack.get(item.trackId);
		if (list) list.push(item);
		else exclusiveByTrack.set(item.trackId, [item]);
	}
	for (const list of exclusiveByTrack.values()) {
		list.sort((left, right) => left.from - right.from);
	}
	cached = { byId, exclusiveByTrack };
	occupancyIndexCache.set(items, cached);
	return cached;
}

/** Audio mixes, adjustments stack, and transform controllers do not exclusively occupy a track. */
export function exclusivelyOccupiesTrack(item: Pick<TimelineOccupancyItem, 'type'>): boolean {
	return item.type !== 'audio' && item.type !== 'adjustment' && item.type !== 'controller';
}

export function timelineRangesOverlap(
	left: Pick<TimelineOccupancyItem, 'from' | 'durationInFrames'>,
	right: Pick<TimelineOccupancyItem, 'from' | 'durationInFrames'>
): boolean {
	return (
		left.from < right.from + right.durationInFrames &&
		left.from + left.durationInFrames > right.from
	);
}

export function trackRangeIsOpen(
	items: readonly TimelineOccupancyItem[],
	trackId: string,
	from: number,
	durationInFrames: number,
	itemType: TimelineItemKind,
	ignoredItemIds: ReadonlySet<string> = new Set()
): boolean {
	const candidate = { from, durationInFrames, type: itemType };
	if (!exclusivelyOccupiesTrack(candidate)) return true;
	return items.every(
		(item) =>
			item.trackId !== trackId ||
			ignoredItemIds.has(item.id) ||
			!exclusivelyOccupiesTrack(item) ||
			!timelineRangesOverlap(candidate, item)
	);
}

export interface OpenTrackPlan {
	track: TimelineTrack;
	created: boolean;
}

/**
 * The one placement rule for clicks, drags, source edits, paste and agent
 * inserts: start on the targeted track (or V1, the bottom visual track, and
 * A1, the top audio track) and stack outward only while the range is
 * occupied, visual upward and audio downward. When every candidate is taken,
 * describe a new track beyond the outermost one. `stacking: 'top'` keeps
 * titles and captions above every occupied visual layer; `stacking: 'bottom'`
 * keeps backgrounds below them.
 */
export function planOpenTrackForRange(options: {
	tracks: readonly TimelineTrack[];
	items: readonly TimelineOccupancyItem[];
	kind: 'video' | 'audio';
	itemType: TimelineItemKind;
	from: number;
	durationInFrames: number;
	label: string;
	preferredTrackId?: string;
	ignoredItemIds?: ReadonlySet<string>;
	stacking?: 'top' | 'bottom';
	createId: () => string;
}): OpenTrackPlan {
	const ignoredItemIds = options.ignoredItemIds ?? new Set<string>();
	const sameKind = stackedMediaTracks(options.tracks).filter(
		(track) => (track.kind === 'audio') === (options.kind === 'audio')
	);
	// Outward order: visual tracks from V1 upward, audio tracks from A1 downward.
	const outward = options.kind === 'audio' ? sameKind : sameKind.toReversed();
	const preferredIndex = options.preferredTrackId
		? outward.findIndex((track) => track.id === options.preferredTrackId)
		: -1;
	const startIndex =
		options.stacking === 'top' && options.kind === 'video' && preferredIndex < 0
			? 0
			: Math.max(0, preferredIndex);
	const candidates = outward
		.slice(startIndex)
		.filter(
			(track) => !track.locked && (track.visible !== false || track.id === options.preferredTrackId)
		);
	const preferred = preferredIndex >= 0 ? outward[preferredIndex] : undefined;
	const occupiedOrders =
		options.stacking && options.kind === 'video'
			? options.tracks
					.filter(
						(track) =>
							track.kind === 'video' &&
							track.visible &&
							options.items.some(
								(item) =>
									item.trackId === track.id &&
									!ignoredItemIds.has(item.id) &&
									exclusivelyOccupiesTrack(item) &&
									timelineRangesOverlap(options, item)
							)
					)
					.map((track) => track.order)
			: [];
	// Audio may overlap on a track, but placement prefers a free audio range.
	const rangeIsFree = (trackId: string) =>
		options.itemType === 'audio'
			? options.items.every(
					(item) =>
						item.trackId !== trackId ||
						ignoredItemIds.has(item.id) ||
						item.type !== 'audio' ||
						!timelineRangesOverlap(options, item)
				)
			: trackRangeIsOpen(
					options.items,
					trackId,
					options.from,
					options.durationInFrames,
					options.itemType,
					ignoredItemIds
				);
	const open = candidates.find(
		(track) =>
			(track.id === preferred?.id ||
				occupiedOrders.length === 0 ||
				(options.stacking === 'top'
					? track.order < Math.min(...occupiedOrders)
					: track.order > Math.max(...occupiedOrders))) &&
			rangeIsFree(track.id)
	);
	if (open) return { track: open, created: false };

	const orders = options.tracks.map((track) => track.order);
	return {
		created: true,
		track: {
			id: options.createId(),
			name: options.label,
			kind: options.kind,
			height: options.kind === 'video' ? DEFAULT_VIDEO_TRACK_HEIGHT : DEFAULT_AUDIO_TRACK_HEIGHT,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order:
				options.kind === 'video' && options.stacking !== 'bottom'
					? (orders.length > 0 ? Math.min(...orders) : 0) - 1
					: (orders.length > 0 ? Math.max(...orders) : -1) + 1
		}
	};
}

/**
 * Clamp one shared move delta against static items on every participant track.
 * Items that already overlap are ignored so old projects can move those clips apart.
 */
export function clampMoveDeltaToTrackGaps(
	items: readonly TimelineOccupancyItem[],
	participantIds: ReadonlySet<string>,
	requestedDelta: number
): number {
	const index = getOccupancyIndex(items);
	const participants: TimelineOccupancyItem[] = [];
	const touchedTrackIds = new Set<string>();
	let delta = requestedDelta;
	for (const id of participantIds) {
		const participant = index.byId.get(id);
		if (!participant) continue;
		participants.push(participant);
		delta = Math.max(delta, -participant.from);
		if (exclusivelyOccupiesTrack(participant)) touchedTrackIds.add(participant.trackId);
	}
	if (delta === 0 || touchedTrackIds.size === 0) return delta;
	const forward = delta > 0;
	const boundariesByTrack = new Map<string, number[]>();
	for (const trackId of touchedTrackIds) {
		const trackItems = index.exclusiveByTrack.get(trackId);
		if (!trackItems) continue;
		const boundaries: number[] = [];
		for (let i = 0; i < trackItems.length; i++) {
			const other = trackItems[i]!;
			if (participantIds.has(other.id)) continue;
			const boundary = forward ? other.from : other.from + other.durationInFrames;
			if (!Number.isNaN(boundary)) boundaries.push(boundary);
		}
		if (!forward) boundaries.sort((left, right) => left - right);
		boundariesByTrack.set(trackId, boundaries);
	}

	for (const participant of participants) {
		if (!exclusivelyOccupiesTrack(participant)) continue;
		const boundaries = boundariesByTrack.get(participant.trackId);
		if (!boundaries || boundaries.length === 0) continue;
		const edge = forward ? participant.from + participant.durationInFrames : participant.from;
		if (Number.isNaN(edge)) continue;
		const pos = forward
			? firstBoundaryAtOrAfter(boundaries, edge)
			: firstBoundaryAfter(boundaries, edge) - 1;
		const boundary = boundaries[pos];
		if (boundary === undefined) continue;
		delta = forward ? Math.min(delta, boundary - edge) : Math.max(delta, boundary - edge);
		if (delta === 0) return delta;
	}

	return delta;
}

function firstBoundaryAtOrAfter(boundaries: readonly number[], frame: number): number {
	let start = 0;
	let end = boundaries.length;
	while (start < end) {
		const middle = (start + end) >>> 1;
		if (boundaries[middle]! < frame) start = middle + 1;
		else end = middle;
	}
	return start;
}

function firstBoundaryAfter(boundaries: readonly number[], frame: number): number {
	let start = 0;
	let end = boundaries.length;
	while (start < end) {
		const middle = (start + end) >>> 1;
		if (boundaries[middle]! <= frame) start = middle + 1;
		else end = middle;
	}
	return start;
}

/** Find one forward shift that keeps a planned group clear of every existing item. */
export function findForwardOpenTrackShift(
	plannedItems: readonly TimelineOccupancyItem[],
	existingItems: readonly TimelineOccupancyItem[]
): number | null {
	for (let index = 0; index < plannedItems.length; index += 1) {
		const left = plannedItems[index]!;
		for (const right of plannedItems.slice(index + 1)) {
			if (
				exclusivelyOccupiesTrack(left) &&
				exclusivelyOccupiesTrack(right) &&
				left.trackId === right.trackId &&
				timelineRangesOverlap(left, right)
			) {
				return null;
			}
		}
	}

	let shift = 0;
	while (true) {
		let nextShift = shift;
		for (const planned of plannedItems) {
			if (!exclusivelyOccupiesTrack(planned)) continue;
			const candidate = { ...planned, from: planned.from + shift };
			for (const existing of existingItems) {
				if (
					!exclusivelyOccupiesTrack(existing) ||
					candidate.trackId !== existing.trackId ||
					!timelineRangesOverlap(candidate, existing)
				) {
					continue;
				}
				nextShift = Math.max(nextShift, existing.from + existing.durationInFrames - planned.from);
			}
		}
		if (nextShift === shift) return shift;
		shift = nextShift;
	}
}

export interface TimelineOccupancyUpdate {
	id: string;
	patch: Partial<Pick<TimelineOccupancyItem, 'trackId' | 'from' | 'durationInFrames' | 'type'>>;
}

/** Reject only new exclusive-track collisions, leaving pre-existing overlap relationships intact. */
export function updatesIntroduceExclusiveTrackOverlap(
	items: readonly TimelineOccupancyItem[],
	updates: readonly TimelineOccupancyUpdate[]
): boolean {
	if (updates.length === 0) return false;
	const index = getOccupancyIndex(items);
	const originalById = index.byId;
	const patchById = new Map<string, TimelineOccupancyUpdate['patch']>();
	const plannedUpdated: TimelineOccupancyItem[] = [];
	const touchedTrackIds = new Set<string>();
	for (let i = 0; i < updates.length; i++) {
		const update = updates[i]!;
		const original = originalById.get(update.id);
		if (!original) continue;
		patchById.set(update.id, update.patch);
		const planned: TimelineOccupancyItem = { ...original, ...update.patch };
		if (
			exclusivelyOccupiesTrack(planned) &&
			!Number.isNaN(planned.from) &&
			!Number.isNaN(planned.from + planned.durationInFrames)
		) {
			plannedUpdated.push(planned);
			touchedTrackIds.add(planned.trackId);
		}
	}
	if (plannedUpdated.length === 0) return false;

	// Build sorted planned lists only for the tracks actually receiving updated exclusive items.
	const tracks = new Map<string, { items: TimelineOccupancyItem[]; maximumEnds: number[] }>();
	for (const trackId of touchedTrackIds) {
		const list: TimelineOccupancyItem[] = [];
		const baseItems = index.exclusiveByTrack.get(trackId);
		if (baseItems) {
			for (let i = 0; i < baseItems.length; i++) {
				const item = baseItems[i]!;
				if (!patchById.has(item.id)) list.push(item);
			}
		}
		for (let i = 0; i < plannedUpdated.length; i++) {
			const planned = plannedUpdated[i]!;
			if (planned.trackId === trackId) list.push(planned);
		}
		list.sort((left, right) => left.from - right.from);
		let maximumEnd = -Infinity;
		const maximumEnds = new Array<number>(list.length);
		for (let i = 0; i < list.length; i++) {
			const item = list[i]!;
			maximumEnd = Math.max(maximumEnd, item.from + item.durationInFrames);
			maximumEnds[i] = maximumEnd;
		}
		tracks.set(trackId, { items: list, maximumEnds });
	}

	for (let p = 0; p < plannedUpdated.length; p++) {
		const planned = plannedUpdated[p]!;
		const track = tracks.get(planned.trackId);
		if (!track) continue;
		const first = firstBoundaryAfter(track.maximumEnds, planned.from);
		const end = planned.from + planned.durationInFrames;
		for (let i = first; i < track.items.length && track.items[i]!.from < end; i++) {
			const other = track.items[i]!;
			if (planned.id === other.id || !timelineRangesOverlap(planned, other)) {
				continue;
			}

			const original = originalById.get(planned.id)!;
			const originalOther = originalById.get(other.id)!;
			const alreadyOverlapped =
				exclusivelyOccupiesTrack(original) &&
				exclusivelyOccupiesTrack(originalOther) &&
				original.trackId === originalOther.trackId &&
				timelineRangesOverlap(original, originalOther);
			if (!alreadyOverlapped) return true;
		}
	}

	return false;
}
