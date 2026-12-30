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
import { agentTranscriptionModel, TRANSCRIPTION_MODEL_OPTIONS } from '../transcript/engine/models';
import { CLEANUP_SENSITIVITIES, type CleanupSensitivity } from '../transcript/speech-cleanup';
import {
	SHORTENED_PAUSE_SECONDS,
	type SpeechCleanupCandidate,
	SPEECH_CLEANUP_KINDS,
	type SpeechCutKind
} from '../transcript/speech-cleanup-candidates';
import {
	correctTranscript,
	loadTimelineTranscripts,
	removeTranscriptWords,
	restoreDeletedWords,
	timelineTranscript,
	transcriptCutSeconds
} from '../transcript/timeline-transcript.svelte';
import {
	analyzeQuietRanges,
	applySpeechCleanup,
	correctedWords,
	findSpeechWords,
	formatSpeechSeconds,
	loadNumberedWords,
	numberedTranscript,
	numberedWords,
	sequenceSeconds,
	setSpeechCaptions,
	speechCaptionFile,
	speechCaptionLayers,
	speechCleanup,
	speechPlainText,
	speechScopeClipIds,
	styleSpeechCaptions,
	transcribeSpeech,
	withNewJoins,
	type SpeechCutResult
} from '../transcript/speech-workflow.svelte';
import { addPauses } from '../transcript/add-pauses';
import { formatMediaDuration } from '../media/library-view';
import { commandFailure, defineEditorCommand, type EditorCommandResult } from './types';

const scopeShape = {
	itemIds: z
		.array(z.string().min(1))
		.min(1)
		.optional()
		.describe('Clip or caption layer ids to act on; omit to use scope'),
	scope: z
		.enum(['clip', 'timeline'])
		.optional()
		.describe('When itemIds is omitted, act on timeline (default) or clip')
};
const wordNumbers = z
	.string()
	.min(1)
	.describe('Word numbers such as "20-24, 31"; with several recordings "take2.mp4: 20-24"');
const sensitivity = z
	.enum(CLEANUP_SENSITIVITIES)
	.optional()
	.describe('Detection sensitivity; defaults to editor setting');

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

function cutResult(
	result: SpeechCutResult
): EditorCommandResult<SpeechCutResult & { seconds: number }> {
	const seconds = sequenceSeconds();
	if (result.removedSeconds <= 0)
		return {
			ok: true,
			...result,
			seconds,
			changed: false,
			tone: 'info',
			notice: m.video_editor_speech_nothing_removed()
		};
	return {
		ok: true,
		...result,
		seconds,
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
	return speechCleanup(words, clips, level ?? editorSettings.speechCleanupSensitivity, method);
}

function cleanupKindCommand(
	id: string,
	kind: Exclude<SpeechCutKind, 'pause'>,
	label: () => string,
	description: string,
	keywords: readonly string[]
) {
	return defineEditorCommand({
		id,
		label,
		scope: 'global',
		description,
		keywords,
		args: z.object({ ...scopeShape, sensitivity }),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, false);
			return cutResult(applySpeechCleanup(found[kind]));
		}
	});
}

/** Times named in the notice; agents get the whole list. */
const CUTS_IN_NOTICE = 5;

export const speechCommands = [
	defineEditorCommand({
		id: 'speech.transcribe',
		label: m.video_editor_speech_transcribe,
		scope: 'global',
		description:
			'Transcribe spoken words locally for itemIds or scope (clip or timeline, default timeline). Name the ISO language: it picks the best model, up to 1.2 GB to download the first time. captions also creates caption layers, force runs again. Returns every word with its number.',
		keywords: ['voice', 'speech to text', 'whisper', 'stt', 'transcript', 'subtitles'],
		args: z.object({
			...scopeShape,
			model: z
				.enum(TRANSCRIPTION_MODEL_OPTIONS.map((option) => option.value))
				.optional()
				.describe('Best one for the language when left out'),
			language: z
				.string()
				.max(8)
				.optional()
				.describe('ISO language code, or empty for auto-detect'),
			captions: z
				.boolean()
				.optional()
				.describe('Also create or refresh caption layers; default false'),
			force: z
				.boolean()
				.optional()
				.describe('Re-transcribe even if a transcript already exists; default false')
		}),
		enabled: (_ctx, args) => scopeClips(args).length > 0 || m.video_editor_speech_no_clips(),
		run: async (ctx, args) => {
			const language = args.language ?? editorSettings.defaultTranscriptionLanguage;
			const usual = editorSettings.defaultTranscriptionModel;
			const outcome = await transcribeSpeech({
				clipIds: scopeClips(args),
				selection: {
					model:
						args.model ??
						(ctx.source === 'agent' ? agentTranscriptionModel(usual, language) : usual),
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
			if (ctx.source === 'agent') await loadNumberedWords();
			// Missing speech is never reported as success; the panel shows the same notice.
			return {
				ok: true,
				...(ctx.source === 'agent' && numberedTranscript({ clipIds: scopeClips(args) })),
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
		palette: false,
		label: m.video_editor_speech_delete,
		scope: 'global',
		description:
			'Cut spoken words by their numbers (words: "20-24, 31"), a text phrase (occurrence first or all), or timeline startSeconds/endSeconds, and close the gaps. Numbers never change after a cut. Returns removedSeconds and joins: the words that now meet at each cut.',
		keywords: ['cut', 'delete speech', 'text based editing', 'ripple', 'transcript'],
		args: z.object({
			...scopeShape,
			words: wordNumbers.optional(),
			wordIds: z.array(z.string().min(1)).min(1).optional().describe('Word ids; words is shorter'),
			text: z.string().min(1).optional().describe('Spoken phrase to match and cut'),
			occurrence: z
				.enum(['first', 'all'])
				.default('first')
				.describe('Remove first match or all matches of text; default first'),
			startSeconds: z.number().nonnegative().optional().describe('Timeline range start in seconds'),
			endSeconds: z.number().positive().optional().describe('Timeline range end in seconds')
		}),
		// Agents may cut before any panel has loaded the transcripts.
		prepare: (args) => (args.words ? loadNumberedWords() : loadTimelineTranscripts()),
		enabled: (_ctx, args) => needsWords(args),
		run: (_ctx, args) => {
			const named = args.words ? numberedWords(args.words, scopeClips(args)) : null;
			if (named?.ok === false) return commandFailure('no-words', named.message);
			const words = named?.words ?? findSpeechWords(scopeWords(args), args);
			if (words.length === 0)
				return commandFailure('no-words', m.video_editor_speech_reason_no_words());
			const seconds = transcriptCutSeconds(words);
			const { result, joins } = withNewJoins(() => removeTranscriptWords(words));
			if (result.removedItemCount === 0)
				return commandFailure('locked', m.video_editor_transcript_cut_unavailable());
			const cut = cutResult({ removedSeconds: seconds, removedCount: words.length });
			return cut.ok ? { ...cut, joins } : cut;
		}
	}),
	defineEditorCommand({
		id: 'speech.correctWords',
		label: m.video_editor_speech_correct,
		scope: 'global',
		description:
			'Correct what the transcript says for neighbouring words (words: "36-37") without cutting video or moving clips. Updates synced captions. A text with more or fewer words renumbers the words after it, from the next request on.',
		keywords: ['fix typo', 'edit transcript', 'spelling', 'subtitles', 'rename word'],
		args: z.object({
			words: wordNumbers.optional(),
			wordIds: z.array(z.string().min(1)).min(1).optional().describe('Word ids; words is shorter'),
			text: z.string().trim().min(1).describe('Corrected replacement text')
		}),
		run: async (_ctx, args) => {
			if (args.words) await loadNumberedWords();
			const named = args.words ? numberedWords(args.words) : null;
			if (named?.ok === false) return commandFailure('no-words', named.message);
			const words =
				named?.words ?? findSpeechWords(timelineTranscript(), { wordIds: args.wordIds });
			if (words.length === 0)
				return commandFailure('no-words', m.video_editor_speech_reason_no_words());
			try {
				if (!(await correctTranscript(words, args.text)))
					return commandFailure('mixed-media', m.video_editor_speech_correct_one_clip());
			} catch {
				return commandFailure('failed', m.video_editor_transcript_correct_failed());
			}
			return { ok: true, changed: true, ...correctedWords(words) };
		}
	}),
	defineEditorCommand({
		id: 'speech.restoreWords',
		label: m.video_editor_speech_restore,
		scope: 'global',
		description:
			'Restore transcript words previously cut between two adjacent split pieces (leftItemId and rightItemId), expanding the clip back across the deleted gap. Does not ripple unrelated tracks.',
		keywords: ['uncut', 'recover', 'bring back', 'undo speech cut', 'rejoin'],
		args: z.object({
			leftItemId: z.string().min(1).describe('Clip piece immediately before the deleted words'),
			rightItemId: z.string().min(1).describe('Clip piece immediately after the deleted words')
		}),
		run: (_ctx, args) =>
			restoreDeletedWords(args)
				? { ok: true, changed: true }
				: commandFailure('unavailable', m.video_editor_speech_restore_unavailable())
	}),
	cleanupKindCommand(
		'speech.removeFillers',
		'filler',
		m.video_editor_speech_remove_fillers,
		'Automatically find and cut filler sounds of the spoken language (such as um and uh in English) in itemIds or scope (default timeline) at optional sensitivity, rippling later clips left to close gaps. Requires transcripts; use speech.suggestCleanup to preview first.',
		['um', 'uh', 'like', 'clean speech', 'cut', 'ripple']
	),
	defineEditorCommand({
		id: 'speech.shortenPauses',
		label: m.video_editor_speech_shorten_pauses,
		scope: 'global',
		description:
			'Automatically shorten silent pauses between words in itemIds or scope (default timeline) down to keepSeconds (default 0.3; 0 removes completely), rippling later clips left. Requires transcripts; returns removedSeconds and removedCount.',
		keywords: ['silence', 'dead air', 'gaps', 'breath', 'cut', 'trim silence', 'ripple'],
		args: z.object({
			...scopeShape,
			sensitivity,
			keepSeconds: z
				.number()
				.min(0)
				.max(2)
				.default(SHORTENED_PAUSE_SECONDS)
				.describe('Silence kept per pause in seconds; 0 removes completely, default 0.3')
		}),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, true);
			return cutResult(applySpeechCleanup(found.pause, args.keepSeconds));
		}
	}),
	defineEditorCommand({
		id: 'speech.addPauses',
		label: m.video_editor_speech_add_pause,
		scope: 'global',
		description:
			'Add pauses after a word (its number) or near atSeconds, never inside a word; times are from before the edit. The recording shows its own quiet moments with room sound, music and graphics go on, the rest moves later. Add them after your cuts: shortenPauses removes them.',
		keywords: [
			'pause',
			'breathing room',
			'slow down',
			'wait',
			'hold',
			'insert time',
			'insert gap',
			'silence',
			'pacing',
			'ripple'
		],
		args: z.object({
			pauses: z
				.array(
					z.object({
						afterWord: z
							.union([z.number().int().positive(), z.string().min(1)])
							.optional()
							.describe('Number of the word before the pause'),
						atSeconds: z.number().nonnegative().optional().describe('Timeline seconds'),
						seconds: z.number().min(0.1).max(30).describe('Length of the pause')
					})
				)
				.min(1)
				.max(500)
				.optional()
		}),
		run: async (_ctx, args) => {
			const result = await addPauses(
				args.pauses?.map(({ afterWord, ...pause }) => ({
					...pause,
					...(afterWord !== undefined && { afterWord: String(afterWord) })
				})) ?? [{ atSeconds: timelineStore.currentFrame / timelineStore.fps, seconds: 1 }]
			);
			if (!result.ok)
				return commandFailure(
					result.code,
					result.message ?? m.video_editor_speech_nothing_to_pause()
				);
			const { fps } = timelineStore;
			const added = result.pauses.reduce((sum, pause) => sum + pause.frames, 0) / fps;
			return {
				ok: true,
				changed: true,
				undoable: true,
				tone: 'success',
				notice: m.video_editor_speech_added({ duration: formatSpeechSeconds(added) }),
				addedSeconds: added,
				seconds: sequenceSeconds(),
				pauses: result.pauses.map(({ frame, frames, carried, slowed, ...pause }) => ({
					atSeconds: Math.round((frame / fps) * 100) / 100,
					seconds: frames / fps,
					...pause,
					...(carried.length > 0 && { stayed_up: carried }),
					...(slowed.length > 0 && { slowed })
				}))
			};
		}
	}),
	cleanupKindCommand(
		'speech.removeRepeats',
		'repeat',
		m.video_editor_speech_remove_repeats,
		'Automatically find and cut repeated words or false starts in itemIds or scope (default timeline) at optional sensitivity, rippling later clips left. Requires transcripts; use speech.suggestCleanup to review candidates first.',
		['retakes', 'stutter', 'false start', 'duplicate takes', 'cut', 'ripple']
	),
	defineEditorCommand({
		id: 'speech.suggestCleanup',
		label: m.video_editor_speech_review,
		scope: 'global',
		description:
			'Read-only scan of transcribed clips (itemIds or scope, default timeline) for fillers, pauses, repeats and sounds: heard parts without a word, such as hesitations, breaths or a missed word, with the words around them. kinds picks which to list. Pass chosen ids to speech.cleanup.',
		keywords: [
			'review',
			'find fillers',
			'find silences',
			'find pauses',
			'audit speech',
			'hesitations',
			'stutter'
		],
		args: z.object({
			...scopeShape,
			sensitivity,
			kinds: z.array(z.enum(SPEECH_CLEANUP_KINDS)).min(1).optional()
		}),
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
			const wanted = new Set(args.kinds ?? SPEECH_CLEANUP_KINDS);
			return {
				ok: true,
				...(wanted.has('filler') && { fillers: list(found.filler) }),
				...(wanted.has('pause') && { pauses: list(found.pause) }),
				...(wanted.has('repeat') && { repeats: list(found.repeat) }),
				...(wanted.has('sound') && { sounds: list(found.sound) })
			};
		}
	}),
	defineEditorCommand({
		id: 'speech.cleanup',
		label: m.video_editor_speech_review,
		scope: 'global',
		description:
			'Cut specific candidateIds returned by speech.suggestCleanup (with optional pauseKeepSeconds, default 0.3) from itemIds or scope (default timeline), rippling later clips left. Returns removedSeconds and removedCount.',
		keywords: ['apply', 'cut', 'fillers', 'pauses', 'repeats', 'silence', 'ripple'],
		args: z.object({
			...scopeShape,
			sensitivity,
			candidateIds: z
				.array(z.string().min(1))
				.min(1)
				.describe('Candidate ids returned by speech.suggestCleanup'),
			pauseKeepSeconds: z
				.number()
				.min(0)
				.max(2)
				.default(SHORTENED_PAUSE_SECONDS)
				.describe('Seconds kept in each shortened pause; default 0.3')
		}),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const found = await suggestions(args, args.sensitivity, true);
			const ids = new Set(args.candidateIds);
			const chosen = SPEECH_CLEANUP_KINDS.flatMap((kind) => found[kind]).filter((candidate) =>
				ids.has(candidate.id)
			);
			return cutResult(applySpeechCleanup(chosen, args.pauseKeepSeconds));
		}
	}),
	defineEditorCommand({
		id: 'speech.checkCuts',
		label: m.video_editor_speech_check_cuts,
		scope: 'global',
		description:
			'Read-only: listen again to the recording as cut now and list words beside a cut that are not heard as transcribed; differences are in [brackets].',
		keywords: ['verify', 'listen', 'clipped words', 'review cuts', 'compare', 'proof'],
		args: z.object({
			startSeconds: z.number().nonnegative().optional(),
			endSeconds: z.number().positive().optional()
		}),
		enabled: () => needsWords({}),
		run: async (_ctx, args) => {
			// Mixing sound is heavy code that opening the editor should not wait for.
			const { checkCuts } = await import('../transcript/check-cuts');
			const result = await checkCuts(args);
			if (!result.ok)
				return commandFailure(result.code, m.video_editor_speech_reason_no_transcript());
			const { ok: _ok, ...found } = result;
			return {
				ok: true,
				...found,
				tone: found.differences.length > 0 ? ('info' as const) : ('success' as const),
				notice:
					found.differences.length > 0
						? m.video_editor_speech_cuts_differ({
								times: found.differences
									.slice(0, CUTS_IN_NOTICE)
									.map((difference) => formatMediaDuration(difference.atSeconds))
									.join(', ')
							})
						: m.video_editor_speech_cuts_match()
			};
		}
	}),
	defineEditorCommand({
		id: 'speech.copyText',
		label: m.video_editor_speech_copy_text,
		scope: 'global',
		description:
			'Read the plain-text transcript for itemIds or scope (default timeline) and return it in text (also copies to clipboard in the UI). Read only; requires transcripts.',
		keywords: ['get transcript', 'extract text', 'script', 'words', 'export text'],
		args: z.object(scopeShape),
		enabled: (_ctx, args) => needsWords(args),
		run: (ctx, args) => {
			const text = speechPlainText(scopeWords(args));
			if (ctx.source === 'agent') return { ok: true, text };
			return writeClipboardText(text).then(
				(): EditorCommandResult<{ text: string }> => ({
					ok: true,
					text,
					notice: m.video_editor_speech_text_copied(),
					tone: 'success'
				}),
				() => commandFailure('failed', m.interaction_copy_failed())
			);
		}
	}),
	defineEditorCommand({
		id: 'captions.export',
		label: m.video_editor_speech_export_captions,
		scope: 'global',
		description:
			'Generate SRT or WebVTT subtitle text (format srt or vtt, default srt) from transcripts of itemIds or scope (default timeline) and return it in content (downloads in UI). Read only.',
		keywords: ['subtitles', 'srt', 'vtt', 'download', 'transcript'],
		args: z.object({
			...scopeShape,
			format: z.enum(['srt', 'vtt']).default('srt').describe('Subtitle file format; default srt')
		}),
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
		description:
			'Generate or turn off synced caption layers from transcripts for itemIds or scope (default timeline); enabled defaults to true. Returns count of affected layers; style them with captions.style. Later clips do not move.',
		keywords: ['subtitles', 'add captions', 'generate', 'auto captions', 'closed captions'],
		args: z.object({
			...scopeShape,
			enabled: z.boolean().default(true).describe('true to generate captions, false to remove them')
		}),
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
		description:
			'Style existing caption layers (pass subtitle itemIds, or clip itemIds/scope) with a preset (such as tiktok), wordsPerLine (1 to 12 or null for auto), maxLines (1 to 3), highlight (normal or karaoke), activeColor and activeBackground.',
		keywords: ['subtitles', 'karaoke', 'tiktok', 'font', 'highlight', 'look'],
		args: z.object({
			...scopeShape,
			preset: z
				.enum(CAPTION_STYLE_PRESETS.map((preset) => preset.id))
				.optional()
				.describe('Caption style preset id'),
			wordsPerLine: z
				.number()
				.int()
				.min(1)
				.max(12)
				.nullable()
				.optional()
				.describe('Words per caption line; null resets to auto'),
			maxLines: z
				.number()
				.int()
				.min(1)
				.max(3)
				.optional()
				.describe('Maximum simultaneous caption lines'),
			highlight: z.enum(['normal', 'karaoke']).optional().describe('Word highlight mode'),
			activeColor: z
				.string()
				.regex(/^#[0-9a-f]{6}$/i)
				.optional()
				.describe('Active spoken word #rrggbb color'),
			activeBackground: z
				.string()
				.regex(/^#[0-9a-f]{6}$/i)
				.nullable()
				.optional()
				.describe('Active word pill #rrggbb color, or null for none')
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
