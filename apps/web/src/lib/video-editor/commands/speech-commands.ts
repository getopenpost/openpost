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
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { CAPTION_STYLE_PRESETS } from '../typography/caption-style-presets';
import { agentTranscriptionModel, TRANSCRIPTION_MODEL_OPTIONS } from '../transcript/engine/models';
import { CLEANUP_SENSITIVITIES, type CleanupSensitivity } from '../transcript/speech-cleanup';
import {
	cleanupCuts,
	cleanupCutSeconds,
	isSureCut,
	type PauseKeep,
	type SpeechCleanupCandidate,
	type SpeechCleanupCandidates,
	SPEECH_CLEANUP_KINDS,
	SPEECH_CUT_KINDS,
	type SpeechCutKind
} from '../transcript/speech-cleanup-candidates';
import {
	correctTranscript,
	loadTimelineTranscripts,
	restoreDeletedWords,
	timelineTranscript
} from '../transcript/timeline-transcript.svelte';
import {
	analyzeQuietRanges,
	applySpeechCleanup,
	correctedWords,
	findSpeechWords,
	formatSpeechSeconds,
	loadNumberedWords,
	numberedTakes,
	numberedTranscript,
	numberedWords,
	longerPauses,
	playedParts,
	removeSpeechWords,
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
import { PAUSE_PACE } from '../transcript/speech-pauses';
import type { CheckCutsResult } from '../transcript/check-cuts';
import { cutFix } from '../transcript/cut-fixes';
import { loadRecordingLevels, recordingLevels } from '../transcript/recording-levels.svelte';
import { addPauses } from '../transcript/add-pauses';
import { formatMediaDuration } from '../media/library-view';
import { summarizeIds, summarizeRecords } from './reply-summary';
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

const keptSeconds = z.number().min(0).max(2);
const pauseKeepShape = z
	.union([
		keptSeconds,
		z.object({
			inside: keptSeconds.optional(),
			sentence: keptSeconds.optional(),
			topic: keptSeconds.optional()
		})
	])
	.optional()
	.describe(
		`Seconds of quiet left per pause: one number, or {inside, sentence, topic}; default ${PAUSE_PACE.inside} inside a sentence, ${PAUSE_PACE.sentence} after one, ${PAUSE_PACE.topic} at a new topic. 0.2 is a fast pace; never under 0.1`
	);

function parsePauseKeep(value: z.infer<typeof pauseKeepShape>): PauseKeep | undefined {
	return typeof value === 'object' ? { ...PAUSE_PACE, ...value } : value;
}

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
	withPauses: boolean,
	pauseKeep?: PauseKeep
) {
	const clips = scopeClips(args);
	await loadTimelineTranscripts();
	const words = timelineTranscript(clips);
	const method = editorSettings.speechCleanupMethod;
	if (withPauses) await analyzeQuietRanges(new Set(words.map((word) => word.mediaId)), method);
	return speechCleanup(
		words,
		clips,
		level ?? editorSettings.speechCleanupSensitivity,
		method,
		pauseKeep
	);
}

const roundSeconds = (seconds: number) => Math.round(seconds * 10) / 10;

/** What a choice still open looks like, for the replies of commands that leave it alone. */
function openChoices(
	repeats: readonly SpeechCleanupCandidate[],
	sounds: readonly SpeechCleanupCandidate[] = []
) {
	const open = repeats.filter((repeat) => !isSureCut(repeat)).length;
	const steps = [
		open > 0 && 'speech.suggestCleanup lists the repeats that need a choice.',
		sounds.length > 0 &&
			'speech.suggestCleanup {kinds: ["sound"]} lists voice nobody could write down, often a false start; cut one with candidateIds.'
	].filter((step) => step !== false);
	return {
		...(open > 0 && { undecided: open }),
		...(sounds.length > 0 && { sounds_without_words: sounds.length }),
		...(steps.length > 0 && { next_step: steps.join(' ') })
	};
}

/** How many cuts of a kind need no choice, and the time they take. */
function sureTotals(found: SpeechCleanupCandidates, kind: SpeechCutKind) {
	const sure = found[kind].filter(isSureCut);
	return {
		count: sure.length,
		seconds: roundSeconds(
			cleanupCutSeconds(timelineStore.items, timelineStore.fps, cleanupCuts(sure))
		)
	};
}

type HeardCuts = Omit<Extract<CheckCutsResult, { ok: true }>, 'ok'>;

/** Differences where the sound is damaged get their repair; the others are set apart. */
async function withCutFixes({ differences, ...checked }: HeardCuts) {
	const { fps } = timelineStore;
	const clipIds = speechScopeClipIds('timeline');
	const transcript = timelineTranscript(clipIds);
	await loadRecordingLevels(transcript.map((word) => word.mediaId));
	const words = Map.groupBy(transcript, (word) => word.sourceItemId);
	const clips = clipIds.flatMap((id) => timelineStore.itemById.get(id) ?? []);
	const judged = differences.map((difference) => ({
		...difference,
		fix: cutFix({
			atSeconds: difference.atSeconds,
			clips,
			fps,
			words: (id) => words.get(id) ?? [],
			levels: recordingLevels
		})
	}));
	const measured = transcript.every((word) => recordingLevels(word.mediaId));
	const misheard = judged
		.filter(({ fix }) => measured && !fix)
		.map(({ fix: _fix, ...rest }) => rest);
	const repaired = new Set<string>();
	return {
		...checked,
		// From the end, so that no repair moves the cut of the next one.
		differences: judged
			.filter(({ fix }) => fix || !measured)
			.toSorted((left, right) => right.atSeconds - left.atSeconds)
			.map(({ fix, ...rest }) => {
				const edge = fix && `${fix.args.itemId}:${fix.args.edge}`;
				if (!edge || repaired.has(edge)) return rest;
				repaired.add(edge);
				return { ...rest, fix };
			}),
		misheard
	};
}
type CutCheck = Awaited<ReturnType<typeof withCutFixes>>;

let lastCutCheck: { of: readonly unknown[]; found: CutCheck } | null = null;

/** Listening takes about a minute on a long edit, so the next page reuses it until an edit. */
async function checkedCuts(range: { startSeconds?: number; endSeconds?: number }) {
	await loadTimelineTranscripts();
	const of = [
		editorSession.project?.id,
		timelineStore.items,
		timelineStore.tracks,
		transitionsStore.list,
		sequenceStore.compositions,
		timelineTranscript()
			.map((word) => word.text)
			.join(' '),
		range.startSeconds,
		range.endSeconds
	];
	if (lastCutCheck && of.every((value, index) => value === lastCutCheck!.of[index]))
		return { ok: true as const, found: lastCutCheck.found };
	// Mixing sound is heavy code that opening the editor should not wait for.
	const { cutChecker } = await import('../transcript/check-cuts');
	const result = await cutChecker.check(range);
	if (!result.ok) return result;
	const { cuts, words, differences } = result;
	const found = await withCutFixes({ cuts, words, differences });
	lastCutCheck = { of, found };
	return { ok: true as const, found };
}

/** `12.3-14.5 | words | id`, one line per filler, pause or sound. */
function cleanupLine({ id, kind, start, end, text, timelineFrame }: SpeechCleanupCandidate) {
	const from = timelineFrame / timelineStore.fps;
	const time = `${from.toFixed(1)}-${(from + end - start).toFixed(1)}`;
	return [time, ...(kind === 'pause' ? [] : [text]), id].join(' | ');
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
			const result = cutResult(applySpeechCleanup(found[kind].filter(isSureCut)));
			return result.ok && kind === 'repeat' ? { ...result, ...openChoices(found.repeat) } : result;
		}
	});
}

/** A short recording is answered whole; a long one starts with its repeats, not with its text. */
const TRANSCRIBED_WORDS = 500;
const TRANSCRIBED_SAMPLE_WORDS = 100;

function transcribedWords(clipIds: readonly string[]) {
	const whole = numberedTranscript({ clipIds, limit: TRANSCRIBED_WORDS });
	if (whole.next_offset === undefined) return whole;
	return {
		...numberedTranscript({ clipIds, limit: TRANSCRIBED_SAMPLE_WORDS }),
		next_step:
			'speech.suggestCleanup first: it finds sentences said more than once. Read what is left with transcript_inspect.'
	};
}

/** Takes and lines one reply lists. */
const CLEANUP_PAGE = 25;

/** Times named in the notice; agents get the whole list. */
const CUTS_IN_NOTICE = 5;
/** Pauses added in one edit that are listed one by one. */
const MAX_LISTED_PAUSES = 10;

export const speechCommands = [
	defineEditorCommand({
		id: 'speech.transcribe',
		label: m.video_editor_speech_transcribe,
		scope: 'global',
		description:
			'Transcribe spoken words locally for itemIds or scope (clip or timeline, default timeline). Name the ISO language: it picks the best model, up to 1.2 GB to download the first time. captions also creates caption layers, force runs again. Returns the first words with their numbers.',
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
				...(ctx.source === 'agent' && transcribedWords(scopeClips(args))),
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
		prepare: async (args) => {
			await (args.words ? loadNumberedWords() : loadTimelineTranscripts());
			await loadRecordingLevels(timelineTranscript().map((word) => word.mediaId));
		},
		enabled: (_ctx, args) => needsWords(args),
		run: (_ctx, args) => {
			const named = args.words ? numberedWords(args.words, scopeClips(args)) : null;
			if (named?.ok === false) return commandFailure('no-words', named.message);
			const words = named?.words ?? findSpeechWords(scopeWords(args), args);
			if (words.length === 0)
				return commandFailure(
					'no-words',
					args.startSeconds === undefined && args.endSeconds === undefined
						? m.video_editor_speech_reason_no_words()
						: 'No words there. range.extract cuts any stretch, by startFrame and endFrame.'
				);
			const { result, joins } = withNewJoins(() => removeSpeechWords(words));
			if (result.removedCount === 0)
				return commandFailure('locked', m.video_editor_transcript_cut_unavailable());
			const cut = cutResult(result);
			if (!cut.ok) return cut;
			return {
				...cut,
				...summarizeIds(joins, {
					listKey: 'joins',
					countKey: 'join_count',
					sampleKey: 'joins_sample',
					inspectHint: 'transcript_inspect shows the words around the other cuts.'
				})
			};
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
		label: m.video_editor_speech_shorten_all_pauses,
		scope: 'global',
		description:
			'Shorten every pause heard, also across cuts, to keepSeconds; by default a new topic keeps a longer rest. longer_pauses lists any it had to leave.',
		keywords: ['silence', 'dead air', 'gaps', 'breath', 'cut', 'trim silence', 'ripple'],
		args: z.object({
			...scopeShape,
			sensitivity,
			keepSeconds: pauseKeepShape
		}),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			const pauseKeep = parsePauseKeep(args.keepSeconds);
			const found = await suggestions(args, args.sensitivity, true, pauseKeep);
			const played = playedParts(scopeClips(args));
			const result = cutResult(applySpeechCleanup(found.pause, { pauseKeep }));
			return result.ok ? { ...result, ...longerPauses(pauseKeep, played) } : result;
		}
	}),
	defineEditorCommand({
		id: 'speech.addPauses',
		label: m.video_editor_speech_add_pause,
		scope: 'global',
		description:
			'Make the pause after a word (its number) or near atSeconds sound seconds long, counting quiet already there. Times are from before the edit. Shows quiet moments of the recording with room sound; music and graphics go on, the rest moves later. Add after your cuts: shortenPauses removes them.',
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
						seconds: z.number().min(0.1).max(30).describe('Length people hear, in total')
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
				})) ?? [{ atSeconds: timelineStore.currentFrame / timelineStore.fps, longerBySeconds: 1 }]
			);
			if (!result.ok)
				return commandFailure(
					result.code,
					result.message ?? m.video_editor_speech_nothing_to_pause()
				);
			const { fps } = timelineStore;
			const added = result.pauses.reduce((sum, pause) => sum + pause.frames, 0) / fps;
			const pauses = result.pauses.map(({ frame, frames, heard, carried, slowed, ...pause }) => ({
				atSeconds: Math.round((frame / fps) * 100) / 100,
				seconds: Math.round((heard / fps) * 100) / 100,
				...(frames === 0 && { unchanged: 'already this long' }),
				...pause,
				...(carried?.length && { stayed_up: carried }),
				...(slowed?.length && { slowed })
			}));
			const unchanged = pauses.filter((pause) => pause.unchanged).length;
			return {
				ok: true,
				changed: added > 0,
				undoable: added > 0,
				tone: 'success',
				notice: m.video_editor_speech_added({ duration: formatSpeechSeconds(added) }),
				addedSeconds: added,
				seconds: sequenceSeconds(),
				...summarizeRecords(pauses, {
					listKey: 'pauses',
					countKey: 'pause_count',
					headKey: 'first_pauses',
					tailKey: 'last_pauses',
					maxFull: MAX_LISTED_PAUSES,
					inspectHint: 'transcript_inspect shows the words around the other pauses.'
				}),
				...(pauses.length > MAX_LISTED_PAUSES && unchanged > 0 && { unchanged_count: unchanged })
			};
		}
	}),
	cleanupKindCommand(
		'speech.removeRepeats',
		'repeat',
		m.video_editor_speech_remove_repeats,
		'Cut every take that is surely said again later, in itemIds or scope (default timeline). The last complete take stays. Doubtful ones stay too, counted in undecided: speech.suggestCleanup shows them.',
		['retakes', 'stutter', 'false start', 'duplicate takes', 'cut', 'ripple']
	),
	defineEditorCommand({
		id: 'speech.suggestCleanup',
		label: m.video_editor_speech_review,
		scope: 'global',
		description:
			'Read-only. What speech.cleanup surely cuts, and each doubtful repeat: its takes with word numbers, which stays and why. kinds lists every cut of a kind instead; sound is a heard part without a word.',
		keywords: [
			'review',
			'find fillers',
			'find silences',
			'find pauses',
			'find repeats',
			'takes',
			'audit speech',
			'hesitations',
			'stutter'
		],
		args: z.object({
			...scopeShape,
			sensitivity,
			kinds: z.array(z.enum(SPEECH_CLEANUP_KINDS)).min(1).optional(),
			offset: z.number().int().nonnegative().default(0),
			limit: z.number().int().min(1).max(100).default(CLEANUP_PAGE)
		}),
		run: async (_ctx, args) => {
			await loadNumberedWords();
			const found = await suggestions(args, args.sensitivity, true);
			const wanted = new Set(args.kinds ?? []);
			const groups =
				args.kinds && !wanted.has('repeat')
					? []
					: numberedTakes(found.repeat, scopeWords(args), wanted.has('repeat'));
			const lists = {
				takes: groups.map(({ doubtful: _doubtful, ...group }) => group),
				fillers: wanted.has('filler') ? found.filler.map(cleanupLine) : [],
				pauses: wanted.has('pause') ? found.pause.map(cleanupLine) : [],
				sounds: wanted.has('sound') ? found.sound.map(cleanupLine) : []
			};
			const end = args.offset + args.limit;
			const longest = Math.max(...Object.values(lists).map((list) => list.length));
			return {
				ok: true,
				sure: {
					fillers: sureTotals(found, 'filler'),
					pauses: sureTotals(found, 'pause'),
					repeats: sureTotals(found, 'repeat')
				},
				undecided: found.repeat.filter((repeat) => !isSureCut(repeat)).length,
				sounds_without_words: found.sound.length,
				...Object.fromEntries(
					Object.entries(lists)
						.filter(([, list]) => list.length > 0)
						.map(([name, list]) => [name, list.slice(args.offset, end)])
				),
				...(end < longest && { next_offset: end }),
				...(groups.some((group) => group.doubtful) && {
					next_step:
						'Read each take. Then one speech.cleanup cuts all that is sure: put the numbers of the other takes that go in remove, and of any that must stay in keep.'
				})
			};
		}
	}),
	defineEditorCommand({
		id: 'speech.cleanup',
		label: m.video_editor_speech_review,
		scope: 'global',
		description:
			'Cut all sure fillers, pauses and repeats in one edit, plus the word numbers in remove; those in keep stay. To use an earlier take, keep it and remove the later one. kinds or candidateIds cuts only those.',
		keywords: ['apply', 'cut', 'fillers', 'pauses', 'repeats', 'takes', 'silence', 'ripple'],
		args: z.object({
			...scopeShape,
			sensitivity,
			kinds: z.array(z.enum(SPEECH_CUT_KINDS)).min(1).optional(),
			remove: wordNumbers.optional(),
			keep: wordNumbers.optional(),
			candidateIds: z
				.array(z.string().min(1))
				.min(1)
				.optional()
				.describe('Ids from speech.suggestCleanup kinds lists; cuts only these'),
			pauseKeepSeconds: pauseKeepShape
		}),
		enabled: (_ctx, args) => needsWords(args),
		run: async (_ctx, args) => {
			if (args.remove || args.keep) await loadNumberedWords();
			const clips = scopeClips(args);
			const removed = args.remove ? numberedWords(args.remove, clips) : null;
			if (removed?.ok === false) return commandFailure('no-words', removed.message);
			const kept = args.keep ? numberedWords(args.keep, clips) : null;
			if (kept?.ok === false) return commandFailure('no-words', kept.message);
			const pauseKeep = parsePauseKeep(args.pauseKeepSeconds);
			const found = await suggestions(args, args.sensitivity, true, pauseKeep);
			const ids = args.candidateIds && new Set(args.candidateIds);
			const going = new Set(removed?.words.map((word) => word.id));
			const staying = new Set(kept?.words.map((word) => word.id));
			const both = removed?.words.find((word) => staying.has(word.id));
			if (both) return commandFailure('conflict', `Word ${both.number} is in remove and in keep.`);
			const kinds = ids ? SPEECH_CLEANUP_KINDS : (args.kinds ?? SPEECH_CUT_KINDS);
			const chosen = kinds
				.flatMap((kind) => found[kind])
				.filter((candidate) => (ids ? ids.has(candidate.id) : isSureCut(candidate)))
				.filter((candidate) => !candidate.wordIds.some((id) => staying.has(id)));
			const picked = new Set(chosen);
			const withPauses = !ids && kinds.includes('pause');
			const played = playedParts(clips);
			const result = cutResult(
				applySpeechCleanup(chosen, {
					pauseKeep: withPauses ? (pauseKeep ?? PAUSE_PACE) : pauseKeep,
					words: removed?.words,
					leave: withPauses ? [] : found.pause.filter((pause) => !picked.has(pause))
				})
			);
			if (!result.ok || ids) return result;
			const open = found.repeat.filter(
				(repeat) =>
					!repeat.wordIds.some((id) => staying.has(id)) &&
					!repeat.wordIds.every((id) => going.has(id))
			);
			return {
				...result,
				...openChoices(
					open,
					found.sound.filter((sound) => !picked.has(sound))
				),
				...(withPauses && longerPauses(pauseKeep, played))
			};
		}
	}),
	defineEditorCommand({
		id: 'speech.checkCuts',
		label: m.video_editor_speech_check_cuts,
		scope: 'global',
		description:
			'Read-only: listen again to the cut. differences are words damaged at a cut, in [brackets], each with a ready fix; in likely_misheard the sound is whole. offset gets the next page.',
		keywords: ['verify', 'listen', 'clipped words', 'review cuts', 'compare', 'proof'],
		args: z.object({
			startSeconds: z.number().nonnegative().optional(),
			endSeconds: z.number().positive().optional(),
			offset: z.number().int().nonnegative().optional(),
			limit: z.number().int().min(1).max(50).optional()
		}),
		enabled: () => needsWords({}),
		run: async (_ctx, { offset = 0, limit = 10, ...range }) => {
			const checked = await checkedCuts(range);
			if (!checked.ok)
				return commandFailure(checked.code, m.video_editor_speech_reason_no_transcript());
			const { cuts, words, differences, misheard } = checked.found;
			const next = offset + limit;
			const more = Math.max(differences.length, misheard.length) > next;
			const misheardPage = misheard.slice(offset, next);
			return {
				ok: true,
				cuts,
				words,
				...((more || offset > 0) && {
					difference_count: differences.length,
					likely_misheard_count: misheard.length
				}),
				...(more && { next_offset: next }),
				differences: differences.slice(offset, next),
				...(differences.length > 1 && {
					next_step: 'Send all fixes in one call, in this order: the last cut first.'
				}),
				...(misheardPage.length > 0 && { likely_misheard: misheardPage }),
				tone: differences.length > 0 ? ('info' as const) : ('success' as const),
				notice:
					differences.length > 0
						? m.video_editor_speech_cuts_differ({
								times: differences
									.toReversed()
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
		description: 'Read-only: the plain transcript of itemIds or scope (default timeline), in text.',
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
