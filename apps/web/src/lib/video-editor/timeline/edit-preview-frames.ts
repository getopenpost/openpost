/** Pure frame mapping for edit comparison previews. */

import type { EditPreviewState } from '../preview/edit-preview-store.svelte';
import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
import type { TimelineItem } from '../project/types';
import { getLinkedItems } from './utils/linked-items';

const VISUAL_TYPES = new Set<TimelineItem['type']>([
	'video',
	'image',
	'composition',
	'lottie',
	'text',
	'shape',
	'subtitle'
]);

function resolveVisualItem(items: TimelineItem[], anchorId?: string | null): TimelineItem | null {
	if (!anchorId) return null;
	const anchor = items.find((item) => item.id === anchorId);
	if (!anchor) return null;
	if (VISUAL_TYPES.has(anchor.type)) return anchor;
	const linked = getLinkedItems(items, anchorId);
	const visual = linked.find((item) => VISUAL_TYPES.has(item.type));
	return visual ?? null;
}

export interface EditPreviewPanel {
	item: TimelineItem | null;
	frame: number | null;
	label: 'IN' | 'OUT' | 'GAP';
	timecode: string | null;
}

function panel(
	item: TimelineItem | null,
	edge: 'IN' | 'OUT',
	fps: number,
	labelGap = false
): EditPreviewPanel {
	if (!item) return { item, frame: null, label: labelGap ? 'GAP' : edge, timecode: null };
	const frame = edge === 'IN' ? item.from : item.from + item.durationInFrames - 1;
	return { item, frame, label: edge, timecode: formatTimelinePreviewTimecode(frame, fps) };
}

function cutPanels(
	left: TimelineItem | null,
	right: TimelineItem | null,
	fps: number
): EditPreviewPanel[] {
	return [panel(left, 'OUT', fps, true), panel(right, 'IN', fps, true)];
}

function findNearestNext(items: TimelineItem[], anchor: TimelineItem): TimelineItem | null {
	let best: TimelineItem | null = null;
	let bestFrom = Number.POSITIVE_INFINITY;
	for (const candidate of items) {
		if (candidate.trackId !== anchor.trackId) continue;
		if (candidate.id === anchor.id) continue;
		if (candidate.from <= anchor.from) continue;
		if (candidate.from < bestFrom) {
			bestFrom = candidate.from;
			best = candidate;
		}
	}
	return best;
}

function findNearestPrev(items: TimelineItem[], anchor: TimelineItem): TimelineItem | null {
	let best: TimelineItem | null = null;
	let bestEnd = Number.NEGATIVE_INFINITY;
	for (const candidate of items) {
		if (candidate.trackId !== anchor.trackId) continue;
		if (candidate.id === anchor.id) continue;
		const end = candidate.from + candidate.durationInFrames;
		if (end > anchor.from) continue;
		if (end > bestEnd) {
			bestEnd = end;
			best = candidate;
		}
	}
	return best;
}

function buildRipplePanels(
	items: TimelineItem[],
	anchorId: string,
	handle: 'start' | 'end',
	fps: number
) {
	const anchor = items.find((item) => item.id === anchorId);
	const visual = resolveVisualItem(items, anchorId);
	if (!anchor || !visual) return cutPanels(null, null, fps);
	if (handle === 'end') {
		const next = findNearestNext(items, anchor);
		const adjacent = next?.from === anchor.from + anchor.durationInFrames;
		return cutPanels(visual, adjacent ? resolveVisualItem(items, next.id) : null, fps);
	}
	const prev = findNearestPrev(items, anchor);
	const adjacent = prev && prev.from + prev.durationInFrames === anchor.from;
	return cutPanels(adjacent ? resolveVisualItem(items, prev.id) : null, visual, fps);
}

function resolveBaselineVisual(
	baseline: Record<string, TimelineItem>,
	anchorId: string
): TimelineItem | null {
	const baselineItem = baseline[anchorId] ?? null;
	if (!baselineItem) return null;
	if (VISUAL_TYPES.has(baselineItem.type)) return baselineItem;
	const linked = Object.values(baseline).filter(
		(item) => item.linkedGroupId === baselineItem.linkedGroupId
	);
	return linked.find((item) => VISUAL_TYPES.has(item.type)) ?? null;
}

/** First two panels show the edit. Slip and slide also show the original edges. */
export function buildEditPreviewPanels(
	state: EditPreviewState,
	items: TimelineItem[],
	fps: number
): EditPreviewPanel[] {
	const { kind, anchorId, leftId, rightId, baseline } = state;
	if (kind === 'rolling') {
		if (!leftId || !rightId) return [];
		return cutPanels(resolveVisualItem(items, leftId), resolveVisualItem(items, rightId), fps);
	}
	if (!anchorId) return [];
	if (kind === 'ripple') return buildRipplePanels(items, anchorId, state.handle ?? 'end', fps);
	if (kind === 'slip') {
		const current = resolveVisualItem(items, anchorId);
		const original = resolveBaselineVisual(baseline, anchorId);
		return [
			panel(current, 'IN', fps),
			panel(current, 'OUT', fps),
			panel(original, 'IN', fps),
			panel(original, 'OUT', fps)
		];
	}
	return [
		panel(resolveVisualItem(items, leftId), 'OUT', fps),
		panel(resolveVisualItem(items, rightId), 'IN', fps),
		panel(leftId ? resolveBaselineVisual(baseline, leftId) : null, 'OUT', fps),
		panel(rightId ? resolveBaselineVisual(baseline, rightId) : null, 'IN', fps)
	];
}

export function createFittedVirtualItem(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number
): TimelineItem {
	const fittedTransform = {
		x: 0,
		y: 0,
		width: canvasWidth,
		height: canvasHeight,
		anchorX: canvasWidth / 2,
		anchorY: canvasHeight / 2,
		rotation: 0,
		opacity: 1
	};
	return {
		...item,
		transform: fittedTransform
	};
}
