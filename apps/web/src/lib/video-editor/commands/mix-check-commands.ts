/**
 * Audio mix check and mixer volume commands, shared by the Audio Mixer panel
 * and AI agents via `video_edit`.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { setMixerMaster, setMixerTrackPreviewGain } from '../audio/audio-mixer';
import { checkSequenceMix } from '../audio/mix-check';
import { MIXER_MAX_DB, MIXER_MIN_DB, mixerDbToGain } from '../audio/mixer-utils';
import { editorSession } from '../editor.svelte';
import { createExportableSequences } from '../export/exportable-sequences';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { captureSourceTranscriptStorage } from '../workspace-fs/source-transcripts';
import { commandFailure, defineEditorCommand } from './types';

function activeSequenceProject() {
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

export const masterVolumeCommand = defineEditorCommand({
	id: 'audio.masterVolume',
	label: m.video_editor_mixer_master_volume,
	scope: 'timeline',
	description:
		'Set the master output bus volume in decibels (-60 to 12 dB, 0 is unity). Optional muted switches master mute. One undo step.',
	args: z.strictObject({
		volumeDb: z.number().finite().min(MIXER_MIN_DB).max(MIXER_MAX_DB),
		muted: z.boolean().optional()
	}),
	run: (_ctx, args) => {
		const roundedDb = Math.round(args.volumeDb * 10) / 10;
		const nextMuted = args.muted ?? timelineStore.masterMuted;
		if (roundedDb === timelineStore.masterVolumeDb && nextMuted === timelineStore.masterMuted) {
			return { ok: true as const, volumeDb: roundedDb, muted: nextMuted, changed: false };
		}
		commandHistory.execute(
			{ type: 'UPDATE_MASTER_VOLUME', payload: { volumeDb: roundedDb } },
			() => {
				timelineStore._setMasterVolumeDb(roundedDb);
				if (args.muted !== undefined) timelineStore._setMasterMuted(nextMuted);
			}
		);
		setMixerMaster(roundedDb, nextMuted);
		return { ok: true as const, volumeDb: roundedDb, muted: nextMuted, changed: true };
	}
});

export const trackVolumeCommand = defineEditorCommand({
	id: 'audio.trackVolume',
	label: m.video_editor_mixer_track_volume_command,
	scope: 'timeline',
	description:
		'Set one audio or video track fader in decibels (-60 to 12 dB, 0 is unity). Rejects locked tracks. One undo step.',
	args: z.strictObject({
		trackId: z.string().min(1),
		volumeDb: z.number().finite().min(MIXER_MIN_DB).max(MIXER_MAX_DB)
	}),
	run: (_ctx, args) => {
		const track = timelineStore.tracks.find((candidate) => candidate.id === args.trackId);
		if (!track) return commandFailure('missing', m.video_editor_command_reason_unavailable());
		if (isTrackEffectivelyLocked(track.id, timelineStore.tracks)) {
			return {
				...commandFailure('locked', m.video_editor_mixer_track_locked()),
				itemId: track.id
			};
		}
		const roundedDb = Math.round(args.volumeDb * 10) / 10;
		const gain = mixerDbToGain(roundedDb);
		commandHistory.execute(
			{ type: 'UPDATE_TRACK_VOLUME', payload: { trackId: track.id, volumeDb: roundedDb } },
			() =>
				timelineStore._setTracks(
					timelineStore.tracks.map((candidate) =>
						candidate.id === track.id ? { ...candidate, volume: gain } : candidate
					)
				)
		);
		setMixerTrackPreviewGain(track.id, gain);
		return { ok: true as const, trackId: track.id, volumeDb: roundedDb, changed: true };
	}
});

export const checkMixCommand = defineEditorCommand({
	id: 'audio.checkMix',
	label: m.video_editor_mixer_check_mix,
	scope: 'timeline',
	description:
		'Measure the finished audio mix of the active sequence or a frame range without changing the project. Reports integrated loudness (LUFS), true peak (dBTP), clipping, sudden loudness jumps, silent channels, and speech against music level where both play. Choose target social (-14 LUFS, default) or broadcast (-23 LUFS), or pass targetLufs, and apply the returned commands in video_edit to reach the target.',
	exclusive: true,
	args: z.strictObject({
		target: z.enum(['social', 'broadcast']).optional(),
		targetLufs: z.number().finite().min(-36).max(-6).optional(),
		startFrame: z.number().int().min(0).optional(),
		endFrame: z.number().int().min(1).optional()
	}),
	enabled: () => editorSession.project !== null || m.video_editor_command_reason_unavailable(),
	run: async (_ctx, args) => {
		const project = activeSequenceProject();
		if (!project) return commandFailure('missing', m.video_editor_command_reason_unavailable());
		if (
			args.startFrame !== undefined &&
			args.endFrame !== undefined &&
			args.endFrame <= args.startFrame
		) {
			return commandFailure('invalid', 'endFrame must be greater than startFrame');
		}
		try {
			const report = await checkSequenceMix(project, {
				target: args.target,
				targetLufs: args.targetLufs,
				startFrame: args.startFrame,
				endFrame: args.endFrame,
				transcriptStorage: captureSourceTranscriptStorage(editorSession.storageWorkspaceId)
			});
			return {
				ok: true as const,
				changed: false,
				...report
			};
		} catch (error) {
			if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
			return commandFailure('failed', toUserMessage(error, m.video_editor_mixer_check_failed()));
		}
	}
});

export const mixCheckCommands = [masterVolumeCommand, trackVolumeCommand, checkMixCommand];
