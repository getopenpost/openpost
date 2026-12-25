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
		'Find where recordings of the same moment line up, by listening to them. Pass the media_ids of two or more video or audio files, any mix of cameras, phones and recorders. Changes nothing on the timeline. Each source returns offset_seconds, the time on the reference file at which that file starts, drift_ppm when its clock runs fast or slow, confidence from 0 to 1, and status: matched, unsure (repeating or weak sound, with candidate_offsets_seconds to check by ear), or unmatched. Files that match only each other are listed in other_groups on their own clock. Use clips.syncBySound to move clips already on the timeline.',
	exclusive: true,
	args: z.strictObject({ mediaIds: z.array(z.string().min(1)).min(2).max(100) }),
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
		'Line up timeline clips of the same moment by their sound. Pass itemIds of two or more video or audio clips, or leave it out to use the selection. One clip stays still, a locked one when there is one, and the others move with their linked audio, to free tracks when they would collide. Separate takes are lined up among themselves. Recorders whose clock drifts more than half a frame over the clip get a tiny speed correction. Picture lands on the nearest frame, sound alone is placed exactly, and exact_start_seconds keeps the unrounded value. Each clip returns outcome, moved_frames, confidence and a problem in plain words when it was left alone. Locked tracks are never changed. One undo step.',
	exclusive: true,
	args: z.strictObject({ itemIds: itemIds.optional() }),
	enabled: (_ctx, args) =>
		syncUnits(args.itemIds ?? editorSelection.ids).length > 1 || m.video_editor_sync_select(),
	run: async (_ctx, args) => {
		const ids = [...(args.itemIds ?? editorSelection.ids)];
		const mediaIds = syncableMediaIds(ids);
		if (mediaIds.length === 0) return commandFailure('no-sound', m.video_editor_sync_none());
		const before = syncWindows(ids);
		return listening(async () => {
			const reports = syncClips(ids, await runSoundSync(mediaIds), before);
			return { ok: true as const, ...feedback(reports), clips: reports.map(clipRecord) };
		});
	}
});

const addSyncedMediaCommand = defineEditorCommand({
	id: 'media.addSynced',
	label: m.video_editor_sync_by_sound,
	scope: 'global',
	description:
		'Compare the sound of two or more media_ids and add the ones that match to the timeline already lined up, each on its own free track, starting at frame (default the playhead). Files without a sure match are not added and are listed in sources. One undo step. Use media.syncBySound first to only look.',
	exclusive: true,
	args: z.strictObject({
		mediaIds: z.array(z.string().min(1)).min(2).max(100),
		frame: z.number().int().min(0).optional()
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
		'Move the sound of audio clips by milliseconds, finer than one frame. Positive is later, negative is earlier. Pass itemIds of audio clips, or leave it out to use the selection. Linked video stays where it is. Clips on locked tracks, reversed clips and clips at a changed speed are left alone.',
	args: z.strictObject({
		itemIds: itemIds.optional(),
		milliseconds: z.number().min(-10_000).max(10_000)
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
