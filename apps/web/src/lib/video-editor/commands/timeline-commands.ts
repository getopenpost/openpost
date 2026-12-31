/*
 * Editor commands that need only the editor stores: playback and playhead,
 * markers and in/out, timeline toggles and clip edits. UI invocations default
 * their arguments to the selection and playhead; agents pass explicit ids.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { ANY_DELETE_KEY, removeSelectedPartCommand } from './demo-commands';
import { previewDiagnostics } from '../preview/diagnostics.svelte';
import { shuttleScrubResume } from '../preview/shuttle-scrub-resume.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import { inspectorView } from '../inspector/inspector-view.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { sourceHoverStore } from '../source-monitor/source-hover.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { markerAfter, markerBefore } from '../timeline/markers';
import { itemClipboardStore } from '../timeline/stores/item-clipboard-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { resolveTransitionWindow } from '../timeline/transition-planner';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import {
	addAdjustmentLayer,
	addTransformController,
	addTextItemAtFrame,
	addTitleAtFrame,
	removeMarker,
	setCurrentFrame,
	setInPoint,
	setOutPoint,
	joinItems,
	linkItems,
	setItemsReversed,
	toggleMarkerAtPlayhead,
	unlinkItems
} from '../timeline/actions/items';
import { canTrimItemToPlayhead, trimItemToPlayhead } from '../timeline/actions/trim-playhead';
import { trimAudioToPicture } from '../timeline/actions/audio-tail';
import { reframeItems, reframeTargets } from '../timeline/actions/reframe';
import { findAudioTail } from '../timeline/audio-tail';
import { canDetachAudio, detachAudio } from '../timeline/actions/detach-audio';
import { repeatItems } from '../timeline/actions/repeat';
import { canLinkSelection, expandSelectionWithLinkedItems } from '../timeline/utils/linked-items';
import {
	deleteClips,
	duplicateClips,
	moveClip,
	setClipFades,
	setClipGain,
	setClipSpeed,
	setClipSpeedRamp,
	splitClips,
	transformItem,
	trimClip
} from '../timeline/actions/clip-edits';
import { createCompound, dissolveCompound } from '../timeline/actions/compound';
import { normalizeTransitionPresentation } from '../transitions';
import { copyTimelineItems, pasteTimelineItems } from '../timeline/actions/item-clipboard';
import { removeTransition } from '../timeline/actions/transitions.svelte';
import type { TimelineItem } from '../project/types';
import {
	addCrossfadeAfter,
	applyTransitionAtClip,
	applyTransitionAtClips,
	clipBeforeNearestCut,
	setTransitionPresentation,
	setTransitionProperties
} from '../timeline/actions/transition-edits';
import { copyColorGradeFromItem, pasteColorGradeToItems } from '../effects/color-grade-clipboard';
import { conformReversePreview } from '../media/reverse-conform-service';
import { mediaPool } from '../media/pool.svelte';
import { videoLibrary } from '../library/library-store.svelte';
import { shortcutCommandLabels as labels } from './shortcut-labels';
import { summarizeIds, summarizeRecords } from './reply-summary';
import { syncLockCutNotice } from './sync-lock-notice';
import { timerCommands } from './timer-commands';
import { timelineToolCommands } from './track-commands';
import { commandFailure, defineEditorCommand, type EditorCommandContext } from './types';

const ids = z.array(z.string().min(1));
const frame = z.number().int().nonnegative();
const noArgs = z.object({});
const selectionArgs = z.object({ itemIds: ids.optional() });

function playing(): boolean {
	return editorSession.clock.isPlaying;
}

function needsSelection(itemIds: readonly string[] | undefined): true | string {
	return (itemIds ?? editorSelection.ids).length > 0 || m.video_editor_command_reason_select_clip();
}

function toggledSound(enabled: boolean) {
	return enabled ? ('toggleOn' as const) : ('toggleOff' as const);
}

function sourceOwnsPlayback(): true | string {
	return !sourceHoverStore.isActive || m.video_editor_command_reason_unavailable();
}

function updateSelection(ctx: EditorCommandContext, apply: () => void): void {
	if (ctx.source !== 'agent') apply();
}

// Playback and playhead -------------------------------------------------------

const togglePlaybackCommand = defineEditorCommand({
	id: 'playback.toggle',
	agent: false,
	label: labels.PLAY_PAUSE,
	scope: 'preview',
	shortcuts: ['PLAY_PAUSE'],
	phase: 'capture',
	args: noArgs,
	enabled: () => sourceOwnsPlayback(),
	run: () => {
		if (playing()) editorSession.pausePlayback();
		else
			editorSession.startPlayback({
				start: 0,
				end: Math.max(sequenceStore.activeDurationInFrames, 1),
				loop: false
			});
		return { ok: true };
	}
});

function shuttleCommand(id: string, shortcut: 'SHUTTLE_FORWARD' | 'SHUTTLE_REVERSE', rate: 1 | -1) {
	return defineEditorCommand({
		id,
		agent: false,
		label: labels[shortcut],
		scope: 'preview',
		shortcuts: [shortcut],
		args: noArgs,
		enabled: () => sourceOwnsPlayback(),
		run: () => {
			editorSession.shuttlePlayback(rate, {
				start: 0,
				end: Math.max(sequenceStore.activeDurationInFrames, 1)
			});
			return { ok: true };
		}
	});
}

const shuttleForwardCommand = shuttleCommand('playback.shuttleForward', 'SHUTTLE_FORWARD', 1);
const shuttleReverseCommand = shuttleCommand('playback.shuttleReverse', 'SHUTTLE_REVERSE', -1);

const shuttlePauseCommand = defineEditorCommand({
	id: 'playback.pause',
	agent: false,
	label: labels.SHUTTLE_PAUSE,
	scope: 'preview',
	shortcuts: ['SHUTTLE_PAUSE'],
	args: noArgs,
	enabled: () => {
		const owned = sourceOwnsPlayback();
		if (owned !== true) return owned;
		return playing() || m.video_editor_command_reason_not_playing();
	},
	run: () => {
		shuttleScrubResume.cancel();
		editorSession.pausePlayback();
		return { ok: true };
	}
});

function playheadCommand(
	id: string,
	shortcut: 'PREVIOUS_FRAME' | 'NEXT_FRAME' | 'GO_TO_START' | 'GO_TO_END',
	target: (ctx: EditorCommandContext) => number,
	keys?: readonly string[]
) {
	return defineEditorCommand({
		id,
		agent: false,
		label: labels[shortcut],
		scope: 'preview',
		shortcuts: [shortcut],
		keys,
		repeat: true,
		args: noArgs,
		enabled: (ctx) => {
			// Shift+Arrow nudges selected visuals while the preview has focus.
			if (ctx.key && previewHasFocus(ctx)) return m.video_editor_command_reason_unavailable();
			return sourceOwnsPlayback();
		},
		run: (ctx) => {
			setCurrentFrame(Math.max(0, target(ctx)));
			return { ok: true };
		}
	});
}

function previewHasFocus(ctx: EditorCommandContext): boolean {
	const target = ctx.event?.target;
	return target instanceof Element && target.closest('[data-editor-protected="preview"]') !== null;
}

/** Left and Right step one frame, ten with Shift. */
function frameStep(ctx: EditorCommandContext, direction: -1 | 1): number {
	return timelineStore.currentFrame + direction * (ctx.key ? 10 : 1);
}

const playheadCommands = [
	playheadCommand('playhead.previousFrame', 'PREVIOUS_FRAME', (ctx) => frameStep(ctx, -1), [
		'shift+left'
	]),
	playheadCommand('playhead.nextFrame', 'NEXT_FRAME', (ctx) => frameStep(ctx, 1), ['shift+right']),
	playheadCommand('playhead.start', 'GO_TO_START', () => 0),
	playheadCommand('playhead.end', 'GO_TO_END', () => timelineStore.maxItemEndFrame)
];

// Markers and range ------------------------------------------------------------

const addMarkerCommand = defineEditorCommand({
	id: 'marker.toggle',
	agent: false,
	label: labels.ADD_MARKER,
	scope: 'timeline',
	shortcuts: ['ADD_MARKER'],
	args: noArgs,
	run: () => {
		toggleMarkerAtPlayhead();
		return { ok: true, changed: true };
	}
});

/** Removes the selected marker; Delete lifts it before clips when one is selected. */
const removeMarkerCommand = defineEditorCommand({
	id: 'marker.remove',
	agent: false,
	label: labels.REMOVE_MARKER,
	scope: 'timeline',
	shortcuts: ['REMOVE_MARKER'],
	args: noArgs,
	enabled: () =>
		timelineStore.selectedMarkerId !== null || m.video_editor_command_reason_select_marker(),
	run: () => {
		const id = timelineStore.selectedMarkerId;
		if (!id) return commandFailure('missing', m.video_editor_command_reason_select_marker());
		removeMarker(id);
		return { ok: true, changed: true };
	}
});

function markerStepCommand(id: string, shortcut: 'PREVIOUS_MARKER' | 'NEXT_MARKER') {
	const find = () =>
		shortcut === 'PREVIOUS_MARKER'
			? markerBefore(timelineStore.markers, timelineStore.currentFrame)
			: markerAfter(timelineStore.markers, timelineStore.currentFrame);
	return defineEditorCommand({
		id,
		agent: false,
		label: labels[shortcut],
		scope: 'timeline',
		shortcuts: [shortcut],
		args: noArgs,
		enabled: () => find() !== undefined || m.video_editor_command_reason_unavailable(),
		run: () => {
			const marker = find();
			if (!marker) return commandFailure('missing', m.video_editor_command_reason_unavailable());
			timelineStore._setSelectedMarkerId(marker.id);
			setCurrentFrame(marker.frame);
			return { ok: true };
		}
	});
}

function rangeCommand(
	id: string,
	shortcut: 'MARK_IN' | 'MARK_OUT' | 'CLEAR_IN_OUT',
	apply: () => void
) {
	return defineEditorCommand({
		id,
		agent: false,
		label: labels[shortcut],
		scope: 'timeline',
		shortcuts: [shortcut],
		args: noArgs,
		// The source monitor owns these bindings while it is hovered.
		enabled: () => sourceOwnsPlayback(),
		run: () => {
			apply();
			return { ok: true, changed: true };
		}
	});
}

const markerCommands = [
	addMarkerCommand,
	removeMarkerCommand,
	markerStepCommand('marker.previous', 'PREVIOUS_MARKER'),
	markerStepCommand('marker.next', 'NEXT_MARKER'),
	rangeCommand('range.markIn', 'MARK_IN', () => setInPoint(timelineStore.currentFrame)),
	rangeCommand('range.markOut', 'MARK_OUT', () => setOutPoint(timelineStore.currentFrame)),
	rangeCommand('range.clear', 'CLEAR_IN_OUT', () => {
		setInPoint(null);
		setOutPoint(null);
	})
];

// Toggles and history ------------------------------------------------------------

function toggleCommand(
	id: string,
	shortcut:
		| 'TOGGLE_LINKED_SELECTION'
		| 'TOGGLE_SNAP'
		| 'TOGGLE_CANVAS_SNAP'
		| 'TOGGLE_PERFORMANCE_OVERLAY',
	scope: 'timeline' | 'preview' | 'global',
	toggle: () => boolean
) {
	return defineEditorCommand({
		id,
		agent: false,
		label: labels[shortcut],
		scope,
		shortcuts: [shortcut],
		args: noArgs,
		run: () => ({ ok: true, sound: toggledSound(toggle()) })
	});
}

const toggleCommands = [
	toggleCommand('timeline.toggleLinkedSelection', 'TOGGLE_LINKED_SELECTION', 'timeline', () => {
		const enabled = !timelineStore.linkedSelectionEnabled;
		timelineStore._setLinkedSelectionEnabled(enabled);
		return enabled;
	}),
	toggleCommand('timeline.toggleSnap', 'TOGGLE_SNAP', 'timeline', () => {
		const enabled = !timelineStore.snapEnabled;
		timelineStore._setSnapEnabled(enabled);
		return enabled;
	}),
	defineEditorCommand({
		id: 'timeline.toggleRippleTrim',
		agent: false,
		label: m.video_editor_ripple_trim,
		scope: 'timeline',
		args: noArgs,
		run: () => {
			const enabled = !timelineStore.rippleTrimEnabled;
			timelineStore._setRippleTrimEnabled(enabled);
			return { ok: true, sound: toggledSound(enabled) };
		}
	}),
	toggleCommand('preview.toggleCanvasSnap', 'TOGGLE_CANVAS_SNAP', 'preview', () => {
		const enabled = !editorSettings.canvasSnapEnabled;
		editorSettings.set('canvasSnapEnabled', enabled);
		return enabled;
	}),
	toggleCommand('preview.togglePerformanceOverlay', 'TOGGLE_PERFORMANCE_OVERLAY', 'preview', () => {
		const enabled = !previewDiagnostics.performanceOverlay;
		previewDiagnostics.setPerformanceOverlay(enabled);
		return enabled;
	})
];

const undoCommand = defineEditorCommand({
	id: 'history.undo',
	agent: false,
	label: labels.UNDO,
	scope: 'global',
	shortcuts: ['UNDO'],
	allowControls: true,
	args: noArgs,
	run: () => {
		if (!commandHistory.canUndo)
			return commandFailure('empty', m.common_nothing_to_undo(), {
				silent: true
			});
		commandHistory.undo();
		return { ok: true, changed: true };
	}
});

const redoCommand = defineEditorCommand({
	id: 'history.redo',
	agent: false,
	label: labels.REDO,
	scope: 'global',
	shortcuts: ['REDO'],
	allowControls: true,
	args: noArgs,
	run: () => {
		if (!commandHistory.canRedo)
			return commandFailure('empty', m.common_nothing_to_redo(), {
				silent: true
			});
		commandHistory.redo();
		return { ok: true, changed: true };
	}
});

// Clip edits ---------------------------------------------------------------------

export const splitCommand = defineEditorCommand({
	id: 'clip.split',
	label: labels.SPLIT_AT_PLAYHEAD,
	scope: 'timeline',
	description:
		'Split clips in itemIds (or every unlocked clip under frame if omitted) at sequence frame (default playhead). includeLinked defaults to the timeline setting; set exact true to require every target to split. Returns left and right ids; later clips do not move.',
	keywords: ['cut', 'slice', 'razor', 'blade', 'divide', 'chop'],
	shortcuts: ['SPLIT_AT_PLAYHEAD', 'SPLIT_AT_PLAYHEAD_ALT'],
	args: z.object({
		itemIds: ids
			.optional()
			.describe('Clip ids to split; omit to split all unlocked clips under frame'),
		frame: frame.optional().describe('Split point in sequence frames; defaults to playhead'),
		includeLinked: z
			.boolean()
			.optional()
			.describe('Also split linked companions; defaults to linked-selection setting'),
		exact: z
			.boolean()
			.optional()
			.describe('Fail if any listed clip or linked companion does not span frame')
	}),
	run: (_ctx, args) => {
		const result = splitClips({
			itemIds: args.itemIds ?? editorSelection.ids,
			frame: args.frame ?? timelineStore.currentFrame,
			includeLinked: args.includeLinked ?? timelineStore.linkedSelectionEnabled,
			exact: args.exact
		});
		if (!result.ok)
			return {
				...commandFailure(result.code, result.code, {
					silent: true,
					sound: 'error'
				}),
				itemId: result.itemId
			};
		return { ...result, changed: true, sound: 'confirm' as const };
	}
});

const clearSelectionCommand = defineEditorCommand({
	id: 'selection.clear',
	agent: false,
	label: m.video_editor_media_clear_selection,
	scope: 'timeline',
	keys: ['escape'],
	args: noArgs,
	enabled: () =>
		editorSelection.ids.length > 0 ||
		editorSelection.transitionId !== null ||
		m.video_editor_command_reason_unavailable(),
	run: () => {
		editorSelection.clear();
		return { ok: true as const, changed: false };
	}
});

function deleteCommand(id: string, ripple: boolean) {
	return defineEditorCommand({
		id,
		label: ripple ? labels.RIPPLE_DELETE : labels.DELETE_SELECTED,
		scope: 'timeline',
		description: ripple
			? 'Delete itemIds (and linked companions when includeLinked is true, default timeline setting) and shift later clips on edited and sync-locked tracks left to close the gap. Returns removed, shifted and syncLockCuts.'
			: 'Lift-delete itemIds (and linked companions when includeLinked is true, default timeline setting), leaving an empty gap without moving later clips. Returns removed ids; use clip.rippleDelete to close the gap.',
		keywords: ripple
			? ['remove', 'cut', 'close gap', 'ripple', 'delete']
			: ['remove', 'lift', 'cut', 'erase', 'clear'],
		shortcuts: ripple
			? ['RIPPLE_DELETE', 'RIPPLE_DELETE_ALT']
			: ['DELETE_SELECTED', 'DELETE_SELECTED_ALT'],
		args: z.object({
			itemIds: ids.optional().describe('Clip ids to delete'),
			includeLinked: z
				.boolean()
				.optional()
				.describe('Also delete linked companions; defaults to linked-selection setting')
		}),
		enabled: (_ctx, args) => needsSelection(args.itemIds),
		run: (ctx, args) => {
			const result = deleteClips({
				itemIds: args.itemIds ?? editorSelection.ids,
				ripple,
				includeLinked: args.includeLinked ?? timelineStore.linkedSelectionEnabled
			});
			if (!result.ok) return commandFailure(result.code, result.code, { silent: true });
			updateSelection(ctx, () => editorSelection.selectItems([], null));
			const { removed, shifted, syncLockCuts } = result;
			const success = {
				ok: true as const,
				changed: true,
				sound: 'delete' as const,
				...summarizeIds(removed, {
					listKey: 'removed',
					countKey: 'removedCount',
					sampleKey: 'removedSample',
					maxFull: 12,
					head: 5,
					tail: 3
				}),
				...summarizeIds(shifted, {
					listKey: 'shifted',
					countKey: 'shiftedCount',
					sampleKey: 'shiftedSample',
					maxFull: 8,
					head: 3,
					tail: 2,
					omitEmpty: true
				}),
				...summarizeRecords(syncLockCuts, {
					listKey: 'syncLockCuts',
					countKey: 'syncLockCutCount',
					headKey: 'firstSyncLockCuts',
					tailKey: 'lastSyncLockCuts',
					maxFull: 8,
					head: 3,
					tail: 2,
					omitEmpty: true
				})
			};
			const notice = syncLockCutNotice(syncLockCuts);
			if (!notice) return success;
			return { ...success, notice, tone: 'info' as const, undoable: true };
		}
	});
}

export const deleteClipsCommand = deleteCommand('clip.delete', false);
export const rippleDeleteClipsCommand = deleteCommand('clip.rippleDelete', true);

/** Both delete keys take a selected transition before markers and clips. */
const removeSelectedTransitionCommand = defineEditorCommand({
	id: 'transition.remove',
	label: m.video_editor_break_transition,
	scope: 'timeline',
	description: 'Remove a transition by transitionId without moving clips.',
	keywords: ['delete', 'break', 'clear', 'unfade', 'crossfade'],
	shortcuts: ANY_DELETE_KEY,
	args: z.object({
		transitionId: z.string().min(1).optional().describe('Transition id to remove')
	}),
	enabled: (_ctx, args) =>
		(args.transitionId ?? editorSelection.transitionId) !== null ||
		m.video_editor_command_reason_select_transition(),
	run: (ctx, args) => {
		const id = args.transitionId ?? editorSelection.transitionId;
		if (!id) return commandFailure('missing', m.video_editor_command_reason_select_transition());
		removeTransition(id);
		updateSelection(ctx, () => editorSelection.selectTransition(null));
		return {
			ok: true,
			changed: true,
			notice: ctx.source === 'keyboard' ? undefined : m.video_editor_transition_removed(),
			tone: 'info' as const
		};
	}
});

/** Both delete keys take the selected marker when no transition or clip part is selected. */
const deleteSelectedMarkerCommand = defineEditorCommand({
	...removeMarkerCommand,
	id: 'marker.removeSelected',
	palette: false,
	shortcuts: ANY_DELETE_KEY
});

const copyClipsCommand = defineEditorCommand({
	id: 'clipboard.copy',
	agent: false,
	label: labels.COPY,
	scope: 'timeline',
	shortcuts: ['COPY'],
	args: selectionArgs,
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) => {
		const result = copyTimelineItems({
			itemIds: args.itemIds ?? editorSelection.ids,
			cut: false,
			includeLinked: timelineStore.linkedSelectionEnabled
		});
		if (!result.ok) return commandFailure(result.code, result.code, { silent: true });
		return {
			...result,
			notice: m.video_editor_clipboard_copied_items({ count: result.copied }),
			tone: 'success' as const
		};
	}
});

const cutClipsCommand = defineEditorCommand({
	id: 'clipboard.cut',
	agent: false,
	label: labels.CUT,
	scope: 'timeline',
	shortcuts: ['CUT'],
	args: selectionArgs,
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (ctx, args) => {
		const result = copyTimelineItems({
			itemIds: args.itemIds ?? editorSelection.ids,
			cut: true,
			includeLinked: timelineStore.linkedSelectionEnabled
		});
		if (!result.ok) return commandFailure(result.code, result.code, { silent: true });
		updateSelection(ctx, () => editorSelection.selectItems([], null));
		return {
			...result,
			changed: true,
			notice: m.video_editor_clipboard_cut_items({ count: result.copied }),
			tone: 'success' as const
		};
	}
});

const pasteClipsCommand = defineEditorCommand({
	id: 'clipboard.paste',
	agent: false,
	label: labels.PASTE,
	scope: 'timeline',
	shortcuts: ['PASTE'],
	args: z.object({
		frame: frame.optional(),
		trackId: z.string().min(1).nullable().optional()
	}),
	enabled: () => itemClipboardStore.hasItems || m.video_editor_command_reason_clipboard_empty(),
	run: (ctx, args) => {
		// Without a track, the placement rule starts from the targeted track.
		const result = pasteTimelineItems({
			frame: args.frame ?? timelineStore.currentFrame,
			trackId: args.trackId ?? null
		});
		if (!result.ok)
			return commandFailure(result.code, m.video_editor_command_reason_clipboard_empty(), {
				silent: true
			});
		updateSelection(ctx, () => editorSelection.selectItems(result.pasted, result.pasted.at(-1)));
		return {
			...result,
			changed: true,
			notice:
				result.pasted.length === 1
					? m.video_editor_clipboard_pasted_items_one()
					: m.video_editor_clipboard_pasted_items({ count: result.pasted.length }),
			tone: 'success' as const
		};
	}
});

/**
 * Nest selection: moves the clips into a new nested sequence (also the start
 * of an animated scene) and leaves one instance in their place. The sequence
 * opens in the timeline with `sequence.open`.
 */
function defaultCompoundName(itemIds: readonly string[]): string {
	const selected = itemIds
		.map((id) => timelineStore.itemById.get(id))
		.filter((item): item is TimelineItem => item !== undefined);
	const textItem = selected.find((item) => item.type === 'text' && item.text?.trim());
	if (textItem?.text) {
		const firstLine = textItem.text.split('\n')[0]?.trim();
		if (firstLine) return firstLine.slice(0, 32);
	}
	const firstLabel = selected.find((item) => item.label?.trim())?.label.trim();
	if (firstLabel) return firstLabel.slice(0, 32);
	return m.video_editor_compound_default();
}

const createCompoundCommand = defineEditorCommand({
	id: 'clip.createCompound',
	label: m.video_editor_create_compound,
	scope: 'timeline',
	description:
		'Nest itemIds (and linked companions) into a new compound sequence with optional name and replace them with one wrapper clip. Returns compositionId and wrapperIds; open with sequence.open or unnest with clip.dissolveCompound.',
	keywords: ['nest', 'group clips', 'precomp', 'subsequence', 'bundle'],
	args: selectionArgs.extend({
		name: z
			.string()
			.trim()
			.min(1)
			.max(120)
			.optional()
			.describe('Compound sequence name; defaults to first clip label')
	}),
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (ctx, args) => {
		const ids = args.itemIds ?? editorSelection.ids;
		const result = createCompound({
			itemIds: ids,
			name: args.name ?? defaultCompoundName(ids)
		});
		if (!result.ok) return commandFailure(result.code, result.code, { silent: true });
		updateSelection(ctx, () => editorSelection.selectItems(result.wrapperIds));
		return {
			...result,
			changed: true,
			notice: m.video_editor_compound_created(),
			tone: 'success' as const
		};
	}
});

const dissolveCompoundCommand = defineEditorCommand({
	id: 'clip.dissolveCompound',
	label: m.video_editor_dissolve_compound,
	scope: 'timeline',
	description:
		'Unnest a compound clip (itemId), replacing it on the timeline with the original clips inside it. Returns restored item ids.',
	keywords: ['unnest', 'ungroup', 'flatten', 'expand', 'decompose'],
	args: z.object({
		itemId: z.string().min(1).optional().describe('Compound clip item id to unnest')
	}),
	enabled: (_ctx, args) => needsSelection(args.itemId ? [args.itemId] : undefined),
	run: (ctx, args) => {
		const itemId = args.itemId ?? editorSelection.itemId;
		if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
		const result = dissolveCompound({ itemId });
		if (!result.ok) return commandFailure(result.code, result.code, { silent: true });
		updateSelection(ctx, () => editorSelection.selectItems(result.restored));
		return { ...result, changed: true };
	}
});

const reverseClipsCommand = defineEditorCommand({
	id: 'clip.reverse',
	label: m.video_editor_clip_reverse,
	scope: 'timeline',
	description:
		'Set reversed playback (reversed: true or false) on itemIds (and synced captions) without changing clip positions or durations. Returns updated item ids.',
	keywords: ['backwards', 'rewind', 'invert time', 'play backward'],
	args: z.object({
		itemIds: ids.optional().describe('Clip ids to reverse or restore'),
		reversed: z.boolean().describe('true to play backward, false for forward')
	}),
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) => {
		const updated = setItemsReversed(args.itemIds ?? editorSelection.ids, args.reversed);
		if (updated.length === 0) return commandFailure('rejected', 'rejected', { silent: true });
		if (args.reversed) {
			const mediaIds = new Set(
				updated.flatMap((id) => {
					const item = timelineStore.itemById.get(id);
					return item?.type === 'video' && item.mediaId ? [item.mediaId] : [];
				})
			);
			for (const mediaId of mediaIds) {
				const media = mediaPool.get(mediaId);
				if (media) void conformReversePreview(media).catch(() => undefined);
			}
		}
		return { ok: true, changed: true, updated };
	}
});

const addCrossfadeCommand = defineEditorCommand({
	id: 'transition.addCrossfade',
	agent: false,
	agentReplacement: 'transition.apply',
	label: m.video_editor_crossfade,
	scope: 'timeline',
	description:
		'Add a default crossfade between itemId and the next touching clip on its track. Returns transitionId without moving clips; use transition.apply for other styles, directions, properties or batch clips.',
	keywords: ['dissolve', 'fade', 'blend', 'transition'],
	args: z.object({ itemId: z.string().min(1).optional().describe('Left clip id before the cut') }),
	enabled: (_ctx, args) => needsSelection(args.itemId ? [args.itemId] : undefined),
	run: (ctx, args) => {
		const itemId = args.itemId ?? editorSelection.itemId;
		if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
		const result = addCrossfadeAfter({ itemId });
		if (!result.ok)
			return commandFailure(
				result.code,
				result.code === 'no-neighbor'
					? m.video_editor_no_neighbor()
					: m.video_editor_transition_add_failed(),
				{ tone: result.code === 'no-neighbor' ? 'info' : 'error' }
			);
		updateSelection(ctx, () => editorSelection.selectTransition(result.transitionId));
		return { ...result, changed: true };
	}
});

/**
 * Applies a transition presentation: restyles the selected transition, or
 * adds one at the selected clip's nearest editable edge.
 */
const applyTransitionCommand = defineEditorCommand({
	id: 'transition.apply',
	label: m.video_editor_transition,
	scope: 'timeline',
	description:
		'Apply transition presentation (built-in id or transition.define reference) at the cut of itemId, batch itemIds, or restyle transitionId, with optional direction and properties. Later clips do not move; a clip with no footage beyond the cut holds its edge frame. Returns transitionId(s) and skipped.',
	keywords: [
		'crossfade',
		'dissolve',
		'wipe',
		'fade',
		'blend',
		'slide',
		'cut transition',
		'transition'
	],
	args: z.object({
		presentation: z
			.string()
			.min(1)
			.describe('Built-in transition id (e.g. fade, slide, wipe) or transition.define reference'),
		direction: z.enum(['from-left', 'from-right', 'from-top', 'from-bottom']).optional(),
		itemId: z
			.string()
			.min(1)
			.optional()
			.describe('Clip whose right (or left) touching cut gets the transition'),
		itemIds: z
			.array(z.string().min(1))
			.min(1)
			.max(200)
			.optional()
			.describe('Batch clip ids to add transitions after'),
		transitionId: z.string().min(1).optional().describe('Existing transition id to restyle'),
		properties: z
			.record(
				z.string(),
				z.union([z.number(), z.string(), z.tuple([z.number(), z.number(), z.number()])])
			)
			.optional()
			.describe('Transition control parameter overrides')
	}),
	run: (ctx, args) => {
		if (args.itemIds) {
			const result = applyTransitionAtClips({ ...args, itemIds: args.itemIds });
			return result.transitionIds.length > 0
				? { ok: true, changed: true, ...result }
				: commandFailure('no-neighbor', m.video_editor_no_neighbor(), { tone: 'info' });
		}
		const transitionId = args.transitionId ?? (args.itemId ? null : editorSelection.transitionId);
		let result;
		if (transitionId) {
			result = setTransitionPresentation({
				transitionId,
				presentation: args.presentation,
				direction: args.direction
			});
		} else {
			if (!args.itemId && editorSelection.itemIds.length > 1)
				return commandFailure('select-one', m.video_editor_transition_select_one_clip(), {
					tone: 'info'
				});
			const itemId =
				args.itemId ?? editorSelection.itemId ?? clipBeforeNearestCut(timelineStore.currentFrame);
			if (!itemId)
				return commandFailure('no-neighbor', m.video_editor_transition_needs_touching_clips(), {
					tone: 'info'
				});
			result = applyTransitionAtClip({
				itemId,
				presentation: args.presentation,
				direction: args.direction
			});
		}
		if (!result.ok) {
			if (result.code === 'locked')
				return commandFailure('locked', m.video_editor_agent_error_locked_tracks(), {
					tone: 'error'
				});
			if (result.code === 'no-neighbor')
				return commandFailure('no-neighbor', m.video_editor_transition_needs_touching_clips(), {
					tone: 'info'
				});
			if (result.code === 'too-short')
				return commandFailure('too-short', m.video_editor_transition_clips_too_short(), {
					tone: 'info'
				});
			return commandFailure(result.code, m.video_editor_transition_add_failed(), {
				tone: 'error'
			});
		}
		const { presentation } = normalizeTransitionPresentation(args.presentation);
		videoLibrary.recordChoice(`${videoLibrary.scope}:transition:${presentation}`, presentation);
		const created = result.transitionId;
		if (args.properties) setTransitionProperties(created, args.properties);
		if (!transitionId) updateSelection(ctx, () => editorSelection.selectTransition(created));
		if (ctx.source !== 'agent') showTransition(created);
		return { ...result, changed: true };
	}
});

/** Parks the playhead inside a changed transition, so a choice never lands out of sight. */
function showTransition(id: string): void {
	const cut = transitionsStore.list.find((transition) => transition.id === id);
	const left = cut && timelineStore.itemById.get(cut.fromItemId);
	const right = cut && timelineStore.itemById.get(cut.toItemId);
	const span = left && right && resolveTransitionWindow(cut, left, right);
	if (!span) return;
	const frame = timelineStore.currentFrame;
	if (frame < span.startFrame || frame >= span.endFrame)
		setCurrentFrame(Math.round((span.startFrame + span.endFrame) / 2));
}

const copyGradeCommand = defineEditorCommand({
	id: 'grade.copy',
	agent: false,
	label: m.video_editor_color_copy_grade,
	scope: 'timeline',
	args: z.object({ itemId: z.string().min(1).optional() }),
	enabled: (_ctx, args) => needsSelection(args.itemId ? [args.itemId] : undefined),
	run: (_ctx, args) => {
		const itemId = args.itemId ?? editorSelection.itemId;
		const result = itemId ? copyColorGradeFromItem(itemId) : null;
		if (!result) return commandFailure('no-grade', 'no-grade', { silent: true });
		return {
			ok: true,
			...result,
			notice: m.video_editor_color_grade_copied(),
			tone: 'success' as const
		};
	}
});

const pasteGradeCommand = defineEditorCommand({
	id: 'grade.paste',
	agent: false,
	label: m.video_editor_color_paste_grade,
	scope: 'timeline',
	args: selectionArgs,
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) => {
		const result = pasteColorGradeToItems(args.itemIds ?? editorSelection.ids);
		if (!result) return commandFailure('rejected', 'rejected', { silent: true });
		return {
			ok: true,
			...result,
			changed: true,
			notice: m.video_editor_color_grade_pasted(),
			tone: 'success' as const
		};
	}
});

const addTextCommand = defineEditorCommand({
	id: 'text.add',
	label: m.video_editor_add_text,
	scope: 'timeline',
	description:
		'Add a text title item with text (defaults to placeholder) at sequence frame (default playhead) on optional visual trackId. Returns itemId; later clips do not move. Style with text.style.',
	keywords: ['title', 'heading', 'label', 'overlay', 'caption', 'typography', 'words'],
	args: z.object({
		text: z.string().trim().min(1).optional().describe('Text content; defaults to placeholder'),
		frame: frame.optional().describe('Start position in sequence frames; defaults to playhead'),
		trackId: z.string().min(1).optional().describe('Preferred visual track id')
	}),
	run: (ctx, args) => {
		const add = ctx.source === 'agent' ? addTextItemAtFrame : addTitleAtFrame;
		const id = add(args.text ?? m.video_editor_text_default_label(), args.frame, args.trackId);
		updateSelection(ctx, () => {
			editorSelection.selectItem(id);
			inspectorView.typeOver = id;
		});
		return { ok: true, changed: true, itemId: id };
	}
});

const addControllerCommand = defineEditorCommand({
	id: 'clip.addController',
	label: m.video_editor_motion_add_controller,
	scope: 'timeline',
	description:
		'Add a transform controller layer spanning frame 0 to the end of the sequence so other visual clips can parent their motion to it. Returns itemId; takes no arguments.',
	keywords: ['null object', 'parent', 'rig', 'group motion', 'transform'],
	args: noArgs,
	run: (ctx) => {
		const id = addTransformController(m.video_editor_motion_controller_default());
		updateSelection(ctx, () => editorSelection.selectItem(id));
		return { ok: true, changed: true, itemId: id };
	}
});

const addAdjustmentLayerCommand = defineEditorCommand({
	id: 'adjustment.add',
	label: m.video_editor_add_adjustment_layer,
	scope: 'timeline',
	description:
		'Add an adjustment layer on a free visual track above at frame (default playhead) with durationInFrames (default 3 seconds) to apply effects across layers below. Returns itemId; later clips do not move.',
	keywords: ['grade layer', 'filter layer', 'color overlay', 'effects layer'],
	args: z.object({
		frame: frame.optional().describe('Start position in sequence frames; defaults to playhead'),
		durationInFrames: z
			.number()
			.int()
			.min(1)
			.optional()
			.describe('Duration in sequence frames; defaults to 3 seconds')
	}),
	run: (ctx, args) => {
		const id = addAdjustmentLayer(m.video_editor_adjustment_layer(), {
			frame: args.frame,
			durationInFrames: args.durationInFrames
		});
		updateSelection(ctx, () => editorSelection.selectItem(id));
		return { ok: true, changed: true, itemId: id };
	}
});

// Agent-addressable clip edits. They take explicit targets; UI surfaces with
// direct manipulation (drag, inspector fields) call the same actions.

function targetFailure(result: { code: string; itemId?: string }) {
	return {
		...commandFailure(result.code, result.code, { silent: true }),
		itemId: result.itemId
	};
}

export const moveClipCommand = defineEditorCommand({
	id: 'clip.move',
	label: m.video_editor_command_move_clip,
	scope: 'timeline',
	description:
		'Move itemId (and linked companions by the same offset) to sequence frame and compatible trackId. Fails on overlap or negative frame; other clips do not move. Returns moved ids.',
	keywords: ['reposition', 'slide', 'shift', 'place', 'relocate'],
	args: z.object({
		itemId: z.string().min(1),
		frame: frame.describe('New start position in sequence frames'),
		trackId: z.string().min(1).describe('Destination track id (must match video/audio kind)')
	}),
	run: (_ctx, args) => {
		const result = moveClip(args);
		return result.ok ? { ...result, changed: true } : targetFailure(result);
	}
});

export const trimClipCommand = defineEditorCommand({
	id: 'clip.trim',
	label: m.video_editor_command_trim_clip,
	scope: 'timeline',
	description:
		'Shorten or extend the start or end edge of itemId to sequence frame up to available source (also trims linked companions). Fails with the furthest reachable frame if blocked; pass ripple: true to shift later clips and sync-locked tracks.',
	keywords: [
		'cut',
		'shorten',
		'extend',
		'lengthen',
		'untrim',
		'reveal',
		'in point',
		'out point',
		'head',
		'tail',
		'crop time',
		'cut to playhead',
		'ripple trim'
	],
	args: z.object({
		itemId: z.string().min(1),
		edge: z.enum(['start', 'end']).describe('Which edge of the clip to trim or extend'),
		frame: frame.describe('Target edge position in sequence frames'),
		ripple: z
			.boolean()
			.optional()
			.describe('Move later clips and sync-locked tracks instead of stopping at neighbours')
	}),
	run: (_ctx, args) => {
		const result = trimClip(args);
		if (!result.ok) {
			return {
				...commandFailure(result.code, result.message ?? result.code, { silent: true }),
				...(result.itemId !== undefined && { itemId: result.itemId }),
				...(result.limitFrame !== undefined && { limitFrame: result.limitFrame })
			};
		}
		const notice = result.syncLockCuts ? syncLockCutNotice(result.syncLockCuts) : undefined;
		const { trimmed, shifted = [], syncLockCuts = [] } = result;
		return {
			ok: true as const,
			trimmed,
			changed: true,
			...summarizeIds(shifted, {
				listKey: 'shifted',
				countKey: 'shiftedCount',
				sampleKey: 'shiftedSample',
				maxFull: 8,
				head: 3,
				tail: 2,
				omitEmpty: true
			}),
			...summarizeRecords(syncLockCuts, {
				listKey: 'syncLockCuts',
				countKey: 'syncLockCutCount',
				headKey: 'firstSyncLockCuts',
				tailKey: 'lastSyncLockCuts',
				maxFull: 8,
				head: 3,
				tail: 2,
				omitEmpty: true
			}),
			...(notice && { notice, tone: 'info' as const, undoable: true })
		};
	}
});

const trimToPlayheadCommand = defineEditorCommand({
	id: 'clip.trimToPlayhead',
	agent: false,
	agentReplacement: 'clip.trim',
	label: m.video_editor_trim_start_playhead,
	scope: 'timeline',
	description:
		'Shorten the start or end edge of itemId inward to the current playhead frame without moving later clips. Agents should prefer clip.trim with an explicit frame.',
	keywords: ['cut to playhead', 'shorten', 'head', 'tail'],
	args: z.object({
		itemId: z.string().min(1).optional(),
		edge: z.enum(['start', 'end']).describe('Which edge of the clip to trim to the playhead')
	}),
	enabled: (_ctx, args) => {
		const id = args.itemId ?? editorSelection.itemId;
		return (
			(id !== null && canTrimItemToPlayhead(id, args.edge)) ||
			m.video_editor_command_reason_unavailable()
		);
	},
	run: (_ctx, args) => {
		const id = args.itemId ?? editorSelection.itemId;
		return id && trimItemToPlayhead(id, args.edge)
			? { ok: true, changed: true }
			: commandFailure('rejected', m.video_editor_command_reason_unavailable(), { silent: true });
	}
});

const trimAudioToPictureCommand = defineEditorCommand({
	id: 'audio.trimToPicture',
	label: m.video_editor_trim_audio_to_picture_command,
	scope: 'timeline',
	description:
		'Trim the end of every audio clip that extends past the last frame of picture down to that picture end frame. Takes no arguments; later clips do not move.',
	keywords: ['shorten audio', 'cut music', 'tail', 'match video length', 'outro'],
	args: noArgs,
	enabled: () =>
		findAudioTail(timelineStore.items, timelineStore.tracks, timelineStore.fps) !== null ||
		m.video_editor_command_reason_unavailable(),
	run: () =>
		trimAudioToPicture()
			? { ok: true, changed: true }
			: commandFailure('rejected', m.video_editor_command_reason_unavailable(), { silent: true })
});

const reframeCommand = defineEditorCommand({
	id: 'clips.reframe',
	label: m.video_editor_reframe_command,
	scope: 'timeline',
	description:
		'Center visual clips (itemIds, or all photos and videos if omitted) to fit inside canvas (fit), fill it (fill), fit with a blurred backdrop (fit-blur), or track screen zooms (follow-focus). Returns count; clips do not move.',
	keywords: ['aspect ratio', 'vertical', 'crop', 'fill screen', 'blur background', 'resize'],
	args: z.object({
		mode: z.enum(['fit', 'fill', 'fit-blur', 'follow-focus']),
		itemIds: z
			.array(z.string().min(1))
			.optional()
			.describe('Clip ids to reframe; omit for all photos and videos')
	}),
	enabled: (_ctx, args) =>
		reframeTargets(args.itemIds).length > 0 || m.video_editor_command_reason_unavailable(),
	run: (_ctx, args) => {
		const count = reframeItems(args.mode, args.itemIds);
		return count > 0
			? {
					ok: true,
					changed: true,
					count,
					notice: count === 1 ? m.video_editor_reframed_one() : m.video_editor_reframed({ count }),
					undoable: true
				}
			: commandFailure('unchanged', m.video_editor_command_reason_unavailable(), { silent: true });
	}
});

const joinClipsCommand = defineEditorCommand({
	id: 'clip.join',
	label: labels.JOIN_ITEMS,
	scope: 'timeline',
	description:
		'Rejoin 2+ touching split pieces from the same source in itemIds into one continuous clip (including synced linked A/V pairs), without moving later clips. Returns joined ids.',
	keywords: ['merge', 'heal cut', 'combine', 'unsplit', 'stitch'],
	shortcuts: ['JOIN_ITEMS'],
	args: selectionArgs,
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (ctx, args) => {
		const joined = joinItems([...(args.itemIds ?? editorSelection.ids)]);
		if (joined.length === 0)
			return commandFailure('rejected', m.video_editor_command_reason_unavailable(), {
				silent: true
			});
		updateSelection(ctx, () => editorSelection.selectItems(joined, joined.at(-1)));
		return { ok: true, changed: true, joined };
	}
});

const linkClipsCommand = defineEditorCommand({
	id: 'clip.link',
	label: labels.LINK_AUDIO_VIDEO,
	scope: 'timeline',
	description:
		'Link 2+ clips in itemIds into one edit-linked group so moves, trims, splits and deletes act on them together. Does not move clips.',
	keywords: ['group', 'pair', 'bind', 'sync audio video'],
	shortcuts: ['LINK_AUDIO_VIDEO'],
	args: selectionArgs,
	enabled: (_ctx, args) =>
		canLinkSelection(timelineStore.items, [...(args.itemIds ?? editorSelection.ids)]) ||
		m.video_editor_command_reason_unavailable(),
	run: (ctx, args) => {
		const itemIds = [...(args.itemIds ?? editorSelection.ids)];
		if (!linkItems(itemIds))
			return commandFailure('rejected', m.video_editor_command_reason_unavailable(), {
				silent: true
			});
		const linked = expandSelectionWithLinkedItems(timelineStore.items, itemIds);
		updateSelection(ctx, () => editorSelection.selectItems(linked, linked.at(-1)));
		return { ok: true, changed: true };
	}
});

const unlinkClipsCommand = defineEditorCommand({
	id: 'clip.unlink',
	label: labels.UNLINK_AUDIO_VIDEO,
	scope: 'timeline',
	description:
		'Remove edit links for all clips in the linked groups of itemIds so video and audio can be edited independently. Does not move clips.',
	keywords: ['ungroup', 'separate', 'unbind', 'decouple'],
	shortcuts: ['UNLINK_AUDIO_VIDEO'],
	args: selectionArgs,
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (_ctx, args) =>
		unlinkItems([...(args.itemIds ?? editorSelection.ids)])
			? { ok: true, changed: true }
			: commandFailure('rejected', m.video_editor_command_reason_unavailable(), { silent: true })
});

const detachAudioCommand = defineEditorCommand({
	id: 'clip.detachAudio',
	label: m.video_editor_detach_audio,
	scope: 'timeline',
	description:
		'Split embedded audio off video clip itemId onto a new linked audio track below, keeping timing and volume identical. Returns the new audio itemId; later clips do not move.',
	keywords: ['extract audio', 'separate sound', 'split audio', 'mute video'],
	args: z.object({
		itemId: z.string().min(1).optional().describe('Video clip id with embedded audio')
	}),
	enabled: (_ctx, args) => {
		const item = timelineStore.itemById.get(args.itemId ?? editorSelection.itemId ?? '');
		return (
			(item !== undefined && canDetachAudio(item)) || m.video_editor_command_reason_unavailable()
		);
	},
	run: (ctx, args) => {
		const audioId = detachAudio(args.itemId ?? editorSelection.itemId ?? '');
		if (!audioId)
			return commandFailure('rejected', m.video_editor_command_reason_unavailable(), {
				silent: true
			});
		updateSelection(ctx, () =>
			editorSelection.selectItems(
				expandSelectionWithLinkedItems(timelineStore.items, [audioId]),
				audioId
			)
		);
		return { ok: true, changed: true, itemId: audioId };
	}
});

const repeatClipsCommand = defineEditorCommand({
	id: 'clip.repeat',
	label: m.video_editor_repeat,
	scope: 'timeline',
	description:
		'Place copies (1 to 100) of itemIds (with linked clips and internal transitions) back to back after the selection with gapSeconds between copies and optional endSeconds limit. Fails if space is occupied; returns added ids.',
	keywords: ['loop', 'tile', 'duplicate multiple', 'pattern', 'clone'],
	args: z.object({
		itemIds: ids.optional().describe('Clip ids to repeat'),
		copies: z.number().int().min(1).max(100).describe('Number of additional copies to place'),
		gapSeconds: z.number().min(0).max(3600).describe('Empty gap between copies in seconds'),
		endSeconds: z
			.number()
			.min(0)
			.optional()
			.describe('Optional timeline time in seconds all copies must end by')
	}),
	enabled: (_ctx, args) => needsSelection(args.itemIds),
	run: (ctx, args) => {
		const added = repeatItems({ ...args, itemIds: args.itemIds ?? editorSelection.ids });
		if (!added) return commandFailure('occupied', m.video_editor_repeat_blocked());
		updateSelection(ctx, () => editorSelection.selectItems(added, added.at(-1)));
		return { ok: true, changed: true, added };
	}
});

export const duplicateClipsCommand = defineEditorCommand({
	id: 'clip.duplicate',
	label: m.common_duplicate,
	scope: 'timeline',
	description:
		'Duplicate itemIds (and linked companions if includeLinked is true) either immediately after on the same track (after) or onto new tracks above at the same frame (above). Returns created ids; existing clips do not move.',
	keywords: ['copy', 'clone', 'overlay copy'],
	args: z.object({
		itemIds: ids.min(1),
		includeLinked: z.boolean().describe('Also duplicate linked companions'),
		placement: z
			.enum(['after', 'above'])
			.describe('after places on same track after clip; above creates a new track')
	}),
	run: (_ctx, args) => {
		const result = duplicateClips(args);
		return result.ok ? { ...result, changed: true } : targetFailure(result);
	}
});

const namedEasingArg = z.enum([
	'linear',
	'hold',
	'smooth',
	'ease-in',
	'ease-out',
	'snappy',
	'anticipate',
	'overshoot',
	'gentle-spring',
	'bouncy-spring',
	'snappy-spring',
	'wobbly-spring'
]);

const speedRampPointArg = z.object({
	sourceSeconds: z
		.number()
		.finite()
		.nonnegative()
		.optional()
		.describe('Point time in source seconds'),
	clipSeconds: z
		.number()
		.finite()
		.nonnegative()
		.optional()
		.describe('Point time in seconds from clip start'),
	rate: z.number().positive().max(16).describe('Playback speed multiplier (0.1 to 16)'),
	easing: namedEasingArg.optional().describe('Easing curve to next point')
});

export const setClipSpeedCommand = defineEditorCommand({
	id: 'clip.speed',
	label: m.video_editor_clip_speed,
	scope: 'timeline',
	description:
		'Set constant playback speed (rate 0.1 to 16) on itemId or itemIds in one undo step. ripple defaults to true, shifting later clips, sync-locked tracks, markers and captions; set ripple false to keep them in place. Returns clips with new starts and durations.',
	keywords: ['faster', 'slower', 'slow motion', 'timelapse', 'speed up', 'rate'],
	args: z.object({
		itemId: z.string().min(1).optional().describe('Single clip id (or pass itemIds)'),
		itemIds: ids.min(1).optional().describe('Multiple clip ids'),
		rate: z.number().positive().max(16).describe('Speed multiplier (0.1 to 16; 1 is normal)'),
		ripple: z
			.boolean()
			.optional()
			.describe('Shift later clips and sync-locked tracks; default true')
	}),
	run: (_ctx, args) => {
		const result = setClipSpeed(args);
		if (!result.ok) {
			if (result.code === 'occupied' && result.minFittingRate !== undefined) {
				return {
					...commandFailure(
						'occupied',
						m.video_editor_clip_speed_blocked_fit({ rate: result.minFittingRate.toFixed(2) }),
						{ silent: true }
					),
					minFittingRate: result.minFittingRate
				};
			}
			return targetFailure(result);
		}
		const notice = syncLockCutNotice(result.syncLockCuts);
		return {
			ok: true,
			changed: true,
			...summarizeIds(result.changed, {
				listKey: 'itemIds',
				countKey: 'changedCount',
				sampleKey: 'changedSample',
				maxFull: 50,
				head: 5,
				tail: 3
			}),
			...summarizeRecords(result.clips, {
				listKey: 'clips',
				countKey: 'clipCount',
				headKey: 'firstClips',
				tailKey: 'lastClips',
				maxFull: 50,
				head: 3,
				tail: 2
			}),
			...summarizeIds(result.shifted, {
				listKey: 'shifted',
				countKey: 'shiftedCount',
				sampleKey: 'shiftedSample',
				maxFull: 8,
				head: 3,
				tail: 2,
				omitEmpty: true
			}),
			...summarizeRecords(result.syncLockCuts, {
				listKey: 'syncLockCuts',
				countKey: 'syncLockCutCount',
				headKey: 'firstSyncLockCuts',
				tailKey: 'lastSyncLockCuts',
				maxFull: 8,
				head: 3,
				tail: 2,
				omitEmpty: true
			}),
			...(notice && { notice, tone: 'info' as const, undoable: true })
		};
	}
});

export const setClipSpeedRampCommand = defineEditorCommand({
	id: 'clip.speedRamp',
	label: m.video_editor_command_speed_ramp,
	scope: 'timeline',
	description:
		'Set a variable-speed ramp on itemId or itemIds from points ({sourceSeconds or clipSeconds, rate 0.1 to 16, optional easing}), or pass [] to clear. ripple defaults to true, moving later clips and markers. Use clip.speed for constant speed.',
	keywords: ['variable speed', 'ramping', 'slow motion', 'fast forward', 'curve', 'accelerate'],
	args: z.object({
		itemId: z.string().min(1).optional().describe('Single clip id (or pass itemIds)'),
		itemIds: ids.min(1).optional().describe('Multiple clip ids'),
		points: z
			.array(speedRampPointArg)
			.describe('Speed keyframes along clip; empty array clears ramp'),
		easing: namedEasingArg.optional().describe('Default easing curve between points'),
		ripple: z
			.boolean()
			.optional()
			.describe('Shift later clips and sync-locked tracks; default true')
	}),
	run: (_ctx, args) => {
		const result = setClipSpeedRamp(args);
		if (!result.ok) {
			return {
				...commandFailure(result.code, result.message ?? result.code, { silent: true }),
				itemId: result.itemId
			};
		}
		const notice = syncLockCutNotice(result.syncLockCuts);
		return {
			ok: true,
			changed: true,
			...summarizeIds(result.changed, {
				listKey: 'itemIds',
				countKey: 'changedCount',
				sampleKey: 'changedSample',
				maxFull: 50,
				head: 5,
				tail: 3
			}),
			...summarizeRecords(result.clips, {
				listKey: 'clips',
				countKey: 'clipCount',
				headKey: 'firstClips',
				tailKey: 'lastClips',
				maxFull: 50,
				head: 3,
				tail: 2
			}),
			...summarizeIds(result.shifted, {
				listKey: 'shifted',
				countKey: 'shiftedCount',
				sampleKey: 'shiftedSample',
				maxFull: 8,
				head: 3,
				tail: 2,
				omitEmpty: true
			}),
			...summarizeRecords(result.syncLockCuts, {
				listKey: 'syncLockCuts',
				countKey: 'syncLockCutCount',
				headKey: 'firstSyncLockCuts',
				tailKey: 'lastSyncLockCuts',
				maxFull: 8,
				head: 3,
				tail: 2,
				omitEmpty: true
			}),
			...(notice && { notice, tone: 'info' as const, undoable: true })
		};
	}
});

export const transformItemCommand = defineEditorCommand({
	id: 'item.transform',
	label: m.video_editor_property_transform,
	scope: 'preview',
	description:
		'Set x, y, width, height (canvas pixels), rotation (degrees) or opacity (0 to 1) on visual itemId. Keyed properties add a keyframe at sequence frame (default playhead); unkeyed properties change for the whole clip. Later clips do not move.',
	keywords: ['position', 'move', 'scale', 'resize', 'rotate', 'opacity', 'zoom', 'fade'],
	args: z.object({
		itemId: z.string().min(1),
		frame: frame.optional().describe('Sequence frame for keyed properties; defaults to playhead'),
		transform: z.object({
			x: z.number().finite().optional().describe('Horizontal offset in canvas pixels'),
			y: z.number().finite().optional().describe('Vertical offset in canvas pixels'),
			width: z.number().finite().positive().optional().describe('Box width in canvas pixels'),
			height: z.number().finite().positive().optional().describe('Box height in canvas pixels'),
			rotation: z.number().finite().optional().describe('Clockwise rotation in degrees'),
			opacity: z.number().min(0).max(1).optional().describe('Opacity from 0 (hidden) to 1 (opaque)')
		})
	}),
	run: (_ctx, args) => {
		const result = transformItem({ ...args, frame: args.frame ?? timelineStore.currentFrame });
		return result.ok ? { ...result, changed: true } : targetFailure(result);
	}
});

export const setClipGainCommand = defineEditorCommand({
	id: 'audio.gain',
	label: m.video_editor_clip_volume,
	scope: 'timeline',
	description:
		'Set linear volume gain (0 mute to 1 full) on one audio or video clip (itemId). Later clips do not move; use audio.ducking for automatic music ducking.',
	keywords: ['volume', 'louder', 'quieter', 'mute', 'level', 'loudness', 'sound'],
	args: z.object({
		itemId: z.string().min(1),
		gain: z.number().min(0).max(1).describe('Linear gain from 0 (muted) to 1 (100%)')
	}),
	run: (_ctx, args) => {
		const result = setClipGain(args);
		return result.ok ? { ...result, changed: true } : targetFailure(result);
	}
});

export const setClipFadesCommand = defineEditorCommand({
	id: 'clip.fades',
	label: m.video_editor_command_clip_fades,
	scope: 'timeline',
	description:
		'Set audio or visual fadeInSeconds and fadeOutSeconds on itemId (fadeInSeconds + fadeOutSeconds cannot exceed clip length). Later clips do not move.',
	keywords: ['fade in', 'fade out', 'audio fade', 'visual fade', 'opacity', 'ramp'],
	args: z.object({
		itemId: z.string().min(1),
		kind: z.enum(['audio', 'visual']).describe('Fade audio gain or visual opacity'),
		fadeInSeconds: z.number().finite().nonnegative().describe('Fade-in duration in seconds'),
		fadeOutSeconds: z.number().finite().nonnegative().describe('Fade-out duration in seconds')
	}),
	run: (_ctx, args) => {
		const result = setClipFades(args);
		return result.ok ? { ...result, changed: true } : targetFailure(result);
	}
});

/** Store-only editor commands, registered by the editor route while a project is open. */
export const timelineCommands = [
	togglePlaybackCommand,
	shuttleForwardCommand,
	shuttleReverseCommand,
	shuttlePauseCommand,
	...playheadCommands,
	...markerCommands,
	...toggleCommands,
	undoCommand,
	redoCommand,
	splitCommand,
	clearSelectionCommand,
	removeSelectedTransitionCommand,
	removeSelectedPartCommand,
	deleteSelectedMarkerCommand,
	rippleDeleteClipsCommand,
	deleteClipsCommand,
	copyClipsCommand,
	cutClipsCommand,
	pasteClipsCommand,
	createCompoundCommand,
	addControllerCommand,
	dissolveCompoundCommand,
	reverseClipsCommand,
	addCrossfadeCommand,
	applyTransitionCommand,
	copyGradeCommand,
	pasteGradeCommand,
	addTextCommand,
	addAdjustmentLayerCommand,
	moveClipCommand,
	trimClipCommand,
	duplicateClipsCommand,
	repeatClipsCommand,
	trimToPlayheadCommand,
	trimAudioToPictureCommand,
	reframeCommand,
	joinClipsCommand,
	linkClipsCommand,
	unlinkClipsCommand,
	detachAudioCommand,
	setClipSpeedCommand,
	setClipSpeedRampCommand,
	transformItemCommand,
	setClipGainCommand,
	setClipFadesCommand,
	...timerCommands,
	...timelineToolCommands
];
