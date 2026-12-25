/*
 * Keeps a small picture in a corner. A logo or another still one stays for the whole video on a
 * track of its own; a camera or phone recording over another clip keeps its times and its track.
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

/** The longest side, as a share of the short side of the frame: a logo, and a face to look at. */
const DEFAULT_PIN_SIZE = 0.16;
const DEFAULT_VIDEO_PIN_SIZE = 0.4;
const BOX_PROPERTIES = ['x', 'y', 'width', 'height'] as const;

/** Something to look at under this clip, or the corner would sit on an empty frame. */
function liesOverAnother(item: TimelineItem): boolean {
	const orders = new Map(timelineStore.tracks.map((track) => [track.id, track.order]));
	const order = orders.get(item.trackId) ?? 0;
	return timelineStore.items.some(
		(other) =>
			(orders.get(other.trackId) ?? 0) > order &&
			(other.type === 'video' || other.type === 'image' || other.type === 'composition') &&
			other.from < item.from + item.durationInFrames &&
			item.from < other.from + other.durationInFrames
	);
}

/** Still pictures, and videos that lie over another clip. */
export function canPinPicture(item: TimelineItem | undefined): item is TimelineItem {
	return (
		(item?.type === 'image' || (item?.type === 'video' && liesOverAnother(item))) &&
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
			const isVideo = item.type === 'video';
			const range =
				whole && !isVideo
					? { from: 0, durationInFrames: end }
					: { from: item.from, durationInFrames: item.durationInFrames };
			const trackId = isVideo
				? item.trackId
				: ensureOpenTrackForRange({
						kind: 'video',
						itemType: item.type,
						stacking: 'top',
						ignoredItemIds: new Set([item.id]),
						...range
					}).id;
			const keyframes = { ...item.keyframes };
			for (const property of BOX_PROPERTIES) delete keyframes[property];
			timelineStore._updateItems([
				{
					id: item.id,
					patch: {
						...range,
						trackId,
						keyframes: Object.keys(keyframes).length > 0 ? keyframes : undefined,
						transformParent: undefined,
						transform: {
							...item.transform,
							...cornerBox(
								item,
								options.corner,
								options.size ?? (isVideo ? DEFAULT_VIDEO_PIN_SIZE : DEFAULT_PIN_SIZE)
							),
							aspectRatioLocked: true
						}
					}
				}
			]);
		}
		// A picture left its neighbours, so a crossfade with them has nothing to join.
		const moved = new Set(wanted.filter((item) => item.type === 'image').map((item) => item.id));
		transitionsStore.setAll(
			transitionsStore.list.filter(
				(transition) => !moved.has(transition.fromItemId) && !moved.has(transition.toItemId)
			)
		);
	});
	return [...pinned];
}
