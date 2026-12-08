/*
 * Speech commands: transcription, edit by text, cleanup and captions. The Speech panel runs
 * them through the registry and agents call the same command objects, so a cut made from the
 * panel and one made by an agent go through one code path (`transcript/speech-workflow`).
 *
 * Scope: `itemIds` names clips (or their caption layers); without it, `scope` picks the
 * selection ("clip") or every clip ("timeline", the default).
 */
import { z } from 'zod';
import { downloadBlob } from '@openpost/editor-shared/download-blob';
import { m } from '#lib/paraglide/messages.js';
import { writeClipboardText } from '#lib/clipboard.ts';
import { toUserMessage } from '#lib/errors.ts';
import { editorSettings } from '../settings/editor-settings.svelte';
import { editorSession } from '../editor.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { CAPTION_STYLE_PRESETS } from '../typography/caption-style-presets';
import { TRANSCRIPTION_MODEL_OPTIONS } from '../transcript/engine/models';
import { CLEANUP_SENSITIVITIES, type CleanupSensitivity } from '../transcript/speech-cleanup';
import {
	SHORTENED_PAUSE_SECONDS,
	type SpeechCleanupCandidate,
	type SpeechCleanupKind
} from '../transcript/speech-cleanup-candidates';
import {
	correctTranscript,
	loadTimelineTranscripts,
	removeTranscriptWords,
	restoreDeletedWords,
	timelineTranscript
} from '../transcript/timeline-transcript.svelte';
import {
	analyzeQuietRanges,
	applySpeechCleanup,
	findSpeechWords,
	formatSpeechSeconds,
	setSpeechCaptions,
	speechCaptionFile,
	speechCaptionLayers,
	speechCleanup,
	speechPlainText,
	speechScopeClipIds,
	styleSpeechCaptions,
	transcribeSpeech,
	wordsDurationSeconds,
	type SpeechCutResult
} from '../transcript/speech-workflow.svelte';
import { commandFailure, defineEditorCommand, type EditorCommandResult } from './types';

const scopeShape = {
	itemIds: z.array(z.string().min(1)).min(1).optional(),
	scope: z.enum(['clip', 'timeline']).optional()
};
const sensitivity = z.enum(CLEANUP_SENSITIVITIES).optional();

function scopeClips(args: { itemIds?: readonly string[]; scope?: 'clip' | 'timeline' }): string[] {
	return args.itemIds
		? speechScopeClipIds('clip', args.itemIds)
		: speechScopeClipIds(args.scope ?? 'timeline');
}

/** Caption files are named after the project, as exports are. */
function captionFileBaseName(): string {
	const name = (editorSession.project?.name ?? '').replace(/[\\/:*?"<>|]+/g, '-').trim();
	return name || m.video_editor_transcript();
}

function scopeWords(args: { itemIds?: readonly string[]; scope?: 'clip' | 'timeline' }) {
	return timelineTranscript(scopeClips(args));
}

function needsWords(args: { itemIds?: readonly string[]; scope?: 'clip' | 'timeline' }) {
	return scopeWords(args).length > 0 || m.video_editor_speech_reason_no_transcript();
}

function cutResult(result: SpeechCutResult): EditorCommandResult<SpeechCutResult> {
	if (result.removedSeconds <= 0)
		return commandFailure('nothing', m.video_editor_speech_nothing_removed(), { tone: 'info' });
	return {
		ok: true,
		...result,
		changed: true,
		undoable: true,
		tone: 'success',
		notice: m.video_editor_speech_removed({ duration: formatSpeechSeconds(result.removedSeconds) })
	};
}

/** Suggestions for the clips in scope, after measuring any missing quiet audio. */
async function suggestions(
	args: { itemIds?: readonly string[]; scope?: 'clip' | 'timeline' },
	level: CleanupSensitivity | undefined,
	withPauses: boolean
) {
	const clips = scopeClips(args);
	await loadTimelineTranscripts();
	const words = timelineTranscript(clips);
	const method = editorSettings.speechCleanupMethod;
	if (withPauses) await analyzeQuietRanges(new Set(words.map((word) => word.mediaId)), method);
	return speechCleanup(words, level ?? editorSettings.speechCleanupSensitivity, method);
}

function cleanupKindCommand(
	id: string,
	kind: Exclude<SpeechCleanupKind, 'pause'>,
	label: () => string
) {
	return defineEditorCommand({
		id,
		label,
		scope: 'global',
		args: z.object({ ...scopeShape, sensitivity }),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, false);
			return cutResult(applySpeechCleanup(found[kind]));
		}
	});
}

export const speechCommands = [
	defineEditorCommand({
		id: 'speech.transcribe',
		label: m.video_editor_speech_transcribe,
		scope: 'global',
		args: z.object({
			...scopeShape,
			model: z.enum(TRANSCRIPTION_MODEL_OPTIONS.map((option) => option.value)).optional(),
			/** ISO code, or empty for auto-detect. */
			language: z.string().max(8).optional(),
			/** Also make or refresh caption layers. */
			captions: z.boolean().optional(),
			/** Transcribe again even when a transcript exists. */
			force: z.boolean().optional()
		}),
		enabled: (_ctx, args) => scopeClips(args).length > 0 || m.video_editor_speech_no_clips(),
		run: async (_ctx, args) => {
			const language = args.language ?? editorSettings.defaultTranscriptionLanguage;
			const outcome = await transcribeSpeech({
				clipIds: scopeClips(args),
				selection: {
					model: args.model ?? editorSettings.defaultTranscriptionModel,
					language: language || undefined,
					quantization: editorSettings.defaultTranscriptionQuantization
				},
				captions: args.captions,
				force: args.force
			});
			if (!outcome.ok)
				return commandFailure(outcome.code, outcome.message, {
					silent: outcome.code === 'aborted'
				});
			// Missing speech is never reported as success; the panel shows the same notice.
			return {
				ok: true,
				transcribed: outcome.transcribed,
				missingSeconds: outcome.missingSeconds,
				changed: true,
				tone: outcome.missingSeconds > 0 ? ('info' as const) : ('success' as const),
				notice:
					outcome.missingSeconds > 0
						? m.video_editor_transcript_missing_speech({
								seconds: Math.round(outcome.missingSeconds)
							})
						: m.video_editor_speech_transcribed()
			};
		}
	}),
	defineEditorCommand({
		id: 'speech.removeWords',
		label: m.video_editor_speech_delete,
		scope: 'global',
		args: z.object({
			...scopeShape,
			wordIds: z.array(z.string().min(1)).min(1).optional(),
			/** A phrase to find in the transcript. */
			text: z.string().min(1).optional(),
			occurrence: z.enum(['first', 'all']).default('first'),
			/** A timeline range in seconds; words fully inside it are removed. */
			startSeconds: z.number().nonnegative().optional(),
			endSeconds: z.number().positive().optional()
		}),
		// Agents may cut before any panel has loaded the transcripts.
		prepare: () => loadTimelineTranscripts(),
		enabled: (_ctx, args) => needsWords(args),
		run: (_ctx, args) => {
			const words = findSpeechWords(scopeWords(args), args);
			if (words.length === 0)
				return commandFailure('no-words', m.video_editor_speech_reason_no_words());
			const seconds = wordsDurationSeconds(words);
			const result = removeTranscriptWords(words);
			if (result.removedItemCount === 0)
				return commandFailure('locked', m.video_editor_transcript_cut_unavailable());
			return cutResult({ removedSeconds: seconds, removedCount: words.length });
		}
	}),
	defineEditorCommand({
		id: 'speech.correctWords',
		label: m.video_editor_speech_correct,
		scope: 'global',
		args: z.object({
			wordIds: z.array(z.string().min(1)).min(1),
			text: z.string().trim().min(1)
		}),
		run: async (_ctx, args) => {
			const words = findSpeechWords(timelineTranscript(), { wordIds: args.wordIds });
			if (words.length === 0)
				return commandFailure('no-words', m.video_editor_speech_reason_no_words());
			try {
				if (!(await correctTranscript(words, args.text)))
					return commandFailure('mixed-media', m.video_editor_speech_correct_one_clip());
			} catch {
				return commandFailure('failed', m.video_editor_transcript_correct_failed());
			}
			return { ok: true, changed: true };
		}
	}),
	defineEditorCommand({
		id: 'speech.restoreWords',
		label: m.video_editor_speech_restore,
		scope: 'global',
		args: z.object({ leftItemId: z.string().min(1), rightItemId: z.string().min(1) }),
		run: (_ctx, args) =>
			restoreDeletedWords(args)
				? { ok: true, changed: true }
				: commandFailure('unavailable', m.video_editor_speech_restore_unavailable())
	}),
	cleanupKindCommand('speech.removeFillers', 'filler', m.video_editor_speech_remove_fillers),
	defineEditorCommand({
		id: 'speech.shortenPauses',
		label: m.video_editor_speech_shorten_pauses,
		scope: 'global',
		args: z.object({
			...scopeShape,
			sensitivity,
			/** Quiet kept in each pause; 0 removes pauses entirely. */
			keepSeconds: z.number().min(0).max(2).default(SHORTENED_PAUSE_SECONDS)
		}),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, true);
			return cutResult(applySpeechCleanup(found.pause, args.keepSeconds));
		}
	}),
	cleanupKindCommand('speech.removeRepeats', 'repeat', m.video_editor_speech_remove_repeats),
	defineEditorCommand({
		id: 'speech.suggestCleanup',
		label: m.video_editor_speech_review,
		scope: 'global',
		args: z.object({ ...scopeShape, sensitivity }),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, true);
			const list = (items: readonly SpeechCleanupCandidate[]) =>
				items.map(({ id, kind, sourceItemId, start, end, text, timelineFrame }) => ({
					id,
					kind,
					sourceItemId,
					start,
					end,
					text,
					timelineSeconds: timelineFrame / timelineStore.fps
				}));
			return {
				ok: true,
				fillers: list(found.filler),
				pauses: list(found.pause),
				repeats: list(found.repeat)
			};
		}
	}),
	defineEditorCommand({
		id: 'speech.cleanup',
		label: m.video_editor_speech_review,
		scope: 'global',
		args: z.object({
			...scopeShape,
			sensitivity,
			/** Suggestion ids from `speech.suggestCleanup` or the Review sheet. */
			candidateIds: z.array(z.string().min(1)).min(1),
			pauseKeepSeconds: z.number().min(0).max(2).default(SHORTENED_PAUSE_SECONDS)
		}),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, true);
			const ids = new Set(args.candidateIds);
			const chosen = [...found.filler, ...found.pause, ...found.repeat].filter((candidate) =>
				ids.has(candidate.id)
			);
			return cutResult(applySpeechCleanup(chosen, args.pauseKeepSeconds));
		}
	}),
	defineEditorCommand({
		id: 'speech.copyText',
		label: m.video_editor_speech_copy_text,
		scope: 'global',
		args: z.object(scopeShape),
		enabled: (_ctx, args) => needsWords(args),
		run: async (ctx, args) => {
			const text = speechPlainText(scopeWords(args));
			if (ctx.source === 'agent') return { ok: true, text };
			try {
				await writeClipboardText(text);
			} catch {
				return commandFailure('failed', m.interaction_copy_failed());
			}
			return { ok: true, text, notice: m.video_editor_speech_text_copied(), tone: 'success' };
		}
	}),
	defineEditorCommand({
		id: 'captions.export',
		label: m.video_editor_speech_export_captions,
		scope: 'global',
		args: z.object({ ...scopeShape, format: z.enum(['srt', 'vtt']).default('srt') }),
		enabled: (_ctx, args) => needsWords(args),
		run: (ctx, args) => {
			const content = speechCaptionFile(scopeWords(args), args.format);
			if (ctx.source !== 'agent')
				downloadBlob(
					new Blob([content], {
						type: args.format === 'vtt' ? 'text/vtt' : 'application/x-subrip'
					}),
					`${captionFileBaseName()}.${args.format}`
				);
			return { ok: true, content };
		}
	}),
	defineEditorCommand({
		id: 'captions.enable',
		label: m.video_editor_speech_captions,
		scope: 'global',
		args: z.object({ ...scopeShape, enabled: z.boolean().default(true) }),
		enabled: (_ctx, args) => !args.enabled || needsWords(args),
		run: async (_ctx, args) => {
			try {
				const count = await setSpeechCaptions(scopeClips(args), args.enabled);
				return { ok: true, count, changed: count > 0 };
			} catch (error) {
				return commandFailure(
					'failed',
					toUserMessage(error, m.video_editor_transcribe_unlock_track())
				);
			}
		}
	}),
	defineEditorCommand({
		id: 'captions.style',
		label: m.video_editor_caption_style,
		scope: 'global',
		args: z.object({
			...scopeShape,
			preset: z.enum(CAPTION_STYLE_PRESETS.map((preset) => preset.id)).optional(),
			/** Null returns to automatic line breaks. */
			wordsPerLine: z.number().int().min(1).max(12).nullable().optional(),
			maxLines: z.number().int().min(1).max(3).optional(),
			highlight: z.enum(['normal', 'karaoke']).optional(),
			activeColor: z
				.string()
				.regex(/^#[0-9a-f]{6}$/i)
				.optional(),
			activeBackground: z
				.string()
				.regex(/^#[0-9a-f]{6}$/i)
				.nullable()
				.optional()
		}),
		run: (_ctx, args) => {
			const direct = (args.itemIds ?? []).filter(
				(id) => timelineStore.itemById.get(id)?.type === 'subtitle'
			);
			const layers = direct.length
				? direct
				: speechCaptionLayers(scopeClips(args)).map((item) => item.id);
			if (layers.length === 0)
				return commandFailure('no-captions', m.video_editor_speech_reason_no_captions());
			const count = styleSpeechCaptions(layers, {
				preset: args.preset,
				wordsPerLine: args.wordsPerLine,
				maxLines: args.maxLines,
				highlight: args.highlight,
				activeColor: args.activeColor,
				activeBackground: args.activeBackground
			});
			return { ok: true, count, changed: count > 0 };
		}
	})
];
