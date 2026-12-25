/* Lining recordings up by their sound: the answer alone, the edit, and a fine nudge. */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import type { MatchedSource } from '../audio/sync/match-recordings';
import { runSoundSync } from '../audio/sync/run-sound-sync';
import { editorSelection } from '../editor-selection.svelte';
import { mediaPool } from '../media/pool.svelte';
import {
	nudgeSound,
	placeSyncedMedia,
	syncClips,
	syncUnits,
	syncableMediaIds,
	syncWindows,
	type SyncClipOutcome,
	type SyncClipReport
} from '../timeline/actions/sync-clips';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { MAX_ANGLES } from './multicam-commands';
import { commandFailure, defineEditorCommand, type EditorCommandFailure } from './types';

const itemIds = z.array(z.string().min(1)).min(1).max(500);

/** Cancelling is the person's own choice, so it needs no message. */
async function listening<Answer>(
	run: () => Promise<Answer>
): Promise<Answer | EditorCommandFailure> {
	try {
		return await run();
	} catch (error) {
		if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
		return commandFailure('failed', toUserMessage(error, m.video_editor_sync_failed()));
	}
}

/** "3 clips lined up. 1 with no matching sound." */
function summary(count: (outcome: SyncClipOutcome) => number, aligned: number): string {
	const parts = [
		aligned > 0 ? m.video_editor_sync_done({ count: aligned }) : m.video_editor_sync_none()
	];
	const missing = count('unmatched') + count('no-sound');
	if (missing > 0 && aligned > 0) parts.push(m.video_editor_sync_unmatched({ count: missing }));
	if (count('unsure') > 0) parts.push(m.video_editor_sync_unsure({ count: count('unsure') }));
	if (count('locked') > 0) parts.push(m.video_editor_sync_locked({ count: count('locked') }));
	const skipped = count('speed') + count('changed');
	if (skipped > 0) parts.push(m.video_editor_sync_skipped({ count: skipped }));
	return parts.join(' ');
}

function feedback(reports: SyncClipReport[]) {
	const count = (outcome: SyncClipOutcome) =>
		reports.filter((report) => report.outcome === outcome).length;
	const moved = count('moved');
	const aligned = moved + count('kept');
	return {
		aligned,
		changed: moved > 0,
		undoable: moved > 0,
		notice: summary(count, aligned),
		tone: aligned === reports.length ? ('success' as const) : ('info' as const)
	};
}

/** Lined up cameras all play their sound at once until one of them is chosen at a time. */
function cutBetween(itemIds: readonly string[]) {
	const clips = itemIds.flatMap((id) => timelineStore.itemById.get(id) ?? []);
	const cameras = clips.filter((item) => item.type === 'video' && !item.multicam);
	if (cameras.length < 2 || cameras.length > MAX_ANGLES) return {};
	return {
		next: {
			commandId: 'multicam.create',
			label: m.video_editor_multicam_make(),
			args: { itemIds: clips.map(({ id }) => id) }
		}
	};
}

const round = (value: number, digits: number) => Number(value.toFixed(digits));

function sourceRecord(source: MatchedSource) {
	return {
		media_id: source.mediaId,
		status: source.status,
		offset_seconds: round(source.offsetSeconds, 4),
		drift_ppm: round(source.driftPpm, 1),
		confidence: round(source.confidence, 2),
		...(source.candidates && {
			candidate_offsets_seconds: source.candidates.map((offset) => round(offset, 4))
		})
	};
}

function clipRecord(report: SyncClipReport) {
	return {
		item_id: report.itemId,
		media_id: report.mediaId,
		outcome: report.outcome,
		moved_frames: report.movedFrames,
		moved_seconds: round(report.movedFrames / timelineStore.fps, 4),
		...(report.exactStartSeconds !== undefined && {
			exact_start_seconds: round(report.exactStartSeconds, 4)
		}),
		...(report.confidence !== undefined && { confidence: round(report.confidence, 2) }),
		...(report.speed !== undefined && { speed: report.speed }),
		...(report.candidateStartSeconds && {
			candidate_start_seconds: report.candidateStartSeconds.map((start) => round(start, 4))
		}),
		...(report.problem && { problem: report.problem })
	};
}

const syncMediaCommand = defineEditorCommand({
	id: 'media.syncBySound',
	label: m.video_editor_sync_by_sound,
	scope: 'global',
	description:
		'Compute audio sync offsets for 2 to 100 mediaIds without changing the timeline. Returns reference_media_id, per-source offset_seconds, drift_ppm, confidence (0 to 1), status (matched, unsure, unmatched) and other_groups. Use clips.syncBySound for timeline clips.',
	keywords: ['synchronize', 'align', 'offset', 'drift', 'audio', 'multicam', 'double system'],
	exclusive: true,
	args: z.strictObject({
		mediaIds: z.array(z.string().min(1)).min(2).max(100).describe('Project media ids to compare')
	}),
	run: async (_ctx, args) => {
		const missing = args.mediaIds.filter((id) => !mediaPool.get(id));
		if (missing.length > 0)
			return commandFailure('missing_source', `Media not in this project: ${missing.join(', ')}`);
		return listening(async () => {
			const result = await runSoundSync(args.mediaIds);
			return {
				ok: true as const,
				reference_media_id: result.referenceMediaId,
				sources: result.sources.map(sourceRecord),
				...(result.otherGroups.length > 0 && {
					other_groups: result.otherGroups.map((group) => ({
						reference_media_id: group.referenceMediaId,
						sources: group.sources.map(sourceRecord)
					}))
				})
			};
		});
	}
});

export const syncClipsCommand = defineEditorCommand({
	id: 'clips.syncBySound',
	label: m.video_editor_sync_by_sound,
	scope: 'timeline',
	description:
		'Align 2+ timeline clips (itemIds) of the same moment by sound in one undo step, moving clips and linked audio to free tracks when needed and applying small drift speed corrections. Locked tracks stay fixed; returns per-clip outcome and moved_frames.',
	keywords: ['synchronize', 'align', 'line up', 'audio', 'cameras', 'recorder', 'microphone'],
	exclusive: true,
	args: z.strictObject({
		itemIds: itemIds.optional().describe('Timeline clip ids to align (pass at least 2)')
	}),
	enabled: (_ctx, args) =>
		syncUnits(args.itemIds ?? editorSelection.ids).length > 1 || m.video_editor_sync_select(),
	run: async (_ctx, args) => {
		const ids = [...(args.itemIds ?? editorSelection.ids)];
		const mediaIds = syncableMediaIds(ids);
		if (mediaIds.length === 0) return commandFailure('no-sound', m.video_editor_sync_none());
		const before = syncWindows(ids);
		return listening(async () => {
			const reports = syncClips(ids, await runSoundSync(mediaIds), before);
			const together = reports
				.filter(({ outcome }) => outcome === 'moved' || outcome === 'kept')
				.map(({ itemId }) => itemId);
			return {
				ok: true as const,
				...feedback(reports),
				...cutBetween(together),
				clips: reports.map(clipRecord)
			};
		});
	}
});

const addSyncedMediaCommand = defineEditorCommand({
	id: 'media.addSynced',
	label: m.video_editor_sync_by_sound,
	scope: 'global',
	description:
		'Sync 2 to 100 mediaIds by sound and add matched files onto free timeline tracks starting at frame (sequence frames, default playhead) in one undo step. Unsure or unmatched files are omitted and listed in sources; use media.syncBySound to inspect first.',
	keywords: ['synchronize', 'align', 'insert', 'place', 'audio', 'multicam'],
	exclusive: true,
	args: z.strictObject({
		mediaIds: z.array(z.string().min(1)).min(2).max(100).describe('Project media ids to sync'),
		frame: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe('Sequence frame where the earliest clip starts; default playhead')
	}),
	run: async (_ctx, args) => {
		const frame = args.frame ?? timelineStore.currentFrame;
		const missing = args.mediaIds.filter((id) => !mediaPool.get(id));
		if (missing.length > 0)
			return commandFailure('missing_source', `Media not in this project: ${missing.join(', ')}`);
		return listening(async () => {
			const result = await runSoundSync(args.mediaIds);
			const added = placeSyncedMedia(result, frame);
			const unsure = result.sources.filter(({ status }) => status === 'unsure').length;
			const left = result.sources.length - added.length - unsure;
			return {
				ok: true as const,
				itemIds: added,
				sources: result.sources.map(sourceRecord),
				changed: added.length > 0,
				undoable: added.length > 0,
				...cutBetween(added),
				tone: added.length === result.sources.length ? ('success' as const) : ('info' as const),
				notice: [
					added.length > 0
						? m.video_editor_sync_done({ count: added.length })
						: m.video_editor_sync_none(),
					...(added.length > 0 && left > 0 ? [m.video_editor_sync_unmatched({ count: left })] : []),
					...(unsure > 0 && added.length > 0 ? [m.video_editor_sync_unsure({ count: unsure })] : [])
				].join(' ')
			};
		});
	}
});

const nudgeSoundCommand = defineEditorCommand({
	id: 'audio.nudge',
	label: m.video_editor_audio_nudge,
	scope: 'timeline',
	description:
		'Shift audio clips by milliseconds (-10000 to 10000; positive later, negative earlier) for sub-frame lip sync without moving linked video or other clips. Locked, reversed and speed-changed clips are skipped; returns moved itemIds.',
	keywords: ['lip sync', 'delay', 'offset', 'shift', 'subframe', 'earlier', 'later'],
	args: z.strictObject({
		itemIds: itemIds.optional().describe('Audio clip ids to nudge'),
		milliseconds: z
			.number()
			.min(-10_000)
			.max(10_000)
			.describe('Shift in milliseconds; positive is later, negative is earlier')
	}),
	run: (_ctx, args) => {
		const moved = nudgeSound(args.itemIds ?? editorSelection.ids, args.milliseconds);
		if (moved.length === 0)
			return commandFailure('nothing', m.video_editor_audio_nudge_none(), { tone: 'info' });
		return { ok: true as const, changed: true, itemIds: moved };
	}
});

export const syncCommands = [
	syncMediaCommand,
	syncClipsCommand,
	addSyncedMediaCommand,
	nudgeSoundCommand
];
