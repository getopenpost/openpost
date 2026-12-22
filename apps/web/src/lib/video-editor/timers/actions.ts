import { sequenceStore } from '../sequences/sequence-store.svelte';
import { transformItem, type TimelineActionResult } from '../timeline/actions/clip-edits';
import { updateItemProperties } from '../timeline/actions/items';
import { ensureOpenTrackForRange } from '../timeline/actions/track-placement';
import { commandHistory, execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { trackRangeIsOpen } from '../timeline/track-occupancy';
import { effectiveMediaTracks, isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { TEXT_DEFAULTS } from '../typography/text-style';
import type { TimelineItem } from '../project/types';
import { timerTextStyle, type TimerSettings, type TimerStyle } from './timer';

/** A box in canvas pixels, placed like an item transform: `x`, `y` move its centre from the canvas centre. */
export interface TimerBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const TIMER_ANCHORS = [
	'top-left',
	'top',
	'top-right',
	'left',
	'center',
	'right',
	'bottom-left',
	'bottom',
	'bottom-right'
] as const;
export type TimerAnchor = (typeof TIMER_ANCHORS)[number];

/** A square timer box against an edge or corner of the active canvas. */
export function anchoredTimerBox(
	options: { size?: number; position?: TimerAnchor; margin?: number } = {}
): TimerBox {
	const { activeWidth: width, activeHeight: height } = sequenceStore;
	const size = options.size ?? Math.round(height * 0.185);
	const margin = options.margin ?? Math.round(height * 0.018);
	const position = options.position ?? 'bottom-left';
	const x = width / 2 - size / 2 - margin;
	const y = height / 2 - size / 2 - margin;
	return {
		x: position.endsWith('left') ? -x : position.endsWith('right') ? x : 0,
		y: position.startsWith('top') ? -y : position.startsWith('bottom') ? y : 0,
		width: size,
		height: size
	};
}

type TimerTrackFailure = 'missing' | 'locked' | 'occupied';

/** Why a timer cannot go on this track for this range, or `null` when it can. */
export function timerTrackFailure(
	trackId: string,
	from: number,
	durationInFrames: number
): TimerTrackFailure | null {
	const track = effectiveMediaTracks(timelineStore.tracks).find(
		(candidate) => candidate.id === trackId
	);
	if (!track || track.kind !== 'video') return 'missing';
	if (track.locked) return 'locked';
	return trackRangeIsOpen(timelineStore.items, trackId, from, durationInFrames, 'text')
		? null
		: 'occupied';
}

/**
 * Adds one timer and returns its item id. The gallery and commands share it, and it joins the
 * surrounding history entry when called inside `execute`. `durationInFrames` is the whole clip,
 * including `settings.finishHoldSeconds`. `box` is in canvas pixels (see `anchoredTimerBox`),
 * `color` is the digits and defaults to the style's own. Without `trackId` the timer goes above
 * every visible clip in its range (`stacking: 'top'`). Throws, leaving the timeline unchanged,
 * when `trackId` is not an open, unlocked video track for the range.
 */
export function addTimerItem(options: {
	from: number;
	durationInFrames: number;
	settings: TimerSettings;
	box: TimerBox;
	label: string;
	color?: string;
	trackId?: string;
	stacking?: 'top';
}): string {
	return execute('ADD_TIMER', () => {
		const { from, durationInFrames, settings, box, trackId } = options;
		if (trackId && timerTrackFailure(trackId, from, durationInFrames))
			throw new Error('The drop position is no longer available.');
		const track = ensureOpenTrackForRange({
			kind: 'video',
			itemType: 'text',
			stacking: options.stacking ?? 'top',
			from,
			durationInFrames,
			preferredTrackId: trackId
		});
		const id = crypto.randomUUID();
		const style = timerTextStyle(settings.style, Math.min(box.width, box.height));
		timelineStore._addItem({
			id,
			trackId: track.id,
			type: 'text',
			label: options.label,
			from,
			durationInFrames,
			timer: { ...settings },
			text: '00:10',
			...style,
			color: options.color ?? style.color,
			textAlign: 'center',
			verticalAlign: 'middle',
			transform: { ...box }
		});
		return id;
	});
}

/** Adds a ten-second timer in the middle of the canvas, at the playhead or a drop position. */
export function addTimer(
	settings: TimerSettings,
	label: string,
	placement?: { from: number; trackId: string }
): string {
	return addTimerItem({
		from: placement?.from ?? timelineStore.currentFrame,
		durationInFrames: Math.round(timelineStore.fps * (10 + (settings.finishHoldSeconds ?? 0))),
		settings,
		box: { x: 0, y: 0, width: 420, height: 420 },
		label,
		trackId: placement?.trackId
	});
}

/**
 * The patch that changes a timer's style. The disc needs dark digits in its own font, so moving to
 * or from it also resets the text style; other changes keep the authored text.
 */
export function timerStylePatch(item: TimelineItem, style: TimerStyle): Partial<TimelineItem> {
	const timer = { ...item.timer!, style };
	if (item.timer!.style === style || (item.timer!.style !== 'disc' && style !== 'disc'))
		return { timer };
	const size = Math.min(item.transform?.width ?? 420, item.transform?.height ?? 420);
	return { timer, ...timerTextStyle(style, size), fontAssetId: undefined };
}

/** Changes an existing timer's settings, digit color, label and box in one history entry. */
export function setTimerItem(input: {
	itemId: string;
	settings?: Partial<TimerSettings>;
	color?: string;
	label?: string;
	/** `x` and `y` stay when absent; a new size also scales the digits. */
	box?: Partial<TimerBox>;
}): TimelineActionResult<
	{ itemId: string },
	'missing' | 'not-a-timer' | 'locked' | 'parented' | 'rejected'
> {
	const { itemId, settings, color, label, box } = input;
	const item = timelineStore.itemById.get(itemId);
	if (!item) return { ok: false, code: 'missing', itemId };
	if (!item.timer) return { ok: false, code: 'not-a-timer', itemId };
	if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
		return { ok: false, code: 'locked', itemId };
	if (box && item.transformParent) return { ok: false, code: 'parented', itemId };
	return commandHistory.execute(
		{ type: 'UPDATE_TIMER' },
		(): ReturnType<typeof setTimerItem> => {
			const patch = timerStylePatch(item, settings?.style ?? item.timer!.style);
			patch.timer = { ...patch.timer!, ...settings };
			if (color !== undefined) patch.color = color;
			if (label !== undefined) patch.label = label;
			const oldSize = Math.min(item.transform?.width ?? 0, item.transform?.height ?? 0);
			if (box?.width && oldSize > 0)
				patch.fontSize =
					((patch.fontSize ?? item.fontSize ?? TEXT_DEFAULTS.fontSize) * box.width) / oldSize;
			if (!updateItemProperties(itemId, patch, 'UPDATE_TIMER'))
				return { ok: false, code: 'rejected', itemId };
			if (box) {
				const moved = transformItem({
					itemId,
					frame: timelineStore.currentFrame,
					transform: box
				});
				if (!moved.ok) return { ok: false, code: 'rejected', itemId };
			}
			return { ok: true, itemId };
		},
		(result) => result.ok
	);
}
