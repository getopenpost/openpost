/*
 * Timers for agents: a countdown placed and styled in one call, and the same
 * fields for editing one. The gallery and inspector use the same timer actions.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { editorSelection } from '../editor-selection.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import {
	addTimerItem,
	anchoredTimerBox,
	setTimerItem,
	TIMER_ANCHORS,
	timerTrackFailure,
	type TimerBox
} from '../timers/actions';
import { TIMER_STYLES, type TimerSettings } from '../timers/timer';
import { commandFailure, defineEditorCommand } from './types';

const id = z.string().min(1);
const color = z.string().regex(/^#[\da-f]{6}$/iu, 'Use a #rrggbb color.');

const appearance = {
	style: z.enum(TIMER_STYLES).optional(),
	format: z.enum(['clock', 'seconds', 'percent']).optional(),
	direction: z.enum(['down', 'up']).optional(),
	ringColor: color.optional(),
	bodyColor: color.optional(),
	digitColor: color.optional(),
	size: z.number().finite().min(16).max(8192).optional(),
	position: z.enum(TIMER_ANCHORS).optional(),
	margin: z.number().finite().min(0).max(4096).optional(),
	beeps: z.boolean().optional(),
	beepFrequency: z.number().min(100).max(8000).optional(),
	beepSeconds: z.number().min(0.05).max(0.8).optional(),
	beepVolume: z.number().min(0).max(1).optional(),
	finishHoldSeconds: z.number().min(0).max(10).optional(),
	label: z.string().trim().min(1).max(200).optional()
};
type Appearance = z.infer<z.ZodObject<typeof appearance>>;

/** Only the settings the caller named, so an edit keeps the others. */
function timerSettings(args: Appearance): Partial<TimerSettings> {
	const settings: Partial<TimerSettings> = {
		style: args.style,
		format: args.format,
		direction: args.direction,
		progressColor: args.ringColor,
		bodyColor: args.bodyColor,
		warningSound: args.beeps,
		toneFrequency: args.beepFrequency,
		toneSeconds: args.beepSeconds,
		toneVolume: args.beepVolume,
		finishHoldSeconds: args.finishHoldSeconds
	};
	return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

const addTimerCommand = defineEditorCommand({
	id: 'timer.add',
	label: m.video_editor_timer,
	description:
		'Adds a timer clip above the picture from frame `from` for exactly one of `durationInFrames` or `durationSeconds` (the whole clip, including `finishHoldSeconds`), by default a disc countdown in seconds at the bottom left that beeps in its last three seconds; `size` and `margin` are canvas pixels.',
	scope: 'timeline',
	args: z
		.strictObject({
			from: z.number().int().nonnegative(),
			durationInFrames: z.number().int().positive().optional(),
			durationSeconds: z.number().positive().max(36_000).optional(),
			...appearance,
			trackId: id.optional()
		})
		.refine(
			(args) => (args.durationInFrames === undefined) !== (args.durationSeconds === undefined),
			{
				message: 'Pass exactly one of durationInFrames or durationSeconds.',
				path: ['durationInFrames']
			}
		),
	run: (ctx, args) => {
		const durationInFrames =
			args.durationInFrames ?? Math.max(1, Math.round(args.durationSeconds! * timelineStore.fps));
		const failure = args.trackId
			? timerTrackFailure(args.trackId, args.from, durationInFrames)
			: null;
		if (failure) return commandFailure(failure, failure, { silent: true });
		const itemId = addTimerItem({
			from: args.from,
			durationInFrames,
			settings: {
				style: 'disc',
				format: 'seconds',
				direction: 'down',
				warningSound: true,
				...timerSettings(args)
			},
			box: anchoredTimerBox(args),
			color: args.digitColor,
			label: args.label ?? m.video_editor_timer(),
			trackId: args.trackId
		});
		if (ctx.source !== 'agent') editorSelection.selectItem(itemId);
		return { ok: true, changed: true, id: itemId };
	}
});

const setTimerCommand = defineEditorCommand({
	id: 'timer.set',
	label: m.video_editor_timer,
	description:
		'Changes the named fields of the timer `itemId` and keeps the rest; `size` alone resizes around the timer centre, and `position` (with an optional `margin`) moves it to an edge or corner of the canvas.',
	scope: 'timeline',
	args: z
		.strictObject({ itemId: id, ...appearance })
		.refine((args) => args.margin === undefined || args.position !== undefined, {
			message: 'Pass position together with margin.',
			path: ['margin']
		}),
	run: (_ctx, args) => {
		const transform = timelineStore.itemById.get(args.itemId)?.transform;
		let box: Partial<TimerBox> | undefined;
		if (args.position) {
			const size = args.size ?? Math.min(transform?.width ?? 0, transform?.height ?? 0);
			box = anchoredTimerBox({ ...args, size: size || undefined });
		} else if (args.size) box = { width: args.size, height: args.size };
		const result = setTimerItem({
			itemId: args.itemId,
			settings: timerSettings(args),
			color: args.digitColor,
			label: args.label,
			box
		});
		if (!result.ok)
			return {
				...commandFailure(result.code, result.code, { silent: true }),
				itemId: result.itemId
			};
		return { ok: true, changed: true, id: args.itemId };
	}
});

export const timerCommands = [addTimerCommand, setTimerCommand];
