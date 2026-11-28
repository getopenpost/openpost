/*
 * Cutting commands merged from Quick Cut: Extract In/Out, disabled clips,
 * cuts that snap to source keyframes, gap closing, cut lists and frame
 * capture. Menus, shortcuts, the export dialog's fixes and agents all run
 * these, so the instant-export fixes behave the same everywhere.
 */
import { z } from 'zod';
import { m } from '$lib/paraglide/messages';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
import { canCloseGapAtPosition, closeGapAtPosition } from '../timeline/actions/items';
import { extractRange, setAudioStream, setClipsDisabled } from '../timeline/actions/cut-edits';
import { applyKeyframeCuts, snapFrameToKeyframe } from '../timeline/actions/keyframe-cuts';
import { insertSourceRanges } from '../timeline/actions/source-ranges';
import { effectiveMediaTracks } from '../timeline/utils/track-groups';
import { createExportableSequences } from '../export/exportable-sequences';
import { exportReasons, type KeyframeCut } from '../export/export-fixes';
import {
	CUT_LIST_FORMATS,
	CutListError,
	cutListFileExtension,
	cutListFormatForFile,
	formatCutList,
	parseCutList,
	type CutRange
} from '../export/cut-list';
import { resolvePreviewCaptureFrame } from '../preview/capture-frame';
import { timelinePreviewScrub } from '../preview/timeline-preview-scrub';
import type { Project, TimelineItem } from '../project/types';
import { shortcutCommandLabels as labels } from './shortcut-labels';
import { commandFailure, defineEditorCommand } from './types';
import { get } from 'svelte/store';

const ids = z.array(z.string().min(1));

/** The active sequence as the exporter sees it. */
export function activeSequenceProject(): Project | null {
	if (!editorSession.project) return null;
	const activeId = sequenceStore.activeSequenceId;
	return (
		createExportableSequences(
			$state.snapshot(editorSession.project),
			captureSnapshot(),
			activeId
		).find((entry) => entry.id === activeId)?.project ?? null
	);
}

function seconds(frames: number): string {
	return (frames / Math.max(1, timelineStore.fps)).toFixed(1);
}

const extractInOutCommand = defineEditorCommand({
	id: 'range.extract',
	label: labels.EXTRACT_IN_OUT,
	scope: 'timeline',
	shortcuts: ['EXTRACT_IN_OUT'],
	args: z.object({
		startFrame: z.number().int().nonnegative().optional(),
		endFrame: z.number().int().positive().optional()
	}),
	enabled: (_ctx, args) =>
		(args.startFrame ?? timelineStore.inPoint) !== null &&
		(args.endFrame ?? timelineStore.outPoint) !== null
			? true
			: m.video_editor_command_reason_set_in_out(),
	run: (ctx, args) => {
		// Marks from the UI land on keyframes while "Snap cuts to keyframes" is on; agents cut exactly.
		const snap = (frame: number) =>
			ctx.source !== 'agent' && editorSession.snapCutsToKeyframes
				? snapFrameToKeyframe(
						frame,
						timelineStore.items,
						(id) => mediaPool.get(id),
						timelineStore.fps
					)
				: frame;
		const startFrame = snap(args.startFrame ?? timelineStore.inPoint ?? 0);
		const endFrame = snap(args.endFrame ?? timelineStore.outPoint ?? 0);
		const result = extractRange({ startFrame, endFrame });
		if (!result.ok)
			return commandFailure(result.code, m.video_editor_extract_nothing(), {
				tone: 'info'
			});
		return {
			...result,
			changed: true,
			sound: 'delete' as const,
			notice: m.video_editor_extract_done({
				seconds: seconds(endFrame - startFrame)
			})
		};
	}
});

const toggleDisabledCommand = defineEditorCommand({
	id: 'clip.toggleDisabled',
	label: labels.TOGGLE_CLIP_ENABLED,
	scope: 'timeline',
	shortcuts: ['TOGGLE_CLIP_ENABLED'],
	args: z.object({ itemIds: ids.optional(), disabled: z.boolean().optional() }),
	enabled: (_ctx, args) =>
		(args.itemIds ?? editorSelection.ids).length > 0 || m.video_editor_command_reason_select_clip(),
	run: (_ctx, args) => {
		const result = setClipsDisabled({
			itemIds: args.itemIds ?? editorSelection.ids,
			disabled: args.disabled
		});
		if (!result.ok)
			return {
				...commandFailure(result.code, result.code, { silent: true }),
				itemId: result.itemId
			};
		return {
			...result,
			changed: true,
			sound: result.disabled ? ('toggleOff' as const) : ('toggleOn' as const)
		};
	}
});

const keyframeCut = z.object({
	itemId: z.string().min(1),
	edge: z.enum(['start', 'end']),
	sourceSeconds: z.number().finite().nonnegative(),
	deltaFrames: z.number().int(),
	deltaSeconds: z.number().finite().optional()
});

/** The keyframe snaps that would make the active sequence export instantly. */
async function plannedKeyframeCuts(): Promise<KeyframeCut[]> {
	const project = activeSequenceProject();
	if (!project) return [];
	const { planExport } = await import('../export/export-plan');
	const plan = await planExport(
		project,
		{ format: 'mp4', subtitleMode: 'sidecar' },
		mediaPool.mediaList
	);
	return exportReasons(plan, Number.POSITIVE_INFINITY).flatMap((reason) =>
		reason.kind === 'cuts' ? reason.cuts : []
	);
}

const snapCutsCommand = defineEditorCommand({
	id: 'cuts.snapToKeyframes',
	label: m.video_editor_snap_cuts_command,
	scope: 'timeline',
	args: z.object({ cuts: z.array(keyframeCut).max(500).optional() }),
	run: async (_ctx, args) => {
		const cuts =
			args.cuts?.map((cut) => ({
				...cut,
				deltaSeconds: cut.deltaSeconds ?? 0
			})) ?? (await plannedKeyframeCuts());
		const result = applyKeyframeCuts(cuts);
		if (!result.ok)
			return {
				...commandFailure(result.code, m.video_editor_snap_cuts_nothing(), {
					tone: 'info'
				}),
				itemId: result.itemId
			};
		return {
			...result,
			changed: true,
			notice: m.video_editor_snap_cuts_done({ count: cuts.length })
		};
	}
});

const toggleKeyframeSnapCommand = defineEditorCommand({
	id: 'snapping.toggleKeyframeCuts',
	agent: false,
	label: m.video_editor_snap_cuts_command,
	scope: 'timeline',
	args: z.object({ enabled: z.boolean().optional() }),
	run: (_ctx, args) => {
		const enabled = args.enabled ?? !editorSession.snapCutsToKeyframes;
		editorSession.setSnapCutsToKeyframes(enabled);
		return {
			ok: true,
			enabled,
			sound: enabled ? ('toggleOn' as const) : ('toggleOff' as const)
		};
	}
});

/** The lowest visible video track with a closable gap at `frame`. */
function gapTrackAt(frame: number): string | undefined {
	return effectiveMediaTracks(timelineStore.tracks)
		.filter((track) => track.kind === 'video' && track.visible !== false)
		.toSorted((left, right) => right.order - left.order)
		.find((track) => canCloseGapAtPosition(track.id, frame))?.id;
}

const closeGapCommand = defineEditorCommand({
	id: 'gap.close',
	label: m.video_editor_close_gap,
	scope: 'timeline',
	args: z.object({
		frame: z.number().int().nonnegative(),
		trackId: z.string().min(1).optional()
	}),
	enabled: (_ctx, args) =>
		(args.trackId
			? canCloseGapAtPosition(args.trackId, args.frame)
			: gapTrackAt(args.frame) !== undefined) || m.video_editor_close_gap_unavailable(),
	run: (_ctx, args) => {
		const trackId = args.trackId ?? gapTrackAt(args.frame);
		if (!trackId || !closeGapAtPosition(trackId, args.frame))
			return commandFailure('no-gap', m.video_editor_close_gap_unavailable(), {
				tone: 'info'
			});
		return { ok: true, changed: true, trackId };
	}
});

/** The media a cut list applies to: the selected clip's source, else the first video in use. */
function cutListMediaId(): string | undefined {
	const selected = editorSelection.ids
		.map((id) => timelineStore.itemById.get(id))
		.find((item) => item?.mediaId && (item.type === 'video' || item.type === 'audio'));
	if (selected?.mediaId) return selected.mediaId;
	const inUse = timelineStore.items.find((item) => item.type === 'video' && item.mediaId);
	return (
		inUse?.mediaId ??
		mediaPool.mediaList.find((media) => !media.tags.includes('image') && media.duration > 0)?.id
	);
}

function cutListFailure(error: CutListError) {
	const message =
		error.code === 'empty'
			? m.video_editor_cut_list_empty()
			: error.code === 'unclosed-quote'
				? m.video_editor_cut_list_unclosed()
				: error.code === 'outside'
					? m.video_editor_cut_list_outside({ row: error.row ?? 0 })
					: error.code === 'too-short'
						? m.video_editor_cut_list_too_short({ row: error.row ?? 0 })
						: m.video_editor_cut_list_invalid_row({ row: error.row ?? 0 });
	return commandFailure(`cut-list-${error.code}`, message, { tone: 'error' });
}

async function pickCutListFile(): Promise<File | null> {
	const input = document.createElement('input');
	input.type = 'file';
	input.accept = '.csv,.tsv,.txt,.srt,text/csv,text/plain';
	return new Promise((resolve) => {
		input.addEventListener('change', () => resolve(input.files?.[0] ?? null), {
			once: true
		});
		input.addEventListener('cancel', () => resolve(null), { once: true });
		input.click();
	});
}

const importCutListCommand = defineEditorCommand({
	id: 'cutList.import',
	exclusive: true,
	label: m.video_editor_cut_list_import,
	scope: 'timeline',
	args: z.object({
		text: z.string().max(1_000_000).optional(),
		format: z.enum(CUT_LIST_FORMATS).optional(),
		mediaId: z.string().min(1).optional()
	}),
	enabled: () => cutListMediaId() !== undefined || m.video_editor_cut_list_no_media(),
	run: async (ctx, args) => {
		const media = mediaPool.get(args.mediaId ?? cutListMediaId() ?? '');
		if (!media) return commandFailure('missing-media', m.video_editor_cut_list_no_media());
		let text = args.text;
		let format = args.format;
		if (text === undefined) {
			if (ctx.source === 'agent') return commandFailure('missing-text', 'text is required');
			const file = await pickCutListFile();
			if (!file) return commandFailure('cancelled', '', { silent: true });
			text = await file.text();
			format ??= cutListFormatForFile(file.name);
		}
		let ranges: CutRange[];
		try {
			ranges = parseCutList(text, format ?? 'csv-timecode', media.duration);
		} catch (error) {
			if (error instanceof CutListError) return cutListFailure(error);
			throw error;
		}
		const result = insertSourceRanges(media, ranges);
		if (ctx.source !== 'agent') editorSelection.selectItems(result.itemIds);
		return {
			ok: true,
			changed: true,
			itemIds: result.itemIds,
			notice: m.video_editor_cut_list_imported({
				count: result.itemIds.length
			})
		};
	}
});

/** The clips a cut list describes: enabled video clips on visible tracks, in timeline order. */
function cutListClips(): TimelineItem[] {
	const visible = new Set(
		effectiveMediaTracks(timelineStore.tracks)
			.filter((track) => track.visible !== false)
			.map((track) => track.id)
	);
	const media = timelineStore.items.filter(
		(item) => item.type === 'video' && !item.disabled && visible.has(item.trackId)
	);
	const fallback =
		media.length > 0 ? media : timelineStore.items.filter((item) => item.type === 'audio');
	return fallback.toSorted((left, right) => left.from - right.from);
}

function sourceRange(item: TimelineItem): CutRange {
	const fps = timelineStore.fps;
	const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
	const start = (item.sourceStart ?? 0) / sourceFps;
	return {
		start,
		end: start + (item.durationInFrames / fps) * (item.speed ?? 1),
		name: item.label
	};
}

const exportCutListCommand = defineEditorCommand({
	id: 'cutList.export',
	agent: false,
	label: m.video_editor_cut_list_export,
	scope: 'timeline',
	args: z.object({
		format: z.enum(CUT_LIST_FORMATS).default('csv-timecode')
	}),
	enabled: () => cutListClips().length > 0 || m.video_editor_cut_list_no_clips(),
	run: (ctx, args) => {
		const text = formatCutList(cutListClips().map(sourceRange), args.format, (index) =>
			m.video_editor_cut_list_clip_name({ number: index + 1 })
		);
		if (ctx.source !== 'agent') {
			const base = (editorSession.project?.name ?? 'cut-list').replace(/[\\/:*?"<>|]+/gu, '-');
			const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = `${base}.${cutListFileExtension(args.format)}`;
			anchor.click();
			setTimeout(() => URL.revokeObjectURL(url), 1_000);
		}
		return { ok: true, text, format: args.format };
	}
});

function captureFrameNumber(): number {
	return resolvePreviewCaptureFrame({
		currentFrame: timelineStore.currentFrame,
		previewFrame: get(timelinePreviewScrub).frame,
		isPlaying: editorSession.isPlaying
	});
}

const saveFrameCommand = defineEditorCommand({
	id: 'preview.saveFrame',
	agent: false,
	label: m.video_editor_save_frame,
	scope: 'preview',
	args: z.object({ format: z.enum(['png', 'jpeg']).default('png') }),
	enabled: () => editorSession.project !== null || m.video_editor_command_reason_unavailable(),
	run: async (_ctx, args) => {
		const project = activeSequenceProject();
		if (!project) return commandFailure('no-project', m.video_editor_frame_save_failed());
		const { captureTimelineFrame, downloadFile } = await import('../preview/frame-capture');
		const file = await captureTimelineFrame(
			project,
			captureFrameNumber(),
			args.format,
			sequenceStore.activeDurationInFrames
		);
		downloadFile(file, file.name);
		return {
			ok: true,
			fileName: file.name,
			notice: m.video_editor_frame_downloaded({ name: file.name })
		};
	}
});

const copyFrameCommand = defineEditorCommand({
	id: 'preview.copyFrame',
	agent: false,
	label: m.video_editor_copy_frame,
	scope: 'preview',
	args: z.object({}),
	enabled: () => editorSession.project !== null || m.video_editor_command_reason_unavailable(),
	run: async () => {
		const project = activeSequenceProject();
		if (!project) return commandFailure('no-project', m.video_editor_frame_save_failed());
		const { captureTimelineFrame, copyFrameToClipboard } = await import('../preview/frame-capture');
		const file = await captureTimelineFrame(
			project,
			captureFrameNumber(),
			'png',
			sequenceStore.activeDurationInFrames
		);
		await copyFrameToClipboard(file);
		return { ok: true, notice: m.video_editor_frame_copied() };
	}
});

const sourceTrackCommand = defineEditorCommand({
	id: 'clip.sourceTrack',
	label: m.video_editor_source_track,
	scope: 'timeline',
	args: z.object({
		itemIds: ids.min(1),
		/** Index among the file's audio streams; null plays the primary stream. */
		audioStreamIndex: z.number().int().nonnegative().max(64).nullable()
	}),
	run: (_ctx, args) => {
		const items = args.itemIds.map((id) => timelineStore.itemById.get(id));
		const missing = args.itemIds.find((_, index) => !items[index]);
		if (missing)
			return { ...commandFailure('missing', 'missing', { silent: true }), itemId: missing };
		setAudioStream(args.itemIds, args.audioStreamIndex ?? undefined);
		return { ok: true, changed: true, itemIds: args.itemIds };
	}
});

export const cutCommands = [
	sourceTrackCommand,
	extractInOutCommand,
	toggleDisabledCommand,
	snapCutsCommand,
	toggleKeyframeSnapCommand,
	closeGapCommand,
	importCutListCommand,
	exportCutListCommand,
	saveFrameCommand,
	copyFrameCommand
];
