/**
 * Linked-group helpers: items joined via `linkedGroupId` (e.g. a video clip
 * with its audio companion) edit as one.
 *
 * Ported from FreeCut (MIT) — utils/linked-items.ts — trimmed to the v1
 * surface: group membership only. FreeCut's legacy auto-link fallback (matching
 * video/audio pairs by originId+mediaId+position for projects that predate
 * `linkedGroupId`) is dropped because OpenPost has no legacy projects; the
 * attached-caption expansion is dropped because captions live on subtitle
 * items in v1 rather than text items bound to clips.
 */

import type { TimelineItem } from '../../project/types';
import { getSourceProperties } from './source-calculations';

interface LinkedIndex {
	byId: Map<string, TimelineItem>;
	byGroup: Map<string, TimelineItem[]>;
}

const linkedIndexCache = new WeakMap<readonly TimelineItem[], LinkedIndex>();

function getLinkedIndex(items: readonly TimelineItem[]): LinkedIndex {
	let cached = linkedIndexCache.get(items);
	if (cached) return cached;
	const byId = new Map<string, TimelineItem>();
	const byGroup = new Map<string, TimelineItem[]>();
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		if (!byId.has(item.id)) byId.set(item.id, item);
		if (!item.linkedGroupId) continue;
		const group = byGroup.get(item.linkedGroupId);
		if (group) group.push(item);
		else byGroup.set(item.linkedGroupId, [item]);
	}
	cached = { byId, byGroup };
	linkedIndexCache.set(items, cached);
	return cached;
}

export function getLinkedItems(items: readonly TimelineItem[], itemId: string): TimelineItem[] {
	const index = getLinkedIndex(items);
	const anchor = index.byId.get(itemId);
	if (!anchor) return [];
	if (!anchor.linkedGroupId) return [anchor];
	return index.byGroup.get(anchor.linkedGroupId) ?? [anchor];
}

function linkedItemsLookup(items: TimelineItem[], _selectionSize: number) {
	const index = getLinkedIndex(items);
	return (itemId: string): TimelineItem[] => {
		const anchor = index.byId.get(itemId);
		if (!anchor) return [];
		return anchor.linkedGroupId ? (index.byGroup.get(anchor.linkedGroupId) ?? []) : [anchor];
	};
}

export function getLinkedItemIds(items: TimelineItem[], itemId: string): string[] {
	return getLinkedItems(items, itemId).map((item) => item.id);
}

interface SyncFrameInterval {
	min: number;
	max: number;
	center: number;
}

/**
 * Map the first visible source frame back to the timeline origin that would
 * keep a linked clip in sync. The half-frame interval avoids false badges when
 * two source frame rates round the same edit to adjacent fractional frames.
 *
 * Ported from FreeCut (MIT) - timeline/utils/linked-items.ts.
 */
function linkedSyncAnchorInterval(item: TimelineItem, timelineFps: number): SyncFrameInterval {
	const { sourceStart, sourceFps, speed } = getSourceProperties(item);
	const effectiveSourceFps = sourceFps && sourceFps > 0 ? sourceFps : timelineFps;
	const effectiveSpeed = speed > 0 ? speed : 1;
	const lowerSourceFrame = Math.max(0, sourceStart - 0.5);
	const upperSourceFrame = sourceStart + 0.5;
	const lowerTimelineOffset =
		((lowerSourceFrame / effectiveSourceFps) * timelineFps) / effectiveSpeed;
	const upperTimelineOffset =
		((upperSourceFrame / effectiveSourceFps) * timelineFps) / effectiveSpeed;
	const centerTimelineOffset = ((sourceStart / effectiveSourceFps) * timelineFps) / effectiveSpeed;

	return {
		min: item.from - upperTimelineOffset,
		max: item.from - lowerTimelineOffset,
		center: item.from - centerTimelineOffset
	};
}

function linkedSyncOffsetBetween(
	anchor: TimelineItem,
	companion: TimelineItem,
	timelineFps: number
): number {
	const anchorInterval = linkedSyncAnchorInterval(anchor, timelineFps);
	const companionInterval = linkedSyncAnchorInterval(companion, timelineFps);
	const overlap =
		Math.min(anchorInterval.max, companionInterval.max) -
		Math.max(anchorInterval.min, companionInterval.min);
	return overlap > 1e-6 ? 0 : anchorInterval.center - companionInterval.center;
}

function linkedSyncCandidates(items: TimelineItem[], anchor: TimelineItem): TimelineItem[] {
	const targetTypes =
		anchor.type === 'audio'
			? new Set<TimelineItem['type']>(['video', 'composition'])
			: new Set<TimelineItem['type']>(['audio']);
	return getLinkedItems(items, anchor.id).filter(
		(item) => item.id !== anchor.id && targetTypes.has(item.type)
	);
}

/**
 * Return the signed timeline-frame drift for the best linked A/V companion.
 * `null` means the item has no matching companion or remains frame-aligned.
 */
export function getLinkedSyncOffsetFrames(
	items: TimelineItem[],
	itemId: string,
	timelineFps: number
): number | null {
	const anchor = items.find((item) => item.id === itemId);
	if (!anchor) return null;
	return rankedLinkedSyncOffset(anchor, linkedSyncCandidates(items, anchor), timelineFps);
}

/**
 * `getLinkedSyncOffsetFrames` for every linked video, audio and compound
 * clip, grouping once instead of scanning all items per clip. Items without
 * drift are absent.
 */
export function getLinkedSyncOffsetsById(
	items: TimelineItem[],
	timelineFps: number
): Map<string, number> {
	const byGroup = new Map<string, TimelineItem[]>();
	for (const item of items) {
		if (!item.linkedGroupId) continue;
		const group = byGroup.get(item.linkedGroupId);
		if (group) group.push(item);
		else byGroup.set(item.linkedGroupId, [item]);
	}
	const offsets = new Map<string, number>();
	for (const group of byGroup.values()) {
		if (group.length < 2) continue;
		for (const anchor of group) {
			if (anchor.type !== 'video' && anchor.type !== 'audio' && anchor.type !== 'composition')
				continue;
			const targetTypes = anchor.type === 'audio' ? ['video', 'composition'] : ['audio'];
			const candidates = group.filter(
				(item) => item.id !== anchor.id && targetTypes.includes(item.type)
			);
			const offset = rankedLinkedSyncOffset(anchor, candidates, timelineFps);
			if (offset !== null) offsets.set(anchor.id, offset);
		}
	}
	return offsets;
}

function rankedLinkedSyncOffset(
	anchor: TimelineItem,
	candidates: TimelineItem[],
	timelineFps: number
): number | null {
	const safeTimelineFps = Number.isFinite(timelineFps) && timelineFps > 0 ? timelineFps : 30;
	if (candidates.length === 0) return null;

	const ranked = candidates
		.map((companion) => {
			const exactOffset = linkedSyncOffsetBetween(anchor, companion, safeTimelineFps);
			return {
				companion,
				exactOffset,
				roundedOffset: Math.round(exactOffset),
				sameVisibleWindow:
					companion.from === anchor.from &&
					companion.durationInFrames === anchor.durationInFrames &&
					(companion.speed ?? 1) === (anchor.speed ?? 1),
				sameSourceBounds:
					(companion.sourceStart ?? null) === (anchor.sourceStart ?? null) &&
					(companion.sourceEnd ?? null) === (anchor.sourceEnd ?? null),
				sameMediaSource: companion.mediaId !== undefined && companion.mediaId === anchor.mediaId
			};
		})
		.sort((left, right) => {
			const magnitudeDelta = Math.abs(left.exactOffset) - Math.abs(right.exactOffset);
			if (magnitudeDelta !== 0) return magnitudeDelta;
			if (left.sameVisibleWindow !== right.sameVisibleWindow)
				return left.sameVisibleWindow ? -1 : 1;
			if (left.sameSourceBounds !== right.sameSourceBounds) return left.sameSourceBounds ? -1 : 1;
			if (left.sameMediaSource !== right.sameMediaSource) return left.sameMediaSource ? -1 : 1;
			return left.companion.id.localeCompare(right.companion.id);
		});

	const offset = ranked[0]?.roundedOffset ?? 0;
	return offset === 0 ? null : offset;
}

/**
 * Return only linked clips that still share one editable media window.
 *
 * A user can unlink clips by editing one side until it diverges. Keeping the
 * synchronization check here prevents later trim, slip, slide, and rate edits
 * from overwriting that intentional offset.
 *
 * Ported from FreeCut (MIT) - timeline/utils/linked-items.ts.
 */
export function getSynchronizedLinkedItems(items: TimelineItem[], itemId: string): TimelineItem[] {
	return synchronizedLinkedItems(getLinkedItems(items, itemId), itemId);
}

function synchronizedLinkedItems(linkedItems: TimelineItem[], itemId: string): TimelineItem[] {
	const anchor = linkedItems.find((item) => item.id === itemId);
	if (!anchor) return [];

	return linkedItems.filter(
		(item) =>
			item.id === anchor.id ||
			(item.from === anchor.from &&
				item.durationInFrames === anchor.durationInFrames &&
				(item.sourceStart ?? null) === (anchor.sourceStart ?? null) &&
				(item.sourceEnd ?? null) === (anchor.sourceEnd ?? null) &&
				(item.speed ?? 1) === (anchor.speed ?? 1) &&
				item.isReversed === anchor.isReversed)
	);
}

/** Expand synchronized companions once per selection, preserving authored item order. */
export function getSynchronizedLinkedSelection(
	items: TimelineItem[],
	itemIds: string[]
): TimelineItem[] {
	const lookup = linkedItemsLookup(items, itemIds.length);
	const participants = new Map<string, TimelineItem>();
	for (const itemId of itemIds) {
		for (const item of synchronizedLinkedItems(lookup(itemId), itemId)) {
			participants.set(item.id, item);
		}
	}
	return [...participants.values()];
}

/** Find synchronized partners for both sides of one cut on the same companion track. */
export function getSynchronizedLinkedCounterpartPair(
	items: TimelineItem[],
	leftId: string,
	rightId: string
): { leftCounterpart: TimelineItem; rightCounterpart: TimelineItem } | null {
	const leftCounterparts = getSynchronizedLinkedItems(items, leftId).filter(
		(item) => item.id !== leftId
	);
	const rightCounterparts = getSynchronizedLinkedItems(items, rightId).filter(
		(item) => item.id !== rightId
	);

	for (const leftCounterpart of leftCounterparts) {
		const rightCounterpart = rightCounterparts.find(
			(item) => item.trackId === leftCounterpart.trackId && item.type === leftCounterpart.type
		);
		if (rightCounterpart) return { leftCounterpart, rightCounterpart };
	}
	return null;
}

export function expandSelectionWithLinkedItems(items: TimelineItem[], itemIds: string[]): string[] {
	const expandedIds = new Set<string>();
	const lookup = linkedItemsLookup(items, itemIds.length);
	for (const itemId of itemIds) {
		for (const linked of lookup(itemId)) {
			expandedIds.add(linked.id);
		}
	}
	return Array.from(expandedIds);
}

/**
 * A selection can be linked when it spans at least two items that are not all
 * already part of a single shared linked group.
 */
export function canLinkSelection(items: TimelineItem[], itemIds: string[]): boolean {
	const uniqueIds = Array.from(new Set(itemIds));
	if (uniqueIds.length < 2) return false;
	const existingIds = new Set(items.map((item) => item.id));
	const uniqueSelectedIds = uniqueIds.filter((id) => existingIds.has(id));
	if (uniqueSelectedIds.length < 2) return false;

	const expandedIds = expandSelectionWithLinkedItems(items, uniqueSelectedIds);
	if (expandedIds.length < 2) return false;

	const firstExpandedId = expandedIds[0];
	if (!firstExpandedId) return false;

	const existingLinkedIds = new Set(getLinkedItemIds(items, firstExpandedId));
	return (
		existingLinkedIds.size !== expandedIds.length ||
		expandedIds.some((id) => !existingLinkedIds.has(id))
	);
}
