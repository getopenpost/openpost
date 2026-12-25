/*
 * Reframe: fit or fill the canvas with photos and videos in one edit, for a
 * whole selection or every clip, as after switching a talk to 9:16.
 */
import type { TimelineItem } from '../../project/types';
import { mediaPool } from '../../media/pool.svelte';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { setAnimatedProperties } from './keyframes';
import { ensureOpenTrackForRange } from './track-placement';

export type ReframeMode = 'fit' | 'fill' | 'fit-blur' | 'follow-focus';

/** Distance of a small picture from the edges, as a share of the short side: seen in every player. */
export const PICTURE_MARGIN = 0.05;
/** A picture this close to two edges, as a share of the short side, belongs to that corner. */
const CORNER_REACH = 0.15;
const BLUR_BACKDROP_RADIUS = 28;
const BLUR_BACKDROP_SAMPLES = 16;
const BLUR_EFFECT_ID = 'gpu-gaussian-blur';

/** A width and height in pixels: a source, the canvas or a fitted box. */
export interface ReframeSize {
	width: number;
	height: number;
}

/** Media size for Fit and Fill; text and shapes have no intrinsic size. */
export function reframeSourceSize(item: TimelineItem): ReframeSize | null {
	if (item.type !== 'video' && item.type !== 'image') return null;
	const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	const width = item.sourceWidth ?? media?.width;
	const height = item.sourceHeight ?? media?.height;
	return width && height ? { width, height } : null;
}

/** The centred box that fits inside (`fit`) or covers (`fill`) a frame. */
function reframeBox(size: ReframeSize, frame: ReframeSize, mode: 'fit' | 'fill'): ReframeSize {
	const scale = (mode === 'fit' ? Math.min : Math.max)(
		frame.width / size.width,
		frame.height / size.height
	);
	return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
}

/** Photos and videos a reframe can act on: the given ones, or every one on the timeline. */
export function canFollow(item: TimelineItem) {
	return (
		item.type === 'video' &&
		item.demo?.role !== 'camera' &&
		(item.demo?.role === 'screen' ||
			(!!item.mediaId && mediaPool.get(item.mediaId)?.capture?.kind === 'screen'))
	);
}
export function reframeTargets(itemIds?: readonly string[]): TimelineItem[] {
	const wanted = itemIds ? new Set(itemIds) : null;
	return timelineStore.items.filter(
		(item) =>
			(!wanted || wanted.has(item.id)) &&
			reframeSourceSize(item) !== null &&
			!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
	);
}

/** The blurred fill copy that Fit with blur placed under this clip, if any. */
export function blurredBackdropOf(item: TimelineItem): TimelineItem | undefined {
	return timelineStore.items.find(
		(other) =>
			other.id !== item.id &&
			other.trackId !== item.trackId &&
			other.mediaId === item.mediaId &&
			other.from === item.from &&
			other.durationInFrames === item.durationInFrames &&
			other.effects?.some(
				(effect) => effect.type === 'gpu' && effect.effectId === BLUR_EFFECT_ID
			) === true
	);
}

function addBlurredBackdrop(item: TimelineItem, size: ReframeSize, frame: ReframeSize): void {
	const fillBox = reframeBox(size, frame, 'fill');
	const backdropTrack = ensureOpenTrackForRange({
		kind: 'video',
		itemType: item.type,
		from: item.from,
		durationInFrames: item.durationInFrames,
		stacking: 'bottom'
	});
	const backdrop: TimelineItem = {
		...item,
		id: crypto.randomUUID(),
		trackId: backdropTrack.id,
		label: `${item.label} (blur)`,
		linkedGroupId: undefined,
		demo: undefined,
		clipShadow: undefined,
		callout: undefined,
		audioDetached: true,
		volume: -60,
		audioDucking: undefined,
		audioEffects: undefined,
		transformParent: undefined,
		cornerPin: undefined,
		crop: undefined,
		originId: undefined,
		transform: {
			x: 0,
			y: 0,
			width: fillBox.width,
			height: fillBox.height,
			rotation: 0,
			opacity: 1,
			aspectRatioLocked: true
		},
		keyframes: undefined,
		effects: [
			{
				id: crypto.randomUUID(),
				type: 'gpu',
				effectId: BLUR_EFFECT_ID,
				enabled: true,
				params: { radius: BLUR_BACKDROP_RADIUS, samples: BLUR_BACKDROP_SAMPLES }
			}
		]
	};
	timelineStore._addItem(backdrop);
}

/** The box of a logo or a small camera picture that lies over the video. */
function overlayBox(item: TimelineItem, frame: ReframeSize) {
	const { width, height, x = 0, y = 0 } = item.transform ?? {};
	if (!width || !height || width > frame.width / 2 || height > frame.height / 2) return null;
	return { width, height, x, y };
}

/**
 * A new frame moves every corner, so a picture near one goes with it at the same distance from
 * both edges. Call inside the edit that changes the open sequence from `before` to `after`.
 */
export function keepPicturesInCorners(before: ReframeSize, after: ReframeSize): void {
	const near = Math.min(before.width, before.height) * CORNER_REACH;
	const updates = reframeTargets().flatMap((item) => {
		const box = overlayBox(item, before);
		const isAnimated = item.keyframes?.x?.frames.length || item.keyframes?.y?.frames.length;
		if (!box || isAnimated || item.transformParent) return [];
		const gapX = (before.width - box.width) / 2 - Math.abs(box.x);
		const gapY = (before.height - box.height) / 2 - Math.abs(box.y);
		if (Math.abs(gapX) > near || Math.abs(gapY) > near) return [];
		const x = Math.sign(box.x) * Math.max(0, (after.width - box.width) / 2 - gapX);
		const y = Math.sign(box.y) * Math.max(0, (after.height - box.height) / 2 - gapY);
		return [{ id: item.id, patch: { transform: { ...item.transform, x, y } } }];
	});
	if (updates.length > 0) timelineStore._updateItems(updates);
}

/**
 * An overlay must not fill the frame with the video under it. It keeps its size and its corner,
 * moved inside a frame that became narrower or lower.
 */
function overlayInside(item: TimelineItem, frame: ReframeSize): { x: number; y: number } | null {
	const box = overlayBox(item, frame);
	if (!box) return null;
	const { width, height, x, y } = box;
	const margin = Math.min(frame.width, frame.height) * PICTURE_MARGIN;
	const inside = (offset: number, size: number, length: number) =>
		Math.sign(offset) * Math.min(Math.abs(offset), Math.round((length - size) / 2 - margin));
	return {
		x: inside(x, width, frame.width),
		y: inside(y, height, frame.height)
	};
}

/**
 * Centres and fits, fills, or fits-with-blur every target in one undo entry. Returns how many
 * changed. Without `itemIds` every photo and video is a target, and small overlays stay small.
 */
export function reframeItems(mode: ReframeMode, itemIds?: readonly string[]): number {
	const frame: ReframeSize = {
		width: sequenceStore.activeWidth,
		height: sequenceStore.activeHeight
	};
	const targets = reframeTargets(itemIds);
	let changed = 0;
	execute('REFRAME_CLIPS', () => {
		for (const item of targets) {
			const overlay = itemIds ? null : overlayInside(item, frame);
			if (overlay) {
				if (setAnimatedProperties(item.id, item.from, overlay, () => false)) changed += 1;
				continue;
			}
			const size = reframeSourceSize(item)!;
			const follow = mode === 'follow-focus';
			if (follow && !canFollow(item)) continue;
			if (follow || item.demo?.role === 'screen') {
				timelineStore._updateItems([
					{
						id: item.id,
						patch: {
							demo: {
								...(item.demo?.role === 'screen' ? item.demo : undefined),
								role: 'screen',
								framing: follow ? 'follow-focus' : 'fit'
							},
							sourceWidth: size.width,
							sourceHeight: size.height
						}
					}
				]);
			}
			const box = follow ? frame : reframeBox(size, frame, mode === 'fill' ? 'fill' : 'fit');
			const moved = setAnimatedProperties(item.id, item.from, { x: 0, y: 0, ...box }, () => false);
			if (mode === 'fit-blur' && !blurredBackdropOf(item)) {
				addBlurredBackdrop(item, size, frame);
				changed += 1;
			} else if (moved || follow || item.demo?.role === 'screen') {
				changed += 1;
			}
		}
	});
	return changed;
}

/**
 * Whether a source and the frame point different ways (landscape in a vertical
 * frame or the reverse). Near-square sources fit either way and never count.
 */
export function crossesOrientation(size: ReframeSize, frame: ReframeSize): boolean {
	const source = size.width / size.height;
	const target = frame.width / frame.height;
	return (source > 1.1 && target < 0.9) || (source < 0.9 && target > 1.1);
}
