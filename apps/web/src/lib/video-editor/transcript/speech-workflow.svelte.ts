/**
 * The Speech workflow behind the Speech panel and the `speech.*` and `captions.*` commands:
 * which clips a scope covers, transcription, cleanup suggestions and cuts, captions derived
 * from the transcript, and transcript files. The panel and agents call the same functions
 * (through the command registry), so a person and an agent always get the same edit.
 */
import { getLocaleTag } from '#lib/i18n.ts';
import type {
	TranscriptionModel,
	TranscriptionSelection
} from '@openpost/editor-shared/transcript';
import { analyzeAudioBlob } from '@openpost/editor-shared/audio';
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import type { TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { removeTranscriptItemRanges } from '../timeline/actions/range-removal';
import { execute } from '../timeline/commands/command-store.svelte';
import type { SourceRange } from '../timeline/source-range';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import {
	captionStylePresetById,
	resolveCaptionStylePatch,
	type CaptionStylePresetId
} from '../typography/caption-style-presets';
import { buildCuesFromWords } from './cues';
import { keepPiecesSelected } from './keep-pieces-selected';
import { formatSrt, formatVtt, type CaptionFileFormat } from './srt';
import { levelsPending, loadRecordingLevels, recordingLevels } from './recording-levels.svelte';
import { recordingAnalysisItemIds } from './recording-review';
import {
	cleanupCuts,
	cleanupCutSeconds,
	speechCleanupCandidates,
	type CleanupPauseMethod,
	type CleanupSensitivity,
	type PauseKeep,
	type SpeechCleanupCandidate,
	type SpeechCleanupCandidates
} from './speech-cleanup-candidates';
import { subtractSourceRanges, wordsInSourceWindow } from './source-transcript-model';
import { DEFAULT_TRANSCRIPTION_MODEL } from './engine/models';
import {
	keepCaptionWordsAsTranscript,
	loadTimelineTranscripts,
	timelineTranscript,
	quietCuts,
	removeTranscriptWords,
	transcriptCutSeconds,
	spokenRanges,
	transcriptWordsByMedia,
	type TranscriptSourceWord
} from './timeline-transcript.svelte';
import {
	addGeneratedSubtitleItem,
	resyncTranscriptCaptions,
	transcriptionSourceWindow
} from './transcribe-action';
import {
	recordingsWorthOnePass,
	transcriptionService,
	type TranscriptionJobView
} from './transcription-service.svelte';
import { outerCuts, type PausePart } from './speech-pauses';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames';
import type { TranscriptCuts } from './transcript-edit-model';
import {
	transcriptJoins,
	transcriptLines,
	takeGroups,
	wordsByNumber,
	type NumberedWords,
	type Renumbering
} from './word-numbers';

export type SpeechScope = 'clip' | 'timeline';

let scope = $state<SpeechScope>('timeline');

/** The Speech panel's scope; the clip menu opens the panel on one clip. */
export const speechPanel = {
	get scope(): SpeechScope {
		return scope;
	},
	set scope(next: SpeechScope) {
		scope = next;
	}
};

function isMediaClip(item: TimelineItem): boolean {
	return (item.type === 'video' || item.type === 'audio') && Boolean(item.mediaId);
}

/** Clips whose own sound plays. A camera shot or a detached video is only a picture. */
function isHeardClip(item: TimelineItem): boolean {
	return isMediaClip(item) && !(item.type === 'video' && item.audioDetached);
}

/** The clips that carry the sound of a clip: itself, or the audio that plays under its picture. */
function heardClipIds(clip: TimelineItem, items: readonly TimelineItem[]): string[] {
	if (isHeardClip(clip)) return [clip.id];
	const group = clip.multicam?.groupId;
	return items
		.filter(
			(item) =>
				item.type === 'audio' &&
				isHeardClip(item) &&
				((clip.linkedGroupId !== undefined && item.linkedGroupId === clip.linkedGroupId) ||
					(group !== undefined &&
						item.multicam?.groupId === group &&
						item.from < clip.from + clip.durationInFrames &&
						item.from + item.durationInFrames > clip.from))
		)
		.map((item) => item.id);
}

/**
 * Media clips a scope covers. "This clip" is the selected clips (a selected caption layer
 * stands for its clip, a silent picture for its sound); "Whole timeline" is every clip that is
 * heard, so a talk filmed by several cameras has its words once.
 */
export function speechScopeClipIds(
	target: SpeechScope,
	selectedIds: readonly string[] = editorSelection.ids,
	items: readonly TimelineItem[] = timelineStore.items
): string[] {
	if (target === 'timeline') return items.filter(isHeardClip).map((item) => item.id);
	const selected = new Set(selectedIds);
	const ids = new Set<string>();
	for (const item of items) {
		if (!selected.has(item.id)) continue;
		const clip =
			item.type === 'subtitle' && item.captionSource?.type === 'transcript'
				? items.find(({ id }) => id === item.captionSource?.clipId)
				: item;
		if (clip && isMediaClip(clip)) for (const id of heardClipIds(clip, items)) ids.add(id);
	}
	return [...ids];
}

/** One clip per recording whose audio the browser can decode, in timeline order. */
export function transcribableClipIds(clipIds: readonly string[]): string[] {
	const items = timelineStore.items;
	return recordingAnalysisItemIds(items, clipIds).filter((id) => {
		const media = mediaPool.get(timelineStore.itemById.get(id)?.mediaId ?? '');
		return media && media.hasAudio !== false && media.audioCodecSupported !== false;
	});
}

/** Transcription jobs running or queued for clips in scope. Reactive. */
export function speechTranscriptionJobs(clipIds: readonly string[]): TranscriptionJobView[] {
	const ids = new Set(clipIds);
	return transcriptionService.jobs.filter((job) => ids.has(job.itemId));
}

export function cancelSpeechTranscription(clipIds: readonly string[]): void {
	for (const job of speechTranscriptionJobs(clipIds))
		transcriptionService.cancelForItem(job.itemId);
}

const MODEL_LADDER: readonly TranscriptionModel[] = [
	'whisper-base',
	'whisper-small',
	'whisper-large'
];

/** The next, larger Whisper model to retry with when speech is missing from the text. */
export function largerTranscriptionModel(model: TranscriptionModel): TranscriptionModel | null {
	const index = MODEL_LADDER.indexOf(model);
	return index < 0 ? 'whisper-small' : (MODEL_LADDER[index + 1] ?? null);
}

/** Seconds of detected speech without words in the media of the clips in scope. Reactive. */
export function missingSpeechSeconds(clipIds: readonly string[]): number {
	const mediaIds = new Set(clipIds.flatMap((id) => timelineStore.itemById.get(id)?.mediaId ?? []));
	let missing = 0;
	for (const mediaId of mediaIds) {
		const coverage = transcriptionService.mediaCoverage(mediaId);
		if (coverage && !coverage.complete) missing += coverage.missingSeconds;
	}
	return missing;
}

/** The model a media file was transcribed with, for "transcribe with a larger model". */
export function transcribedModel(clipIds: readonly string[]): TranscriptionModel {
	for (const id of clipIds) {
		const mediaId = timelineStore.itemById.get(id)?.mediaId;
		const stored = mediaId ? transcriptionService.storedTranscript(mediaId) : undefined;
		if (stored) return stored.model;
	}
	return DEFAULT_TRANSCRIPTION_MODEL;
}

/** Short transcript time: m:ss, or h:mm:ss past an hour. */
export function formatSpeechTime(frame: number, fps = timelineStore.fps): string {
	const total = Math.floor(frame / Math.max(1, fps));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = String(total % 60).padStart(2, '0');
	return hours > 0
		? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
		: `${minutes}:${seconds}`;
}

export function formatSpeechSeconds(seconds: number): string {
	return new Intl.NumberFormat(getLocaleTag(), {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1
	}).format(Math.max(0, seconds));
}

export type SpeechTranscribeOutcome =
	| { ok: true; transcribed: number; missingSeconds: number }
	| { ok: false; code: 'no-speech' | 'aborted' | 'failed'; message: string };

/**
 * Transcribe every clip in scope into its media's transcript. Captions are made only when
 * asked for; clips already transcribed are skipped unless `force`.
 */
export async function transcribeSpeech(options: {
	clipIds: readonly string[];
	selection: TranscriptionSelection;
	captions?: boolean;
	force?: boolean;
}): Promise<SpeechTranscribeOutcome> {
	const ids = transcribableClipIds(options.clipIds);
	if (ids.length === 0)
		return { ok: false, code: 'no-speech', message: m.video_editor_speech_no_clips() };
	const mediaIdOf = (id: string) => timelineStore.itemById.get(id)!.mediaId!;
	const onePass = recordingsWorthOnePass(
		ids.map((id) => ({
			mediaId: mediaIdOf(id),
			seconds: timelineStore.itemById.get(id)!.durationInFrames / timelineStore.fps
		})),
		(mediaId) => mediaPool.get(mediaId)!.duration
	);
	const results = await Promise.allSettled(
		ids.map((id) =>
			transcriptionService.enqueue(id, options.selection, {
				captions: options.captions === true,
				force: options.force === true,
				wholeRecording: onePass.has(mediaIdOf(id))
			})
		)
	);
	let transcribed = 0;
	let missingSeconds = 0;
	let failure: PromiseRejectedResult | null = null;
	let aborted = false;
	for (const result of results) {
		if (result.status === 'fulfilled') {
			transcribed += 1;
			if (result.value.coverage && !result.value.coverage.complete)
				missingSeconds += result.value.coverage.missingSeconds;
		} else if (isAbortError(result.reason)) aborted = true;
		else failure ??= result;
	}
	if (transcribed > 0) {
		editorSession.scheduleAutosave();
		// Cleaning up usually comes next and needs them.
		void loadRecordingLevels(ids.map(mediaIdOf));
	}
	if (transcribed === 0 && failure)
		return {
			ok: false,
			code: 'failed',
			message: toUserMessage(failure.reason, m.video_editor_transcribe_failed())
		};
	if (transcribed === 0 && aborted) return { ok: false, code: 'aborted', message: 'aborted' };
	return { ok: true, transcribed, missingSeconds };
}

// Pauses -------------------------------------------------------------------------------------

/** Quiet audio per media file and pause method, from a decode the panel or a command asked for. */
let analyzedQuiet = $state.raw<Record<string, SourceRange[] | 'failed'>>({});
const quietAnalyses = new Map<string, Promise<void>>();
/** Cuts land on whole frames, so what they leave starts about here. */
const TOUCHING_SECONDS = 0.1;
const signalQuietCache = new WeakMap<object, { duration: number; ranges: SourceRange[] }>();

const quietKey = (mediaId: string, method: CleanupPauseMethod) => `${method}:${mediaId}`;

/**
 * Quiet source ranges of a media file, or undefined while unknown. Audio-level pauses reuse the
 * speech the transcription pass measured, so they need no second decode. Reactive.
 */
export function quietRangesFor(
	mediaId: string,
	method: CleanupPauseMethod
): SourceRange[] | undefined {
	if (method === 'signal') {
		const stored = transcriptionService.storedTranscript(mediaId);
		if (stored?.speechRanges) {
			const media = mediaPool.get(mediaId);
			const duration = Math.max(0, media?.duration ?? 0);
			const cached = signalQuietCache.get(stored);
			if (cached && cached.duration === duration) return cached.ranges;
			const covered = stored.coveredRanges ?? [{ start: 0, end: duration }];
			const ranges = subtractSourceRanges(covered, stored.speechRanges);
			signalQuietCache.set(stored, { duration, ranges });
			return ranges;
		}
	}
	const analyzed = analyzedQuiet[quietKey(mediaId, method)];
	return Array.isArray(analyzed) ? analyzed : undefined;
}

/** Media whose quiet audio could not be measured. Reactive. */
export function pauseAnalysisFailed(
	mediaIds: Iterable<string>,
	method: CleanupPauseMethod
): boolean {
	for (const mediaId of mediaIds)
		if (analyzedQuiet[quietKey(mediaId, method)] === 'failed') return true;
	return false;
}

/** Measure the sound of media that was not measured yet. Concurrent callers share one decode. */
export async function analyzeQuietRanges(
	mediaIds: Iterable<string>,
	method: CleanupPauseMethod,
	signal?: AbortSignal
): Promise<void> {
	const ids = new Set(mediaIds);
	const pending: Promise<void>[] = [loadRecordingLevels(ids)];
	for (const mediaId of ids) {
		const key = quietKey(mediaId, method);
		if (quietRangesFor(mediaId, method) || analyzedQuiet[key] === 'failed') continue;
		let analysis = quietAnalyses.get(key);
		if (!analysis) {
			analysis = (async () => {
				const media = mediaPool.get(mediaId);
				if (!media) return;
				try {
					const ranges = await analyzeAudioBlob(await resolveMediaBlob(media), {
						mode: method,
						autoThresholds: true,
						// Pauses found by loudness get exact ones from the levels of the recording.
						minSilenceMs: method === 'signal' ? 400 : 100,
						minAudioMs: 80,
						paddingStartMs: 0,
						paddingEndMs: 0,
						smoothingMs: 50,
						windowMs: 20,
						signal
					});
					analyzedQuiet = { ...analyzedQuiet, [key]: ranges };
				} catch (error) {
					if (!isAbortError(error)) analyzedQuiet = { ...analyzedQuiet, [key]: 'failed' };
				} finally {
					quietAnalyses.delete(key);
				}
			})();
			quietAnalyses.set(key, analysis);
		}
		pending.push(analysis);
	}
	await Promise.all(pending);
}

/** Clips of media with no audio track carry no speech and cannot veto a pause. */
function audioView(items: readonly TimelineItem[]): TimelineItem[] {
	return items.map((item) =>
		item.mediaId && mediaPool.get(item.mediaId)?.hasAudio === false
			? { ...item, audioDetached: true }
			: item
	);
}

function sameAudioCleanupItems(
	left: readonly TimelineItem[],
	right: readonly TimelineItem[]
): boolean {
	if (left === right) return true;
	if (left.length !== right.length) return false;
	for (let i = 0; i < left.length; i += 1) {
		const a = left[i]!;
		const b = right[i]!;
		if (a === b) continue;
		if (
			a.id !== b.id ||
			a.type !== b.type ||
			a.mediaId !== b.mediaId ||
			a.trackId !== b.trackId ||
			a.from !== b.from ||
			a.durationInFrames !== b.durationInFrames ||
			a.sourceStart !== b.sourceStart ||
			a.sourceEnd !== b.sourceEnd ||
			a.sourceFps !== b.sourceFps ||
			a.speed !== b.speed ||
			a.speedRamp !== b.speedRamp ||
			a.isReversed !== b.isReversed ||
			a.linkedGroupId !== b.linkedGroupId ||
			a.audioDetached !== b.audioDetached ||
			a.disabled !== b.disabled
		) {
			return false;
		}
	}
	return true;
}

let speechCleanupCache: {
	items: readonly TimelineItem[];
	tracks: readonly import('../project/types').TimelineTrack[];
	fps: number;
	words: readonly TranscriptSourceWord[];
	clipIds: readonly string[];
	sensitivity: CleanupSensitivity;
	method: CleanupPauseMethod;
	soundSnapshot: readonly unknown[];
	pauseKeep: PauseKeep | undefined;
	result: SpeechCleanupCandidates;
} | null = null;

/** Cleanup suggestions for timeline words. Reactive over the timeline and quiet audio. */
export function speechCleanup(
	words: readonly TranscriptSourceWord[],
	clipIds: readonly string[],
	sensitivity: CleanupSensitivity,
	method: CleanupPauseMethod,
	pauseKeep?: PauseKeep
): SpeechCleanupCandidates {
	const items = timelineStore.items;
	const tracks = timelineStore.tracks;
	const fps = timelineStore.fps;
	const mediaIds = new Set<string>();
	for (let i = 0; i < words.length; i += 1) mediaIds.add(words[i]!.mediaId);
	const levels = (mediaId: string) => (method === 'signal' ? recordingLevels(mediaId) : undefined);
	const soundSnapshot = [...mediaIds].flatMap((mediaId) => [
		mediaId,
		quietRangesFor(mediaId, method),
		levels(mediaId),
		levelsPending(mediaId)
	]);
	const itemsView = audioView(items);
	if (
		speechCleanupCache &&
		speechCleanupCache.words === words &&
		speechCleanupCache.clipIds.length === clipIds.length &&
		speechCleanupCache.clipIds.every((id, index) => id === clipIds[index]) &&
		speechCleanupCache.tracks === tracks &&
		speechCleanupCache.fps === fps &&
		speechCleanupCache.sensitivity === sensitivity &&
		speechCleanupCache.method === method &&
		speechCleanupCache.pauseKeep === pauseKeep &&
		speechCleanupCache.soundSnapshot.length === soundSnapshot.length &&
		speechCleanupCache.soundSnapshot.every((part, index) => part === soundSnapshot[index]) &&
		sameAudioCleanupItems(speechCleanupCache.items, itemsView)
	) {
		return speechCleanupCache.result;
	}
	const result = speechCleanupCandidates({
		items: itemsView,
		tracks,
		fps,
		words,
		clipIds,
		quietRanges: (mediaId) => quietRangesFor(mediaId, method),
		levels,
		levelsPending: (mediaId) => method === 'signal' && levelsPending(mediaId),
		pauseKeep,
		language: (mediaId) => transcriptionService.storedTranscript(mediaId)?.language,
		sensitivity
	});
	speechCleanupCache = {
		items: itemsView,
		tracks,
		fps,
		words,
		clipIds: [...clipIds],
		sensitivity,
		method,
		soundSnapshot,
		pauseKeep,
		result
	};
	return result;
}

export interface SpeechCutResult {
	removedSeconds: number;
	removedCount: number;
}

interface RecordingPart extends SourceRange {
	mediaId?: string;
}

function sourceParts({ mediaId, parts }: SpeechCleanupCandidate): RecordingPart[] {
	return parts.map(({ start, end }) => ({ start, end, mediaId }));
}

/** Whether any of both plays the same moment of a recording, or the one right beside it. */
function meets(left: readonly RecordingPart[], right: readonly RecordingPart[]): boolean {
	return left.some((one) =>
		right.some(
			(other) =>
				one.mediaId === other.mediaId &&
				one.start < other.end + TOUCHING_SECONDS &&
				one.end > other.start - TOUCHING_SECONDS
		)
	);
}

function currentCleanup(keep: PauseKeep | undefined): SpeechCleanupCandidates {
	const clips = speechScopeClipIds('timeline');
	const { speechCleanupMethod: method } = editorSettings;
	return speechCleanup(timelineTranscript(clips), clips, 'balanced', method, keep);
}

/** What clips play now, to find the same speech again after cuts. */
export function playedParts(clipIds: readonly string[]): RecordingPart[] {
	return clipIds.flatMap((id) => {
		const clip = timelineStore.itemById.get(id);
		const span = clip && getItemSourceSpanSeconds(clip, timelineStore.fps);
		return span ? [{ ...span, mediaId: clip.mediaId }] : [];
	});
}

const LISTED_PAUSES = 5;

/** Pauses in those parts that are still longer than asked, for a reply that hides nothing. */
export function longerPauses(keep: PauseKeep | undefined, played: readonly RecordingPart[]) {
	const { pause, held } = currentCleanup(keep);
	const mediaId = (part: PausePart) => timelineStore.itemById.get(part.sourceItemId)?.mediaId;
	const long = [...pause.flatMap((candidate) => candidate.pause ?? []), ...held]
		.filter((one) => {
			const parts = one.parts.map((part) => ({ ...part, mediaId: mediaId(part) }));
			return meets(parts, played);
		})
		.map((one) => ({ at: one.from / one.fps, seconds: (one.to - one.from) / one.fps }))
		.sort((left, right) => right.seconds - left.seconds);
	if (long.length === 0) return {};
	return {
		longer_pauses: {
			count: long.length,
			longest: Math.round(long[0]!.seconds * 100) / 100,
			at: long.slice(0, LISTED_PAUSES).map(({ at }) => Math.round(at * 10) / 10),
			why: 'A word is written there or another recording speaks, so nothing was cut.'
		}
	};
}

/** Playback seconds the cuts remove. */
function secondsOf(cuts: TranscriptCuts): number {
	return cleanupCutSeconds(
		timelineStore.items,
		timelineStore.fps,
		Object.entries(cuts).flatMap(([sourceItemId, list]) =>
			list.map((range) => ({ ...range, sourceItemId, kind: 'retake' as const }))
		)
	);
}

/** Whether the first and the last word of the cut are among those that go. */
function outerWordsGoing(going: ReadonlySet<string>) {
	const all = timelineTranscript(speechScopeClipIds('timeline')).filter((word) =>
		recordingLevels(word.mediaId)
	);
	return {
		start: !!all[0] && going.has(all[0].id),
		end: !!all.at(-1) && going.has(all.at(-1)!.id)
	};
}

/** When the first or the last words went, so does all beside them but a short lead. */
function trimOuterQuiet(gone: { start: boolean; end: boolean }): number {
	let seconds = 0;
	for (const side of ['start', 'end'] as const) {
		if (!gone[side]) continue;
		const clips = speechScopeClipIds('timeline').flatMap(
			(id) => timelineStore.itemById.get(id) ?? []
		);
		const cuts: TranscriptCuts = {};
		for (const { sourceItemId, start, end } of outerCuts(
			clips,
			currentCleanup(undefined).heard,
			side
		))
			(cuts[sourceItemId] ??= []).push({ start, end });
		seconds += secondsOf(cuts);
		removeTranscriptItemRanges(cuts);
	}
	return seconds;
}

/**
 * Cut words, as one undoable edit. When the first or the last ones go, so does the quiet beside
 * them, down to a short lead.
 */
export function removeSpeechWords(words: readonly TranscriptSourceWord[]): SpeechCutResult {
	return execute('REMOVE_TRANSCRIPT_WORDS', () => {
		const seconds = transcriptCutSeconds(words);
		const outer = outerWordsGoing(new Set(words.map((word) => word.id)));
		if (removeTranscriptWords(words).removedItemCount === 0)
			return { removedSeconds: 0, removedCount: 0 };
		return { removedSeconds: seconds + trimOuterQuiet(outer), removedCount: words.length };
	});
}

/** What a cleanup cuts beside its candidates, and how. */
export interface SpeechCleanupPlan {
	/** Seconds of quiet that stay in a pause. */
	pauseKeep?: PauseKeep;
	/** Words that go too. */
	words?: readonly TranscriptSourceWord[];
	/** Pauses that stay as they are. */
	leave?: readonly SpeechCleanupCandidate[];
}

/**
 * Cut every candidate, and any words named beside them, as one undoable edit. Fillers, repeats and
 * named words go entirely. Their cuts join pauses, so pauses are measured after them.
 */
export function applySpeechCleanup(
	candidates: readonly SpeechCleanupCandidate[],
	{ pauseKeep, words = [], leave = [] }: SpeechCleanupPlan = {}
): SpeechCutResult {
	const spoken = candidates.filter((candidate) => !candidate.pause);
	const pauses = candidates.filter((candidate) => candidate.pause);
	const total: SpeechCutResult = { removedSeconds: 0, removedCount: 0 };
	const cut = (ranges: TranscriptCuts) => {
		const seconds = secondsOf(ranges);
		const result = removeTranscriptItemRanges(ranges);
		if (result.removedItemCount === 0) return false;
		total.removedSeconds += seconds;
		total.removedCount += result.removedRangeCount;
		return true;
	};
	const ranges = (chosen: readonly SpeechCleanupCandidate[]) => {
		const byClip: TranscriptCuts = {};
		for (const { sourceItemId, start, end } of cleanupCuts(chosen, pauseKeep))
			(byClip[sourceItemId] ??= []).push({ start, end });
		return byClip;
	};
	return keepPiecesSelected(() =>
		execute('CLEAN_UP_SPEECH', () => {
			const going = ranges(spoken);
			for (const [clip, more] of Object.entries(spokenRanges(words)))
				(going[clip] ??= []).push(...more);
			const goingIds = new Set([
				...words.map((word) => word.id),
				...spoken.flatMap((candidate) => candidate.wordIds)
			]);
			const spokenCuts = quietCuts(going, goingIds);
			const removed = Object.entries(spokenCuts).flatMap(([id, list]) =>
				list.map((range) => ({ ...range, mediaId: timelineStore.itemById.get(id)?.mediaId }))
			);
			const outer = outerWordsGoing(goingIds);
			if (!cut(spokenCuts)) {
				cut(ranges(pauses));
				return total;
			}
			total.removedSeconds += trimOuterQuiet(outer);
			if (pauses.length === 0 && pauseKeep === undefined) return total;
			const chosen = [...pauses.flatMap(sourceParts), ...removed];
			const left = leave.flatMap(sourceParts);
			cut(
				ranges(
					currentCleanup(pauseKeep).pause.filter((pause) => {
						const parts = sourceParts(pause);
						return meets(parts, chosen) && !meets(parts, left);
					})
				)
			);
			return total;
		})
	);
}

function normalizedToken(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/** Words an agent names by id, by phrase, or by a timeline range in seconds. */
export function findSpeechWords(
	words: readonly TranscriptSourceWord[],
	query: {
		wordIds?: readonly string[];
		text?: string;
		occurrence?: 'first' | 'all';
		startSeconds?: number;
		endSeconds?: number;
	}
): TranscriptSourceWord[] {
	if (query.wordIds) {
		const ids = new Set(query.wordIds);
		return words.filter((word) => ids.has(word.id));
	}
	if (query.text !== undefined) {
		const phrase = query.text.split(/\s+/).map(normalizedToken).filter(Boolean);
		if (phrase.length === 0) return [];
		const tokens = words.map((word) => normalizedToken(word.text));
		const found: TranscriptSourceWord[] = [];
		for (let index = 0; index + phrase.length <= words.length; index += 1) {
			if (!phrase.every((part, offset) => tokens[index + offset] === part)) continue;
			found.push(...words.slice(index, index + phrase.length));
			if (query.occurrence !== 'all') break;
			index += phrase.length - 1;
		}
		return found;
	}
	if (query.startSeconds !== undefined && query.endSeconds !== undefined) {
		const fps = timelineStore.fps;
		const start = query.startSeconds * fps;
		const end = query.endSeconds * fps;
		return words.filter((word) => word.timelineStartFrame >= start && word.timelineEndFrame <= end);
	}
	return [];
}

// Captions -----------------------------------------------------------------------------------

function activeCanvas() {
	return {
		width: sequenceStore.activeWidth || editorSession.project?.metadata.width || 1920,
		height: sequenceStore.activeHeight || editorSession.project?.metadata.height || 1080
	};
}

/** Caption layers made from the transcript of clips in scope. Reactive. */
export function speechCaptionLayers(clipIds: readonly string[]): TimelineItem[] {
	const ids = new Set(clipIds);
	for (const id of clipIds) {
		const item = timelineStore.itemById.get(id);
		if (!item?.linkedGroupId) continue;
		for (const linked of timelineStore.items)
			if (linked.linkedGroupId === item.linkedGroupId) ids.add(linked.id);
	}
	return timelineStore.items.filter(
		(item) =>
			item.type === 'subtitle' &&
			item.captionSource?.type === 'transcript' &&
			ids.has(item.captionSource.clipId)
	);
}

/**
 * Turn captions on or off for clips in scope, as one undoable edit. On builds one caption layer
 * per recording from its transcript with the canvas's default style; off removes those layers.
 * Returns how many layers changed.
 */
export async function setSpeechCaptions(
	clipIds: readonly string[],
	enabled: boolean
): Promise<number> {
	if (!enabled) {
		const removable = speechCaptionLayers(clipIds).filter(
			(item) => !isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
		);
		if (removable.length === 0) return 0;
		// Older projects hold their words only in caption layers; keep them as the transcript.
		await loadTimelineTranscripts();
		await keepCaptionWordsAsTranscript(
			removable.flatMap((item) =>
				item.captionSource?.type === 'transcript' ? [item.captionSource.mediaId] : []
			)
		);
		const ids = new Set(removable.map((item) => item.id));
		execute('REMOVE_CAPTIONS', () =>
			timelineStore._removeItems(
				timelineStore.items.filter((item) => ids.has(item.id)).map((item) => item.id)
			)
		);
		return removable.length;
	}
	const owners = [...new Set(timelineTranscript(clipIds).map((word) => word.sourceItemId))];
	if (owners.length === 0) return 0;
	return execute('ADD_GENERATED_SUBTITLES', () => {
		const wordsByMedia = transcriptWordsByMedia();
		let count = 0;
		for (const id of owners) {
			const clip = timelineStore.itemById.get(id);
			const mediaWords = clip?.mediaId ? wordsByMedia.get(clip.mediaId) : undefined;
			if (!clip || !mediaWords) continue;
			const window = transcriptionSourceWindow(clip);
			const words = wordsInSourceWindow(
				mediaWords,
				window.sourceStartSeconds,
				window.sourceEndSeconds
			);
			if (words.length === 0) continue;
			addGeneratedSubtitleItem(clip.id, words, undefined, activeCanvas());
			count += 1;
		}
		return count;
	});
}

export interface CaptionStyleChange {
	preset?: CaptionStylePresetId;
	/** Null returns to automatic line breaks. */
	wordsPerLine?: number | null;
	maxLines?: number;
	highlight?: 'normal' | 'karaoke';
	activeColor?: string;
	/** Null removes the active word background. */
	activeBackground?: string | null;
}

/** Style caption layers as one undoable edit. Line layout rebuilds cues from the transcript. */
export function styleSpeechCaptions(
	layerIds: readonly string[],
	change: CaptionStyleChange
): number {
	const canvas = activeCanvas();
	return execute('UPDATE_CAPTION_STYLE', () => {
		const relayout = new Set<string>();
		const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
		for (const id of layerIds) {
			const item = timelineStore.itemById.get(id);
			if (item?.type !== 'subtitle' || isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
				continue;
			const patch: Partial<TimelineItem> = {};
			if (change.preset)
				Object.assign(
					patch,
					resolveCaptionStylePatch(
						captionStylePresetById(change.preset),
						canvas.width,
						canvas.height,
						item.transform
					)
				);
			if (change.highlight) {
				patch.captionHighlightMode = change.highlight;
				if (change.highlight === 'karaoke')
					patch.karaokeActiveColor = item.karaokeActiveColor ?? '#FFD400';
			}
			if (change.activeColor) patch.karaokeActiveColor = change.activeColor;
			if (change.activeBackground !== undefined)
				patch.karaokeActiveBackground = change.activeBackground ?? undefined;
			const source = item.captionSource;
			// A preset changes the font size and box, so lines break at a new width.
			if (source?.type === 'transcript' && change.preset) relayout.add(source.mediaId);
			if (
				source?.type === 'transcript' &&
				(change.wordsPerLine !== undefined || change.maxLines !== undefined)
			) {
				const next = { ...source };
				if (change.wordsPerLine === null) delete next.wordsPerLine;
				else if (change.wordsPerLine !== undefined) next.wordsPerLine = change.wordsPerLine;
				if (change.maxLines !== undefined) next.maxLines = change.maxLines;
				patch.captionSource = next;
				relayout.add(source.mediaId);
			}
			if (Object.keys(patch).length) updates.push({ id, patch });
		}
		if (updates.length === 0) return 0;
		timelineStore._updateItems(updates);
		const wordsByMedia = transcriptWordsByMedia();
		for (const mediaId of relayout)
			resyncTranscriptCaptions(mediaId, wordsByMedia.get(mediaId) ?? []);
		return updates.length;
	});
}

// Text out -----------------------------------------------------------------------------------

/**
 * A new paragraph starts at another recording, after a second of silence, or after a finished
 * sentence and half a second: where a question ends and the answer begins.
 */
export function startsParagraph(
	previous: TranscriptSourceWord,
	word: TranscriptSourceWord,
	fps: number
): boolean {
	const pause = word.timelineStartFrame - previous.timelineEndFrame;
	return (
		previous.mediaId !== word.mediaId ||
		pause >= fps ||
		(pause >= fps / 2 && /[.!?]$/.test(previous.text))
	);
}

/** The words as plain text, in the same paragraphs the Speech panel shows. */
export function speechPlainText(
	words: readonly TranscriptSourceWord[],
	fps = timelineStore.fps
): string {
	let text = '';
	words.forEach((word, index) => {
		const previous = words[index - 1];
		if (previous) text += startsParagraph(previous, word, fps) ? '\n\n' : ' ';
		text += word.text;
	});
	return text;
}

/** The words as an SRT or WebVTT file in timeline time, whether or not captions are on. */
export function speechCaptionFile(
	words: readonly TranscriptSourceWord[],
	format: CaptionFileFormat,
	fps = timelineStore.fps
): string {
	const cues = buildCuesFromWords(
		words.map((word) => ({
			text: word.text,
			startSeconds: word.timelineStartFrame / fps,
			endSeconds: word.timelineEndFrame / fps
		})),
		{ fps }
	).map((cue) => ({
		startSeconds: cue.startFrame / fps,
		endSeconds: cue.endFrame / fps,
		text: cue.text
	}));
	return format === 'vtt' ? formatVtt(cues) : formatSrt(cues);
}

// Words by number ----------------------------------------------------------------------------

/** Words one reply lists when nobody says how many, and the most it can. */
export const TRANSCRIPT_PAGE_WORDS = 1_000;
export const MAX_TRANSCRIPT_PAGE_WORDS = 2_000;

function recordingName(mediaId: string): string {
	const media = mediaPool.get(mediaId);
	return media?.sourcePath ?? media?.fileName ?? mediaId;
}

/**
 * Loads the transcripts whose words agents name by number. Words that live only in caption layers
 * become the stored transcript first: a cut shortens the layer, which would renumber them.
 */
export async function loadNumberedWords(): Promise<void> {
	await loadTimelineTranscripts();
	const unstored = [...transcriptWordsByMedia().keys()].filter(
		(mediaId) => !transcriptionService.storedTranscript(mediaId)
	);
	if (unstored.length > 0) await keepCaptionWordsAsTranscript(unstored);
}

/** Length of the open sequence, to a tenth. */
export function sequenceSeconds(): number {
	return Math.round((sequenceStore.activeDurationInFrames / timelineStore.fps) * 10) / 10;
}

export interface NumberedTranscript {
	/** Length of the open sequence. */
	seconds: number;
	word_count: number;
	/** `from-to seconds | number:word number:word`. */
	words: string[];
	next_offset?: number;
}

/** A page of the words on the timeline, as an agent reads them. */
export function numberedTranscript({
	clipIds,
	offset = 0,
	limit = TRANSCRIPT_PAGE_WORDS
}: { clipIds?: readonly string[]; offset?: number; limit?: number } = {}): NumberedTranscript {
	const { fps } = timelineStore;
	const words = timelineTranscript(clipIds);
	const recordings = new Set(timelineTranscript().map((word) => word.mediaId));
	return {
		seconds: sequenceSeconds(),
		word_count: words.length,
		words: transcriptLines(
			words.slice(offset, offset + limit),
			fps,
			recordingName,
			recordings.size > 1
		),
		...(offset + limit < words.length && { next_offset: offset + limit })
	};
}

/**
 * Repeats for an agent to choose from: every take of a sentence with its word numbers and the one
 * that stays. `all` also lists those that need no choice.
 */
export function numberedTakes(
	repeats: readonly SpeechCleanupCandidate[],
	words: readonly TranscriptSourceWord[],
	all: boolean
) {
	return takeGroups(repeats, words, timelineStore.fps, recordingName).filter(
		(group) => all || group.doubtful
	);
}

/** Corrections of the agent request that is running, which was written before any of them. */
let corrections: Renumbering[] = [];

/** Starts a request: its word numbers are the ones the agent can have read by now. */
export function startNumberedRequest(): void {
	corrections = [];
}

/** Words of the timeline, or of the clips in scope, named as `20-24, 31`. */
export function numberedWords(choice: string, clipIds?: readonly string[]): NumberedWords {
	return wordsByNumber(timelineTranscript(clipIds), choice, recordingName, corrections);
}

/** The frames from the first to the last of some numbered words, where the cuts moved them. */
export function spokenFrames(
	choice: string
): { ok: true; start: number; end: number } | { ok: false; message: string } {
	const named = numberedWords(choice);
	if (!named.ok) return named;
	return {
		ok: true,
		start: Math.min(...named.words.map((word) => word.timelineStartFrame)),
		end: Math.max(...named.words.map((word) => word.timelineEndFrame))
	};
}

/** Clips on the timeline that are heard and whose recording has words, so never the music. */
export function voiceClipIds(): string[] {
	return speechScopeClipIds('timeline').filter((id) => {
		const mediaId = timelineStore.itemById.get(id)?.mediaId;
		return Boolean(mediaId && transcriptionService.storedTranscript(mediaId)?.words.length);
	});
}

/** How many numbers the words take up, with any between them. */
function numberSpan(words: readonly TranscriptSourceWord[]): number {
	const numbers = words.map((word) => word.number);
	return numbers.length === 0 ? 0 : Math.max(...numbers) - Math.min(...numbers) + 1;
}

/** What stands in place of words after a correction, and how the numbers after them moved. */
export function correctedWords(before: readonly TranscriptSourceWord[]) {
	const mediaId = before[0]!.mediaId;
	const start = Math.min(...before.map((word) => word.start));
	const end = Math.max(...before.map((word) => word.end));
	const now = timelineTranscript().filter(
		(word) => word.mediaId === mediaId && word.end > start && word.start < end
	);
	const last = Math.max(...before.map((word) => word.number));
	const moved = numberSpan(now) - numberSpan(before);
	if (moved !== 0) corrections.push({ mediaId, from: last, to: last + moved });
	return {
		words: transcriptLines(now, timelineStore.fps, recordingName),
		...(moved !== 0 && {
			renumbered: `From your next request on, words after ${last} have a number ${Math.abs(moved)} ${moved < 0 ? 'lower' : 'higher'}.`
		})
	};
}

/** Runs a cut and tells which words now meet, so nobody has to read the transcript again. */
export function withNewJoins<T>(cut: () => T) {
	const { fps } = timelineStore;
	const before = transcriptJoins(timelineTranscript(), fps);
	const result = cut();
	const joins = [...transcriptJoins(timelineTranscript(), fps)].filter(([key]) => !before.has(key));
	return { result, joins: joins.map(([, text]) => text) };
}
