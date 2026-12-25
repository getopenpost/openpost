/*
 * Timeline tools, view toggles and track commands. The toolbar, track
 * headers, menus and agents invoke these by id.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import type { EditorShortcutId } from '@openpost/editor-shared/settings';
import { previewPlaybackSettings } from '../preview/playback-settings.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import {
	addTrack,
	createTrackGroup,
	removeTrack,
	renameTrack,
	setTrackHeights,
	toggleTrackLock,
	toggleTrackMute,
	toggleTrackSolo,
	toggleTrackSyncLock,
	toggleTrackVisibility
} from '../timeline/actions/tracks';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { timelineTool, type TimelineTool } from '../timeline/stores/timeline-tool-store.svelte';
import { trackTargets } from '../timeline/stores/track-target-store.svelte';
import { TRACK_HEIGHT_PRESETS } from '../timeline/track-resize';
import { isTrackSyncLockActive } from '../timeline/utils/track-sync-lock';
import { isTrackGroup, mediaTracks, trackChildren } from '../timeline/utils/track-groups';
import { commandFailure, defineEditorCommand } from './types';

const noArgs = z.object({});
const trackId = z.string().min(1);

function toolCommand(
	id: string,
	tool: TimelineTool,
	label: () => string,
	shortcut?: EditorShortcutId
) {
	return defineEditorCommand({
		id,
		agent: false,
		label,
		scope: 'timeline',
		shortcuts: shortcut ? [shortcut] : undefined,
		args: noArgs,
		run: (ctx) => {
			// A tool's own shortcut toggles back to Select; buttons and agents set it.
			if (ctx.source === 'keyboard' && tool !== 'select') timelineTool.toggle(tool);
			else timelineTool.set(tool);
			return { ok: true };
		}
	});
}

const toolCommands = [
	toolCommand('tool.select', 'select', m.video_editor_tool_select, 'SELECTION_TOOL'),
	toolCommand('tool.blade', 'razor', m.video_editor_tool_blade, 'RAZOR_TOOL'),
	toolCommand('tool.slip', 'slip', m.video_editor_tool_slip, 'SLIP_TOOL'),
	toolCommand('tool.slide', 'slide', m.video_editor_tool_slide, 'SLIDE_TOOL'),
	toolCommand(
		'tool.rateStretch',
		'rate-stretch',
		m.video_editor_tool_rate_stretch,
		'RATE_STRETCH_TOOL'
	),
	toolCommand('tool.trackPush', 'track-push', m.video_editor_tool_track_push),
	defineEditorCommand({
		id: 'tool.exit',
		palette: false,
		agent: false,
		label: m.video_editor_tool_select,
		scope: 'timeline',
		keys: ['escape'],
		args: noArgs,
		enabled: () => timelineTool.tool !== 'select' || m.video_editor_command_reason_unavailable(),
		run: () => {
			timelineTool.set('select');
			return { ok: true };
		}
	})
];

function viewToggle(id: string, label: () => string, toggle: () => boolean) {
	return defineEditorCommand({
		id,
		agent: false,
		label,
		scope: 'timeline',
		args: noArgs,
		run: () => ({ ok: true, sound: toggle() ? ('toggleOn' as const) : ('toggleOff' as const) })
	});
}

const timelineViewCommands = [
	viewToggle('timeline.toggleAudioSkimming', m.video_editor_audio_skimming, () => {
		previewPlaybackSettings.toggleAudioSkimming();
		return previewPlaybackSettings.audioSkimmingEnabled;
	}),
	viewToggle('timeline.toggleFilmstrips', m.video_editor_settings_show_filmstrips, () => {
		editorSettings.set('showFilmstrips', !editorSettings.showFilmstrips);
		return editorSettings.showFilmstrips;
	}),
	viewToggle('timeline.toggleWaveforms', m.video_editor_settings_show_waveforms, () => {
		editorSettings.set('showWaveforms', !editorSettings.showWaveforms);
		return editorSettings.showWaveforms;
	})
];

function findTrack(id: string) {
	return timelineStore.tracks.find((track) => track.id === id);
}

function missingTrack() {
	return commandFailure('missing', m.video_editor_command_reason_unavailable());
}

const addTrackCommand = defineEditorCommand({
	id: 'track.add',
	label: m.video_editor_track_add,
	scope: 'timeline',
	description:
		'Add a new video or audio track with optional name (defaults to next V/A number) and optional position (above or below trackId; otherwise video stacks on top and audio at bottom). Returns trackId.',
	keywords: ['new', 'layer', 'channel', 'video track', 'audio track'],
	args: z.object({
		kind: z.enum(['video', 'audio']),
		name: z.string().optional().describe('Track label; defaults to next numbered name'),
		trackId: trackId.optional().describe('Anchor track id to insert next to'),
		where: z
			.enum(['above', 'below'])
			.optional()
			.describe('Placement relative to trackId; default above')
	}),
	run: (_ctx, args) => {
		const id = addTrack(
			args.kind,
			args.name,
			args.trackId ? { trackId: args.trackId, where: args.where ?? 'above' } : undefined
		);
		return { ok: true, trackId: id, changed: true };
	}
});

const removeTrackCommand = defineEditorCommand({
	id: 'track.remove',
	label: m.video_editor_track_delete,
	scope: 'timeline',
	description:
		'Delete a track and all clips on it by trackId (or ungroup if trackId is a track group). At least one media track must remain; clips on other tracks do not move.',
	keywords: ['delete', 'layer', 'ungroup'],
	args: z.object({ trackId }),
	enabled: () => mediaTracks(timelineStore.tracks).length > 1 || m.video_editor_track_keep_one(),
	run: (_ctx, args) => {
		if (!findTrack(args.trackId)) return missingTrack();
		if (trackTargets.video === args.trackId) trackTargets.set('video', null);
		if (trackTargets.audio === args.trackId) trackTargets.set('audio', null);
		return removeTrack(args.trackId)
			? { ok: true, changed: true }
			: commandFailure('unchanged', m.video_editor_track_keep_one(), { silent: true });
	}
});

const renameTrackCommand = defineEditorCommand({
	id: 'track.rename',
	label: m.video_editor_track_rename,
	scope: 'timeline',
	description: 'Rename a timeline track by trackId to a non-empty name. Does not move clips.',
	keywords: ['label', 'title', 'layer'],
	args: z.object({ trackId, name: z.string().min(1) }),
	run: (_ctx, args) => {
		if (!findTrack(args.trackId)) return missingTrack();
		return renameTrack(args.trackId, args.name)
			? { ok: true, changed: true }
			: commandFailure('unchanged', m.video_editor_command_reason_unavailable(), { silent: true });
	}
});

/** Sets track switches; each one that differs from the current state toggles. */
const setTrackCommand = defineEditorCommand({
	id: 'track.set',
	label: m.video_editor_track_more_actions,
	scope: 'timeline',
	description:
		'Set switches on a track by trackId: visible, muted, solo, locked or syncLock. Omitted switches stay unchanged; does not move clips.',
	keywords: ['mute', 'unmute', 'solo', 'lock', 'unlock', 'hide', 'show', 'sync lock'],
	args: z.object({
		trackId,
		visible: z.boolean().optional().describe('Show or hide video track'),
		muted: z.boolean().optional().describe('Mute or unmute track audio'),
		solo: z.boolean().optional().describe('Solo track audio'),
		locked: z.boolean().optional().describe('Lock or unlock edits on this track'),
		syncLock: z.boolean().optional().describe('Follow ripple edits on other tracks')
	}),
	run: (_ctx, args) => {
		const track = findTrack(args.trackId);
		if (!track) return missingTrack();
		let changed = false;
		let enabled: boolean | undefined;
		const apply = (wanted: boolean | undefined, current: boolean, toggle: () => boolean) => {
			if (wanted === undefined || wanted === current) return;
			if (toggle()) {
				changed = true;
				enabled = wanted;
			}
		};
		apply(args.visible, track.visible !== false, () => toggleTrackVisibility(track.id));
		apply(args.muted, Boolean(track.muted), () => toggleTrackMute(track.id));
		apply(args.solo, Boolean(track.solo), () => toggleTrackSolo(track.id));
		apply(args.locked, Boolean(track.locked), () => toggleTrackLock(track.id));
		apply(args.syncLock, isTrackSyncLockActive(track), () => toggleTrackSyncLock(track.id));
		if (!changed) return { ok: true };
		return {
			ok: true,
			changed: true,
			sound: enabled ? ('toggleOn' as const) : ('toggleOff' as const)
		};
	}
});

const trackHeightCommand = defineEditorCommand({
	id: 'track.setHeight',
	agent: false,
	label: m.video_editor_track_height,
	scope: 'timeline',
	args: z.object({
		/** Omit for every track. */
		trackId: trackId.optional(),
		preset: z.enum(['s', 'm', 'l'])
	}),
	run: (_ctx, args) => {
		const changed = setTrackHeights(args.trackId ?? null, TRACK_HEIGHT_PRESETS[args.preset]);
		return changed ? { ok: true, changed: true } : { ok: true };
	}
});

const targetTrackCommand = defineEditorCommand({
	id: 'track.target',
	label: m.video_editor_track_target_action,
	scope: 'timeline',
	description:
		'Toggle trackId as the default placement target for placing, pasting and source edits of its kind (video or audio). Does not move clips.',
	keywords: ['default', 'active', 'destination', 'placement'],
	args: z.object({ trackId }),
	run: (_ctx, args) => {
		const track = findTrack(args.trackId);
		if (!track || isTrackGroup(track)) return missingTrack();
		trackTargets.toggle(track);
		return { ok: true };
	}
});

const groupTracksCommand = defineEditorCommand({
	id: 'track.group',
	label: m.video_editor_track_group_selected,
	scope: 'timeline',
	description:
		'Put one or more media tracks (trackIds) into a new collapsible track group. Returns the new group trackId; clips do not move.',
	keywords: ['folder', 'organize', 'bundle', 'nest tracks'],
	args: z.object({ trackIds: z.array(trackId).min(1) }),
	run: (_ctx, args) => {
		const number = timelineStore.tracks.filter(isTrackGroup).length + 1;
		const id = createTrackGroup(args.trackIds, m.video_editor_track_group_name({ number }));
		return id
			? { ok: true, trackId: id, changed: true }
			: commandFailure('unchanged', m.video_editor_command_reason_unavailable());
	}
});

/** Clips on a track, or on every track of a group. */
export function trackClipCount(id: string): number {
	const track = findTrack(id);
	if (!track) return 0;
	const ids = isTrackGroup(track)
		? trackChildren(timelineStore.tracks, track.id).map((child) => child.id)
		: [track.id];
	return ids.reduce(
		(total, child) => total + (timelineStore.itemsByTrackId.get(child)?.length ?? 0),
		0
	);
}

const trackCommands = [
	addTrackCommand,
	removeTrackCommand,
	renameTrackCommand,
	setTrackCommand,
	trackHeightCommand,
	targetTrackCommand,
	groupTracksCommand
];

/** Tools, view toggles and track commands, registered with the timeline commands. */
export const timelineToolCommands = [...toolCommands, ...timelineViewCommands, ...trackCommands];
