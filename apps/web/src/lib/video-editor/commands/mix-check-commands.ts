/**
 * Audio mix check and mixer volume commands, shared by the Audio Mixer panel
 * and AI agents via `video_edit`. Heavy mix-analysis code loads dynamically
 * inside `run` so editor first load stays lean.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { setMixerMaster, setMixerTrackPreviewGain } from '../audio/audio-mixer';
import type { MixFixCommand } from '../audio/mix-check';
import { MIXER_MAX_DB, MIXER_MIN_DB, mixerDbToGain } from '../audio/mixer-utils';
import { editorCommands } from './registry';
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
	keywords: ['master', 'volume', 'gain', 'loudness', 'mute', 'mixer', 'output'],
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
	keywords: ['track', 'fader', 'volume', 'gain', 'level', 'mixer', 'music', 'voice'],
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
		'Measure the rendered sequence mix (LUFS, true peak, clipping, jumps, silent channels, speech vs music) against social (-14 LUFS) or broadcast (-23 LUFS) targets and return fix commands. Read-only.',
	keywords: [
		'mix',
		'loudness',
		'lufs',
		'true peak',
		'clipping',
		'balance',
		'ducking',
		'audio check'
	],
	exclusive: true,
	args: z.strictObject({
		target: z.enum(['social', 'broadcast']).optional(),
		targetLufs: z.number().finite().min(-36).max(-6).optional(),
		startFrame: z.number().int().min(0).optional(),
		endFrame: z.number().int().min(1).optional(),
		speechItemIds: z.array(z.string().min(1)).optional(),
		musicItemIds: z.array(z.string().min(1)).optional()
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
			const { checkSequenceMix } = await import('../audio/mix-check');
			const report = await checkSequenceMix(project, {
				target: args.target,
				targetLufs: args.targetLufs,
				startFrame: args.startFrame,
				endFrame: args.endFrame,
				speechItemIds: args.speechItemIds,
				musicItemIds: args.musicItemIds,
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

export interface ApplyMixFixesResult {
	ok: boolean;
	changed: boolean;
	error?: string;
}

/**
 * Apply all mix fix commands as one atomic undo entry, rolling back every
 * change if any step is unavailable or fails.
 */
export async function applyMixFixCommandsAtomic(
	commands: readonly MixFixCommand[]
): Promise<ApplyMixFixesResult> {
	if (commands.length === 0) return { ok: true, changed: false };
	const before = captureSnapshot();
	const { restoreSnapshot } = await import('../timeline/commands/snapshot.svelte');
	let failedReason: string | null = null;

	// Run inside one outer execute() so nested sync commands share a single undo step,
	// and fall back to manual snapshot rollback if any command returns a Promise.
	const runAll = async (): Promise<boolean> => {
		for (const step of commands) {
			const cmd = editorCommands.agentCommand(step.kind);
			if (!cmd) {
				failedReason = step.kind;
				return false;
			}
			const result = await cmd.run({ source: 'menu' }, step.args);
			if (!result.ok) {
				failedReason = result.message || step.kind;
				return false;
			}
		}
		return true;
	};

	const previousUndoLen = commandHistory.undoStack.length;
	const ok = await runAll();
	if (!ok) {
		restoreSnapshot(before, captureSnapshot().sequenceRegistry, { preserveView: true });
		// Remove any inner undo entries pushed by individual steps before rolling back.
		if (commandHistory.undoStack.length > previousUndoLen) {
			commandHistory.undoStack = commandHistory.undoStack.slice(0, previousUndoLen);
		}
		setMixerMaster(timelineStore.masterVolumeDb, timelineStore.masterMuted);
		for (const track of timelineStore.tracks) {
			setMixerTrackPreviewGain(track.id, track.volume ?? 1);
		}
		return {
			ok: false,
			changed: false,
			error: failedReason ?? m.video_editor_command_reason_unavailable()
		};
	}

	// Collapse any per-step undo entries into a single undo entry from `before`.
	if (commandHistory.undoStack.length > previousUndoLen) {
		commandHistory.undoStack = commandHistory.undoStack.slice(0, previousUndoLen);
	}
	const changed = commandHistory.addUndoEntry(
		{ type: 'FIX_AUDIO_MIX', payload: { count: commands.length } },
		before
	);
	return { ok: true, changed };
}
