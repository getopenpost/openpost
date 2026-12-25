import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { commandFailure, defineEditorCommand, type EditorCommandResult } from './types.ts';
import { timelineStore as store } from '../timeline/stores/timeline-store.svelte.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { execute } from '../timeline/commands/command-store.svelte.ts';
import { clearControlledTransformDrivers } from '../timeline/actions/bento-layout.ts';
import { addShapeItem } from '../timeline/actions/items.ts';
import { updateActiveCanvas } from '../project/active-canvas.ts';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames.ts';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups.ts';
import type {
	DemoScreen,
	TimelineItem,
	FocusZoom,
	DemoCursor,
	PointerTrack
} from '../project/types.ts';
import { demoLayouts, demoLayout, roles } from '../demo/demo-layout.ts';
import {
	DEFAULT_EDGE_SNAP_RATIO,
	generateClickAutoZooms,
	generateScreenAutoZooms
} from '../demo/auto-zoom.ts';
import { findDeadTimeIntervals } from '../demo/dead-time.ts';
import {
	analyzeVideoClipScreen,
	measureClipCombinedAudioLevels,
	runCancellableScreenTask
} from '../demo/clip-analysis.ts';
import { parseCursor } from '../demo/cursor-import.ts';
import { cursorDefaults } from '../demo/cursor-timeline.ts';
import { trimDeadTimeAction } from '../timeline/actions/trim-dead-time.ts';
import {
	suggestedZoom,
	demoSession,
	startActivity,
	cancelActivity,
	activityKey
} from '../demo/session.svelte.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { SHAPE_PRESETS } from '../shapes/shape-presets.ts';

const id = z.string().min(1),
	unit = z.number().min(0).max(1),
	seconds = z.number().nonnegative();
const point = z.object({ x: unit, y: unit }),
	base = z.object({ itemId: id });
const focus = z.object({
	start: seconds,
	end: seconds,
	target: point,
	zoom: z.number().min(1).max(4),
	motion: z.enum(['gentle', 'smooth', 'quick', 'instant']),
	mode: z.enum(['manual', 'auto']).optional(),
	edgeSnapRatio: z.number().min(0).max(0.45).optional()
});
const manual = z.object({
	time: seconds,
	x: unit,
	y: unit,
	click: z.boolean().optional(),
	glyph: z.enum(['arrow', 'hand', 'text']).optional()
});
const attachment = z.object({
	screenItemId: id,
	region: point.extend({ width: unit.gt(0), height: unit.gt(0) }),
	ellipse: z.boolean().optional()
});
const type = z.enum(['arrow', 'highlight', 'spotlight']);
const invalid = () => commandFailure('invalid_target', m.demo_invalid());
const locked = (item: TimelineItem) => isTrackEffectivelyLocked(item.trackId, store.tracks);
const capture = (item: TimelineItem) =>
	item.mediaId ? mediaPool.get(item.mediaId)?.capture : undefined;
function screen(item: TimelineItem): DemoScreen {
	return item.demo?.role === 'screen' ? item.demo : { role: 'screen' };
}
function cursor(item: TimelineItem): DemoCursor {
	return (
		screen(item).cursor ?? {
			...cursorDefaults,
			mode: capture(item)?.cursor?.actual === 'never' ? 'pointer' : 'indicators'
		}
	);
}
function success(itemId: string) {
	return { ok: true as const, changed: true, undoable: true, itemId };
}
function save(item: TimelineItem, patch: Partial<TimelineItem>, track?: PointerTrack) {
	return execute('EDIT_DEMO', () => {
		if (track || (item.demo?.role === 'screen' && item.demo.cursor?.trackId)) {
			const previous = screen(item).cursor?.trackId;
			const next = patch.demo?.role === 'screen' ? patch.demo.cursor?.trackId : undefined;
			const tracks = store.pointerTracks.filter(
				(t) =>
					t.id !== previous ||
					next === previous ||
					store.items.some((i) => i.id !== item.id && screen(i).cursor?.trackId === previous)
			);
			if (track) tracks.push(track);
			store._setPointerTracks(tracks);
		}
		if (item.type === 'video' && item.mediaId && !item.sourceWidth) {
			const media = mediaPool.get(item.mediaId);
			if (media) {
				patch.sourceWidth = media.width;
				patch.sourceHeight = media.height;
			}
		}
		store._updateItems([{ id: item.id, patch }]);
		return success(item.id);
	});
}
function setFocus(item: TimelineItem, list: FocusZoom[]) {
	const span = getItemSourceSpanSeconds(item, store.fps)!;
	const sorted = list.toSorted((a, b) => a.start - b.start);
	if (
		sorted.some(
			(z, i) =>
				z.start >= z.end ||
				z.start < span.start - 1e-6 ||
				z.end > span.end + 1e-6 ||
				(i && sorted[i - 1].end > z.start + 1e-8)
		)
	)
		return commandFailure('invalid_interval', m.demo_range());
	return save(item, { demo: { ...screen(item), focus: sorted } });
}
function setCursor(item: TimelineItem, value?: DemoCursor, track?: PointerTrack) {
	const span = getItemSourceSpanSeconds(item, store.fps)!;
	const previous = screen(item).cursor?.points;
	if (
		value?.points?.some(
			(p) =>
				(p.time < span.start || p.time > span.end) &&
				!previous?.some((old) => old.id === p.id && old.time === p.time)
		)
	)
		return invalid();
	return save(item, { demo: { ...screen(item), cursor: value } }, track);
}
function command<A extends { itemId: string }>(
	name: string,
	label: () => string,
	args: z.ZodType<A>,
	run: (item: TimelineItem, args: A) => EditorCommandResult,
	description?: string
) {
	return defineEditorCommand({
		id: name,
		label,
		...(description ? { description } : undefined),
		scope: 'timeline',
		args,
		enabled: (_ctx, a) => {
			const i = store.itemById.get(a.itemId);
			return (
				(!!i &&
					(name === 'callout.set'
						? i.type === 'shape'
						: i.type === 'video' && (name === 'demo.camera' || i.demo?.role !== 'camera')) &&
					!locked(i)) ||
				m.demo_invalid()
			);
		},
		run: (_ctx, a) => {
			const i = store.itemById.get(a.itemId);
			return i && !locked(i) ? run(i, a) : invalid();
		}
	});
}
function validAttachment(a: z.infer<typeof attachment>) {
	const r = a.region;
	return (
		store.itemById.get(a.screenItemId)?.type === 'video' &&
		r.x + r.width <= 1 &&
		r.y + r.height <= 1
	);
}
function allTracks(item: TimelineItem) {
	const timeline = sequenceStore.projectTimeline();
	const prior = screen(item).cursor?.trackId;
	const shared = store.items.some((i) => i.id !== item.id && screen(i).cursor?.trackId === prior);
	const activeId = sequenceStore.activeSequenceId;
	// The registry shares its sequences with undo history, so filter a copy.
	const kept = (tracks: PointerTrack[] | undefined, active: boolean) =>
		active && prior && !shared ? (tracks ?? []).filter((t) => t.id !== prior) : (tracks ?? []);
	return [
		...kept(timeline.pointerTracks, activeId === null),
		...(timeline.compositions?.flatMap((c) => kept(c.pointerTracks, c.id === activeId)) ?? [])
	];
}
export const demoCommands = [
	command(
		'focus.add',
		m.demo_add,
		base.extend({
			...focus.shape,
			zoom: focus.shape.zoom.default(2),
			motion: focus.shape.motion.default('smooth')
		}),
		(item, { itemId: _, ...z }) => {
			const focusId = crypto.randomUUID();
			return { ...setFocus(item, [...(screen(item).focus ?? []), { id: focusId, ...z }]), focusId };
		}
	),
	command(
		'focus.update',
		m.demo_edit,
		base.extend({ focusId: id, ...focus.partial().shape }),
		(item, { itemId: _, focusId, ...patch }) => {
			const list = screen(item).focus ?? [];
			return list.some((z) => z.id === focusId)
				? setFocus(
						item,
						list.map((z) => (z.id === focusId ? { ...z, ...patch } : z))
					)
				: invalid();
		}
	),
	command('focus.remove', m.demo_remove, base.extend({ focusId: id }), (item, a) => {
		const list = screen(item).focus ?? [];
		return list.some((z) => z.id === a.focusId)
			? setFocus(
					item,
					list.filter((z) => z.id !== a.focusId)
				)
			: invalid();
	}),
	command('focus.clear', m.demo_clear, base, (item) => setFocus(item, [])),
	command(
		'focus.autoFromCursor',
		m.demo_auto_clicks,
		base.extend({
			zoom: z.number().min(1.1).max(4).default(2),
			motion: z.enum(['gentle', 'smooth', 'quick', 'instant']).default('smooth'),
			edgeSnapRatio: z.number().min(0).max(0.45).default(DEFAULT_EDGE_SNAP_RATIO),
			replace: z.boolean().default(false)
		}),
		(item, a) => {
			const span = getItemSourceSpanSeconds(item, store.fps);
			if (!span) return invalid();
			const demoCursor = screen(item).cursor;
			const track = demoCursor?.trackId
				? store.pointerTracks.find((t) => t.id === demoCursor.trackId)
				: undefined;
			const existing = screen(item).focus ?? [];
			const generated = generateClickAutoZooms(demoCursor, track, span.start, span.end, existing, {
				zoom: a.zoom,
				motion: a.motion,
				edgeSnapRatio: a.edgeSnapRatio,
				replace: a.replace
			});
			if (!generated.length) return commandFailure('invalid_target', m.demo_no_clicks());
			return {
				...setFocus(item, [...(a.replace ? [] : existing), ...generated]),
				count: generated.length
			};
		},
		'Generate auto-follow focus zoom keyframes from saved pointer clicks on a screen recording in one undo step. Joins close clicks, eases in and out, keeps the pointer inside the viewport, and stays still while typing.'
	),
	defineEditorCommand({
		id: 'focus.zoomOnClicks',
		label: m.demo_zoom_on_clicks,
		scope: 'timeline',
		exclusive: true,
		description:
			'Zoom on clicks across a whole screen recording in one undo step. Uses saved pointer and click telemetry when OpenPost captured or imported it; otherwise analyzes the video picture to find pointer motion, clicks, areas that change after a pause, and typing. Produces ordinary focus keyframes that join close clicks, ease in and out, never cut off the pointer, and keep the picture still while someone types.',
		args: base.extend({
			zoom: z.number().min(1.15).max(4).default(2),
			motion: z.enum(['gentle', 'smooth', 'quick', 'instant']).default('smooth'),
			edgeSnapRatio: z.number().min(0).max(0.45).default(DEFAULT_EDGE_SNAP_RATIO),
			replace: z.boolean().default(false)
		}),
		enabled: (_ctx, a) => {
			const i = store.itemById.get(a.itemId);
			return (
				(!!i && i.type === 'video' && i.demo?.role !== 'camera' && !locked(i)) || m.demo_invalid()
			);
		},
		run: async (_ctx, a) => {
			const item = store.itemById.get(a.itemId);
			if (!item || item.type !== 'video' || item.demo?.role === 'camera' || locked(item))
				return invalid();
			const span = getItemSourceSpanSeconds(item, store.fps);
			if (!span) return invalid();
			const demoCursor = screen(item).cursor;
			const track = demoCursor?.trackId
				? store.pointerTracks.find((t) => t.id === demoCursor.trackId)
				: undefined;
			const existing = screen(item).focus ?? [];
			const hasRecordedClicks = Boolean(
				track?.buttons.some(
					(b) => b.down && b.button === 0 && b.time >= span.start && b.time <= span.end
				) || demoCursor?.points?.some((p) => p.click && p.time >= span.start && p.time <= span.end)
			);

			if (hasRecordedClicks) {
				const generated = generateClickAutoZooms(
					demoCursor,
					track,
					span.start,
					span.end,
					existing,
					{
						zoom: a.zoom,
						motion: a.motion,
						edgeSnapRatio: a.edgeSnapRatio,
						replace: a.replace
					}
				);
				if (!generated.length) return commandFailure('invalid_target', m.demo_no_clicks());
				const saved = setFocus(item, [...(a.replace ? [] : existing), ...generated]);
				if (!saved.ok) return saved;
				return {
					...saved,
					source: 'cursor' as const,
					count: generated.length,
					clicksFound: generated.length,
					notice: m.demo_zoom_done({ count: generated.length }),
					tone: 'success' as const,
					zooms: generated.map((z) => ({
						id: z.id,
						start: z.start,
						end: z.end,
						zoom: z.zoom,
						target: z.target,
						mode: z.mode ?? 'manual'
					}))
				};
			}

			const analyzed = await runCancellableScreenTask(
				m.demo_zoom_on_clicks(),
				item.mediaId,
				(options) => analyzeVideoClipScreen(item, options)
			);
			if (!analyzed.ok) {
				return commandFailure(analyzed.cancelled ? 'cancelled' : 'failed', analyzed.message, {
					silent: analyzed.cancelled
				});
			}

			const current = store.itemById.get(a.itemId);
			if (!current || locked(current)) return invalid();
			const currentSpan = getItemSourceSpanSeconds(current, store.fps);
			if (!currentSpan) return invalid();
			const currentExisting = screen(current).focus ?? [];
			const generated = generateScreenAutoZooms(
				analyzed.value.events,
				analyzed.value.pointerSamples,
				currentSpan.start,
				currentSpan.end,
				currentExisting,
				{
					zoom: a.zoom,
					motion: a.motion,
					edgeSnapRatio: a.edgeSnapRatio,
					replace: a.replace
				}
			);
			if (!generated.length) {
				return commandFailure('no-activity', m.demo_none(), { tone: 'info' });
			}
			const saved = setFocus(current, [...(a.replace ? [] : currentExisting), ...generated]);
			if (!saved.ok) return saved;
			return {
				...saved,
				source: 'picture' as const,
				count: generated.length,
				clicksFound: analyzed.value.events.length,
				notice: m.demo_zoom_done({ count: generated.length }),
				tone: 'success' as const,
				zooms: generated.map((z) => ({
					id: z.id,
					start: z.start,
					end: z.end,
					zoom: z.zoom,
					target: z.target,
					mode: z.mode ?? 'manual'
				}))
			};
		}
	}),
	defineEditorCommand({
		id: 'demo.trimDeadTime',
		label: m.demo_trim_dead_time,
		scope: 'timeline',
		exclusive: true,
		description:
			'Speed up stretches of a screen recording where nothing happens on screen and nobody talks, in one undo step using clip.speed ripple. Places a small speed sign overlay over each sped-up stretch so preview and export show the same indicator. Pass explicit intervals in source seconds, or omit intervals to analyze video and audio automatically.',
		args: base.extend({
			speed: z.number().min(1.25).max(16).default(4),
			minDeadSeconds: z.number().min(0.5).max(60).default(2),
			paddingSeconds: z.number().min(0).max(5).default(0.3),
			showSpeedBadge: z.boolean().default(true),
			intervals: z
				.array(z.object({ start: seconds, end: seconds }))
				.max(500)
				.optional()
		}),
		enabled: (_ctx, a) => {
			const i = store.itemById.get(a.itemId);
			return (!!i && i.type === 'video' && !locked(i)) || m.demo_invalid();
		},
		run: async (_ctx, a) => {
			const item = store.itemById.get(a.itemId);
			if (!item || item.type !== 'video' || locked(item)) return invalid();
			const span = getItemSourceSpanSeconds(item, store.fps);
			if (!span) return invalid();

			let intervals = a.intervals;
			if (!intervals) {
				const analyzed = await runCancellableScreenTask(
					m.demo_trim_dead_time(),
					item.mediaId,
					async (options) => {
						const screenAnalysis = await analyzeVideoClipScreen(item, {
							signal: options.signal,
							onProgress: (p) => options.onProgress(p * 0.7)
						});
						const audioLevels = await measureClipCombinedAudioLevels(item, {
							signal: options.signal,
							onProgress: (p) => options.onProgress(0.7 + p * 0.3)
						});
						return { screenAnalysis, audioLevels };
					}
				);
				if (!analyzed.ok) {
					return commandFailure(analyzed.cancelled ? 'cancelled' : 'failed', analyzed.message, {
						silent: analyzed.cancelled
					});
				}
				const demoCursor = screen(item).cursor;
				const pointerTrack = demoCursor?.trackId
					? store.pointerTracks.find((t) => t.id === demoCursor.trackId)
					: undefined;
				intervals = findDeadTimeIntervals({
					clipStart: span.start,
					clipEnd: span.end,
					visualActivity: analyzed.value.screenAnalysis.activity,
					audioLevels: analyzed.value.audioLevels,
					pointerTrack,
					options: {
						minDeadSeconds: a.minDeadSeconds,
						paddingSeconds: a.paddingSeconds
					}
				});
			}

			if (intervals.length === 0) {
				return {
					ok: true as const,
					changed: false,
					trimmedCount: 0,
					savedSeconds: 0,
					speed: a.speed,
					clipIds: [],
					badgeItemIds: [],
					intervals: [],
					notice: m.demo_trim_dead_time_none(),
					tone: 'info' as const
				};
			}

			const result = trimDeadTimeAction({
				itemId: a.itemId,
				intervals,
				speed: a.speed,
				showSpeedBadge: a.showSpeedBadge
			});
			if (!result.ok) {
				return result.code === 'nothing-to-trim'
					? {
							ok: true as const,
							changed: false,
							trimmedCount: 0,
							savedSeconds: 0,
							speed: a.speed,
							clipIds: [],
							badgeItemIds: [],
							intervals: [],
							notice: m.demo_trim_dead_time_none(),
							tone: 'info' as const
						}
					: commandFailure(result.code, m.demo_invalid());
			}
			return {
				...result,
				changed: true,
				undoable: true,
				notice: m.demo_trim_dead_time_done({
					count: result.trimmedCount,
					seconds: result.savedSeconds.toFixed(1)
				}),
				tone: 'success' as const
			};
		}
	}),
	defineEditorCommand({
		id: 'focus.analyze',
		label: m.demo_find,
		scope: 'timeline',
		exclusive: true,
		args: base,
		run: (ctx, a) => {
			const item = store.itemById.get(a.itemId);
			return item?.type === 'video' && startActivity(item, ctx.source !== 'agent')
				? { ok: true, status: 'running' }
				: invalid();
		}
	}),
	defineEditorCommand({
		id: 'focus.analysisStatus',
		label: m.demo_status,
		scope: 'timeline',
		args: z.object({}),
		run: () => ({ ok: true, ...(demoSession.analysis ?? { status: 'idle' }) })
	}),
	defineEditorCommand({
		id: 'focus.cancelAnalysis',
		label: m.common_cancel,
		scope: 'timeline',
		exclusive: true,
		args: z.object({}),
		run: () => {
			cancelActivity();
			return { ok: true };
		}
	}),
	command(
		'focus.applySuggestions',
		m.demo_apply,
		base.extend({ ids: z.array(id).min(1) }),
		(item, a) => {
			const result = demoSession.analysis;
			if (!result || result.key !== activityKey(item) || result.status !== 'complete')
				return invalid();
			const selected = result.suggestions.filter((s) => a.ids.includes(s.id));
			if (selected.length !== a.ids.length) return invalid();
			const existing = screen(item).focus ?? [];
			const nonOverlapping = selected
				.map((s) => ({ ...suggestedZoom(s), id: crypto.randomUUID() }))
				.filter(
					(candidate) =>
						!existing.some(
							(authored) =>
								authored.end > candidate.start + 1e-8 && authored.start < candidate.end - 1e-8
						)
				);
			if (!nonOverlapping.length) return commandFailure('invalid_interval', m.demo_range());
			return setFocus(item, [...existing, ...nonOverlapping]);
		}
	),
	defineEditorCommand({
		id: 'demo.layout',
		label: m.demo_layout,
		scope: 'timeline',
		args: z.object({
			itemIds: z.array(id).min(1),
			preset: z.enum(demoLayouts),
			shrink: z.boolean().default(true)
		}),
		run: (_ctx, a) => {
			const { screen: main, camera } = roles(
				store.items.filter((i) => a.itemIds.includes(i.id)),
				(i) => capture(i)?.kind
			);
			if (
				!main ||
				locked(main) ||
				(camera && locked(camera)) ||
				(!camera && ['portrait-split', 'round-camera', 'screen-camera'].includes(a.preset))
			)
				return invalid();
			return execute('DEMO_LAYOUT', () => {
				let width = sequenceStore.activeWidth,
					height = sequenceStore.activeHeight;
				if (a.preset.startsWith('portrait') && width >= height) {
					width = Math.min(width, height);
					height = Math.round((width * 16) / 9);
					if (!updateActiveCanvas({ width, height })) return invalid();
				}
				const edits = demoLayout(a.preset, width, height, main, camera, a.shrink);
				store._updateItems(
					edits.map(({ id, patch }) => {
						const original = store.itemById.get(id)!;
						return {
							id,
							patch: {
								...clearControlledTransformDrivers(original),
								...patch,
								sourceWidth: original.sourceWidth || mediaPool.get(original.mediaId ?? '')?.width,
								sourceHeight:
									original.sourceHeight || mediaPool.get(original.mediaId ?? '')?.height,
								transform: {
									...patch.transform,
									opacity: original.transform?.opacity,
									flipHorizontal: original.transform?.flipHorizontal,
									flipVertical: original.transform?.flipVertical
								}
							}
						};
					})
				);
				return success(main.id);
			});
		}
	}),
	command(
		'demo.camera',
		m.demo_shrink,
		base.extend({
			screenItemId: id,
			scaleDuringZoom: unit.gt(0),
			pivot: point.default({ x: 1, y: 1 })
		}),
		(item, { itemId: _, ...settings }) =>
			settings.screenItemId !== item.id &&
			store.itemById.get(settings.screenItemId)?.type === 'video'
				? save(item, { demo: { role: 'camera', ...settings } })
				: invalid()
	),
	command('cursor.import', m.demo_import, base.extend({ json: z.string() }), (item, a) => {
		try {
			const track = parseCursor(a.json, allTracks(item));
			return setCursor(item, { ...cursor(item), trackId: track.id }, track);
		} catch (error) {
			return commandFailure(
				'invalid_cursor',
				error instanceof RangeError ? m.demo_budget() : m.demo_json()
			);
		}
	}),
	command(
		'cursor.set',
		m.video_editor_record_cursor_mode,
		base
			.extend({
				mode: z.enum(['pointer', 'indicators', 'hidden']),
				smoothing: z.enum(['off', 'gentle', 'smooth', 'quick']),
				size: z.number().min(1).max(3),
				color: z.string().regex(/^#[0-9a-f]{6}$/i),
				halo: z.boolean(),
				clickRing: z.boolean()
			})
			.partial()
			.required({ itemId: true }),
		(item, { itemId: _, ...patch }) => setCursor(item, { ...cursor(item), ...patch })
	),
	command(
		'cursor.addPoint',
		m.demo_point,
		base.extend(manual.shape),
		(item, { itemId: _, ...p }) => {
			const c = cursor(item),
				pointId = crypto.randomUUID();
			return {
				...setCursor(item, {
					...c,
					mode: screen(item).cursor?.mode ?? 'pointer',
					points: [...(c.points ?? []), { ...p, id: pointId }]
				}),
				pointId
			};
		}
	),
	command(
		'cursor.updatePoint',
		m.demo_move,
		base.extend({ pointId: id, ...manual.partial().shape }),
		(item, { itemId: _, pointId, ...patch }) => {
			const c = cursor(item);
			return c.points?.some((p) => p.id === pointId)
				? setCursor(item, {
						...c,
						points: c.points.map((p) => (p.id === pointId ? { ...p, ...patch } : p))
					})
				: invalid();
		}
	),
	command(
		'cursor.removePoint',
		m.video_editor_path_delete_point,
		base.extend({ pointId: id }),
		(item, a) => {
			const c = cursor(item);
			return c.points?.some((p) => p.id === a.pointId)
				? setCursor(item, { ...c, points: c.points.filter((p) => p.id !== a.pointId) })
				: invalid();
		}
	),
	command('cursor.remove', m.demo_remove_cursor, base, (item) => setCursor(item)),
	defineEditorCommand({
		id: 'callout.add',
		label: m.demo_callout,
		scope: 'timeline',
		args: z.object({
			type,
			attachment: attachment.optional(),
			frame: z.number().int().nonnegative().optional()
		}),
		run: (_ctx, a) => {
			if (a.attachment && !validAttachment(a.attachment)) return invalid();
			const preset = SHAPE_PRESETS.find((p) => p.type === a.type)!;
			return execute('ADD_CALLOUT', () => {
				const itemId = addShapeItem(a.type, preset.label(), preset.style, { frame: a.frame });
				if (a.attachment) store._updateItems([{ id: itemId, patch: { callout: a.attachment } }]);
				return success(itemId);
			});
		}
	}),
	command(
		'callout.set',
		m.demo_attach,
		base.extend({ attachment: attachment.nullable() }),
		(item, a) =>
			type.safeParse(item.shapeType).success && (!a.attachment || validAttachment(a.attachment))
				? save(item, { callout: a.attachment ?? undefined })
				: invalid()
	)
];
