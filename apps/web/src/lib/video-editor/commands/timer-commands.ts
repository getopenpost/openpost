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
	style: z.enum(TIMER_STYLES).optional().describe('Timer visual style; default disc'),
	format: z
		.enum(['clock', 'seconds', 'percent'])
		.optional()
		.describe('Readout format; default seconds'),
	direction: z.enum(['down', 'up']).optional().describe('Countdown or count up; default down'),
	ringColor: color.optional().describe('Progress ring #rrggbb color'),
	bodyColor: color.optional().describe('Timer background #rrggbb color'),
	digitColor: color.optional().describe('Digits #rrggbb color'),
	size: z
		.number()
		.finite()
		.min(16)
		.max(8192)
		.optional()
		.describe('Timer box width/height in canvas pixels'),
	position: z
		.enum(TIMER_ANCHORS)
		.optional()
		.describe('Canvas anchor corner or edge; default bottom-left'),
	margin: z
		.number()
		.finite()
		.min(0)
		.max(4096)
		.optional()
		.describe('Margin from canvas edge in pixels'),
	beeps: z.boolean().optional().describe('Play warning beeps in the last 3 seconds; default true'),
	beepFrequency: z.number().min(100).max(8000).optional().describe('Beep pitch in Hz'),
	beepSeconds: z.number().min(0.05).max(0.8).optional().describe('Length of each beep in seconds'),
	beepVolume: z.number().min(0).max(1).optional().describe('Beep volume from 0 to 1'),
	finishHoldSeconds: z
		.number()
		.min(0)
		.max(10)
		.optional()
		.describe('Seconds to hold at zero after finishing'),
	label: z.string().trim().min(1).max(200).optional().describe('Clip label on the timeline')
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
		'Add a countdown or stopwatch timer overlay starting at sequence frame from for durationInFrames or durationSeconds (pass exactly one, including finishHoldSeconds). Defaults to a bottom-left disc countdown in seconds with 3-second beeps. Returns id; later clips do not move.',
	keywords: ['countdown', 'clock', 'stopwatch', 'workout', 'interval', 'overlay'],
	scope: 'timeline',
	args: z
		.strictObject({
			from: z.number().int().nonnegative().describe('Start position in sequence frames'),
			durationInFrames: z
				.number()
				.int()
				.positive()
				.optional()
				.describe('Total clip length in sequence frames'),
			durationSeconds: z
				.number()
				.positive()
				.max(36_000)
				.optional()
				.describe('Total clip length in seconds'),
			...appearance,
			trackId: id.optional().describe('Target video track id; omit to place on a free track above')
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
		'Update named style, label, beep, size or position fields on an existing timer clip (itemId), leaving omitted fields unchanged. size and margin are canvas pixels (pass position with margin). Returns id without moving other clips.',
	keywords: ['countdown', 'clock', 'stopwatch', 'workout', 'update', 'style'],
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
