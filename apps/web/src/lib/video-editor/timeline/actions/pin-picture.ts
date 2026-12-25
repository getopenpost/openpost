/*
 * Keeps a logo or another still picture in a corner for the whole video:
 * size, place, length and a track of its own in one edit.
 */
import type { TimelineItem } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { transitionsStore } from './transitions-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { PICTURE_MARGIN, reframeSourceSize } from './reframe';
import { ensureOpenTrackForRange } from './track-placement';

export const PICTURE_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type PictureCorner = (typeof PICTURE_CORNERS)[number];

/** The longest side of the picture, as a share of the short side of the frame. */
export const DEFAULT_PIN_SIZE = 0.16;
const BOX_PROPERTIES = ['x', 'y', 'width', 'height'] as const;

/** Pictures without a length of their own, so they can stay on screen for the whole video. */
export function canPinPicture(item: TimelineItem | undefined): item is TimelineItem {
	return (
		item?.type === 'image' &&
		reframeSourceSize(item) !== null &&
		!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
	);
}

function cornerBox(item: TimelineItem, corner: PictureCorner, share: number) {
	const frame = {
		width: sequenceStore.activeWidth,
		height: sequenceStore.activeHeight
	};
	const short = Math.min(frame.width, frame.height);
	const source = reframeSourceSize(item)!;
	const scale = (short * share) / Math.max(source.width, source.height);
	const width = Math.max(1, Math.round(source.width * scale));
	const height = Math.max(1, Math.round(source.height * scale));
	const margin = short * PICTURE_MARGIN;
	const x = Math.round((frame.width - width) / 2 - margin);
	const y = Math.round((frame.height - height) / 2 - margin);
	return {
		width,
		height,
		x: corner.endsWith('left') ? -x : x,
		y: corner.startsWith('top') ? -y : y
	};
}

/** Returns the pictures it pinned; nothing changes when none can be. */
export function pinPictures(options: {
	itemIds: readonly string[];
	corner: PictureCorner;
	size?: number;
	wholeVideo?: boolean;
}): string[] {
	const wanted = options.itemIds
		.map((id) => timelineStore.itemById.get(id))
		.filter((item) => canPinPicture(item));
	if (wanted.length === 0) return [];
	const pinned = new Set(wanted.map((item) => item.id));
	// The pictures themselves do not make the video longer.
	const end = Math.max(
		0,
		...timelineStore.items
			.filter((item) => !pinned.has(item.id) && item.type !== 'controller')
			.map((item) => item.from + item.durationInFrames)
	);
	const whole = options.wholeVideo !== false && end > 0;
	execute('PIN_PICTURES', () => {
		for (const item of wanted) {
			const range = whole
				? { from: 0, durationInFrames: end }
				: { from: item.from, durationInFrames: item.durationInFrames };
			const track = ensureOpenTrackForRange({
				kind: 'video',
				itemType: item.type,
				stacking: 'top',
				ignoredItemIds: new Set([item.id]),
				...range
			});
			const keyframes = { ...item.keyframes };
			for (const property of BOX_PROPERTIES) delete keyframes[property];
			timelineStore._updateItems([
				{
					id: item.id,
					patch: {
						...range,
						trackId: track.id,
						keyframes: Object.keys(keyframes).length > 0 ? keyframes : undefined,
						transformParent: undefined,
						transform: {
							...item.transform,
							...cornerBox(item, options.corner, options.size ?? DEFAULT_PIN_SIZE),
							aspectRatioLocked: true
						}
					}
				}
			]);
		}
		// It left its neighbours, so a crossfade with them has nothing to join.
		transitionsStore.setAll(
			transitionsStore.list.filter(
				(transition) => !pinned.has(transition.fromItemId) && !pinned.has(transition.toItemId)
			)
		);
	});
	return [...pinned];
}
