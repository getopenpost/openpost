/**
 * Speeds up dead-time stretches of a screen recording in one undo step using the
 * `clip.speed` ripple engine, and optionally places a small corner speed sign
 * so preview and export show the exact same indicator.
 */

import type { TimelineItem } from '../../project/types.ts';
import { formatSpeedSign } from '../../demo/dead-time.ts';
import { sequenceStore } from '../../sequences/sequence-store.svelte.ts';
import { commandHistory } from '../commands/command-store.svelte.ts';
import { timelineStore } from '../stores/timeline-store.svelte.ts';
import { expandSelectionWithLinkedItems } from '../utils/linked-items.ts';
import { sourceSecondsToTimelineFrame } from '../utils/media-item-frames.ts';
import { clampSpeed } from '../utils/source-calculations.ts';
import { isTrackEffectivelyLocked } from '../utils/track-groups.ts';
import { splitItemsAtFrame } from './items.ts';
import { setClipsSpeedAction } from './speed-change.ts';
import { ensureOpenTrackForRange } from './track-placement.ts';

export interface TrimDeadTimeInput {
	itemId: string;
	/** Source-second stretches to speed up. */
	intervals: readonly { start: number; end: number }[];
	/** Playback rate applied to each dead stretch (clamped to 1.25..16, default 4). */
	speed?: number;
	/** Place a small speed sign overlay (e.g. `4×`) over each sped-up stretch (default true). */
	showSpeedBadge?: boolean;
}

export type TrimDeadTimeResult =
	| {
			ok: true;
			trimmedCount: number;
			savedSeconds: number;
			speed: number;
			clipIds: string[];
			badgeItemIds: string[];
			intervals: Array<{ start: number; end: number }>;
	  }
	| {
			ok: false;
			code: 'missing' | 'locked' | 'unsupported' | 'nothing-to-trim' | 'rejected';
			itemId?: string;
	  };

function buildSpeedBadgeItem(
	clip: TimelineItem,
	trackId: string,
	speed: number,
	canvasWidth: number,
	canvasHeight: number
): TimelineItem {
	const text = formatSpeedSign(speed);
	const fontSize = Math.max(14, Math.round(canvasHeight * 0.028));
	const width = Math.max(56, Math.round(fontSize * (text.length * 0.72 + 1.4)));
	const height = Math.max(28, Math.round(fontSize * 1.75));
	const margin = Math.max(12, Math.round(Math.min(canvasWidth, canvasHeight) * 0.03));
	// Center coordinates are relative to canvas center in ItemTransform.
	const x = Math.round(canvasWidth / 2 - margin - width / 2);
	const y = Math.round(-canvasHeight / 2 + margin + height / 2);
	const id = crypto.randomUUID();
	return {
		id,
		originId: id,
		trackId,
		from: clip.from,
		durationInFrames: clip.durationInFrames,
		label: text,
		type: 'text',
		text,
		fontSize,
		fontWeight: 600,
		color: '#ffffff',
		backgroundColor: 'rgba(15, 23, 42, 0.78)',
		borderRadius: Math.round(height / 2),
		textAlign: 'center',
		transform: {
			x,
			y,
			width,
			height,
			opacity: 0.92
		}
	};
}

/**
 * Splits `itemId` (and any linked companions) around each dead-time interval,
 * speeds up the dead stretches with `clip.speed` ripple, and adds a small speed sign.
 * Everything commits as one undo step.
 */
export function trimDeadTimeAction(input: TrimDeadTimeInput): TrimDeadTimeResult {
	const item = timelineStore.itemById.get(input.itemId);
	if (!item) return { ok: false, code: 'missing', itemId: input.itemId };
	if (item.type !== 'video') return { ok: false, code: 'unsupported', itemId: input.itemId };
	if ((item.speed ?? 1) !== 1 || item.isReversed || item.speedRamp?.length) {
		return { ok: false, code: 'unsupported', itemId: input.itemId };
	}

	const linkedIds = expandSelectionWithLinkedItems(timelineStore.items, [item.id]);
	for (const id of linkedIds) {
		const candidate = timelineStore.itemById.get(id);
		if (candidate && isTrackEffectivelyLocked(candidate.trackId, timelineStore.tracks)) {
			return { ok: false, code: 'locked', itemId: id };
		}
	}

	const speed = clampSpeed(Math.max(1.25, input.speed ?? 4));
	const fps = timelineStore.fps;
	const clipFrom = item.from;
	const clipEnd = item.from + item.durationInFrames;

	// Convert source-second intervals to non-overlapping timeline frame ranges inside the clip.
	const frameRanges: Array<{ from: number; to: number; start: number; end: number }> = [];
	const sorted = input.intervals
		.filter(
			(interval) =>
				Number.isFinite(interval.start) &&
				Number.isFinite(interval.end) &&
				interval.end > interval.start
		)
		.toSorted((a, b) => a.start - b.start);

	for (const interval of sorted) {
		const from = Math.max(
			clipFrom,
			Math.min(clipEnd, sourceSecondsToTimelineFrame(item, interval.start, fps))
		);
		const to = Math.max(
			clipFrom,
			Math.min(clipEnd, sourceSecondsToTimelineFrame(item, interval.end, fps))
		);
		if (to - from < 3) continue;
		const prev = frameRanges[frameRanges.length - 1];
		if (prev && from <= prev.to) {
			prev.to = Math.max(prev.to, to);
			prev.end = Math.max(prev.end, interval.end);
		} else {
			frameRanges.push({ from, to, start: interval.start, end: interval.end });
		}
	}

	if (frameRanges.length === 0) return { ok: false, code: 'nothing-to-trim', itemId: item.id };

	const trackId = item.trackId;
	const mediaId = item.mediaId;
	const showBadge = input.showSpeedBadge !== false;
	const canvasWidth = sequenceStore.activeWidth;
	const canvasHeight = sequenceStore.activeHeight;

	return commandHistory.execute(
		{ type: 'TRIM_DEAD_TIME' },
		() => {
			const beforeEndFrame = timelineStore.maxItemEndFrame;

			// Collect every unique interior cut frame and split from right to left.
			const cutFrameSet = new Set<number>();
			for (const range of frameRanges) {
				if (range.from > clipFrom && range.from < clipEnd) cutFrameSet.add(range.from);
				if (range.to > clipFrom && range.to < clipEnd) cutFrameSet.add(range.to);
			}
			const cutFrames = [...cutFrameSet].sort((a, b) => b - a);

			for (const frame of cutFrames) {
				const targetsAtFrame = timelineStore.items
					.filter(
						(candidate) =>
							frame > candidate.from &&
							frame < candidate.from + candidate.durationInFrames &&
							(candidate.id === item.id ||
								(item.linkedGroupId !== undefined &&
									candidate.linkedGroupId === item.linkedGroupId))
					)
					.map((candidate) => candidate.id);
				if (targetsAtFrame.length > 0) {
					splitItemsAtFrame(frame, targetsAtFrame);
				}
			}

			// Match the split pieces on the clip's track that correspond to each dead-time range.
			const deadClipIds: string[] = [];
			for (const range of frameRanges) {
				const piece = timelineStore.items.find(
					(candidate) =>
						candidate.trackId === trackId &&
						candidate.mediaId === mediaId &&
						candidate.from === range.from &&
						candidate.from + candidate.durationInFrames === range.to
				);
				if (piece) deadClipIds.push(piece.id);
			}

			if (deadClipIds.length === 0) {
				return { ok: false as const, code: 'rejected' as const, itemId: item.id };
			}

			const speedResult = setClipsSpeedAction({
				itemIds: deadClipIds,
				rate: speed,
				ripple: true
			});
			if (!speedResult.ok) {
				return { ok: false as const, code: 'rejected' as const, itemId: item.id };
			}

			const badgeItemIds: string[] = [];
			if (showBadge) {
				const spedClips = deadClipIds
					.map((id) => timelineStore.itemById.get(id))
					.filter((candidate): candidate is TimelineItem => candidate !== undefined)
					.toSorted((a, b) => a.from - b.from);
				if (spedClips.length > 0) {
					const firstFrom = spedClips[0]!.from;
					const lastEnd =
						spedClips[spedClips.length - 1]!.from +
						spedClips[spedClips.length - 1]!.durationInFrames;
					const badgeTrack = ensureOpenTrackForRange({
						kind: 'video',
						itemType: 'text',
						from: firstFrom,
						durationInFrames: Math.max(1, lastEnd - firstFrom)
					});
					const badges = spedClips.map((clip) =>
						buildSpeedBadgeItem(clip, badgeTrack.id, speed, canvasWidth, canvasHeight)
					);
					timelineStore._setItems([...timelineStore.items, ...badges]);
					for (const badge of badges) badgeItemIds.push(badge.id);
				}
			}

			const afterEndFrame = timelineStore.maxItemEndFrame;
			const savedSeconds = Math.max(
				0,
				Math.round(((beforeEndFrame - afterEndFrame) / fps) * 100) / 100
			);

			return {
				ok: true as const,
				trimmedCount: deadClipIds.length,
				savedSeconds,
				speed,
				clipIds: deadClipIds,
				badgeItemIds,
				intervals: frameRanges.map(({ start, end }) => ({ start, end }))
			};
		},
		(result) => result.ok
	);
}
