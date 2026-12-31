/**
 * The one transcript API for the editor. The transcript view, edit-by-text cuts, cleanup,
 * caption generation and agents read words and change them only through this module.
 *
 * Words come from each media file's stored transcript (`transcriptionService`), mapped through
 * clip trims by `timelineTranscriptWords`. Media without a stored transcript falls back to
 * words rebuilt from its transcript caption layers, so older projects and cloud projects opened
 * on another device keep working.
 */
import { keepPiecesSelected } from './keep-pieces-selected';
import type { TimelineItem } from '../project/types';
import {
	removeTranscriptItemRanges,
	restoreRemovedSourceRange,
	type RangeRemovalResult
} from '../timeline/actions/range-removal';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { SourceRange } from '../timeline/source-range';
import type { TranscriptWord } from './cues';
import { quietCutRanges } from './cut-edges';
import { deletedWordGaps, skippedSourceRanges, type DeletedWordGap } from './deleted-words';
import {
	captionDerivedSourceWords,
	correctSourceWords,
	mergeSourceRanges,
	timelineTranscriptWords,
	withoutReplacedSound,
	wordsInSourceWindow,
	type TranscriptSourceWord
} from './source-transcript-model';
import { resolveTranscriptCaptionTiming } from './caption-source-mapping';
import {
	addGeneratedSubtitleItem,
	resyncTranscriptCaptions,
	transcriptionSourceWindow
} from './transcribe-action';
import { recordingLevels } from './recording-levels.svelte';
import { selectedRecordingDuration } from './recording-review';
import { buildTranscriptSelectionRanges, type TranscriptCuts } from './transcript-edit-model';
import { transcriptionService } from './transcription-service.svelte';

export type { TranscriptSourceWord } from './source-transcript-model';
export type { DeletedWordGap } from './deleted-words';

function clipMediaIds(items: readonly TimelineItem[]): Set<string> {
	const ids = new Set<string>();
	for (const item of items) {
		if ((item.type === 'video' || item.type === 'audio') && item.mediaId) ids.add(item.mediaId);
	}
	return ids;
}

/** Source windows covered by a media file's transcript caption layers. */
function captionWindows(
	items: readonly TimelineItem[],
	mediaId: string,
	timelineFps: number
): SourceRange[] {
	const byId = new Map(items.map((item) => [item.id, item]));
	return mergeSourceRanges(
		items.flatMap((item) => {
			const source = item.captionSource;
			if (item.type !== 'subtitle' || source?.type !== 'transcript' || source.mediaId !== mediaId)
				return [];
			const timing = resolveTranscriptCaptionTiming(source, byId.get(source.clipId), timelineFps);
			return [{ start: timing.sourceStartSeconds, end: timing.sourceEndSeconds }];
		})
	);
}

function wordsUncoveredByRanges(
	words: readonly TranscriptWord[],
	covered: readonly SourceRange[]
): TranscriptWord[] {
	if (words.length === 0) return [];
	if (covered.length === 0) return [...words];
	const merged = mergeSourceRanges(covered);
	if (merged.length === 0) return [...words];
	// Both `words` (from captionDerivedSourceWords) and `merged` are sorted by start.
	const outside: TranscriptWord[] = [];
	let rangeIndex = 0;
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i]!;
		while (rangeIndex < merged.length && merged[rangeIndex]!.end <= word.startSeconds) {
			rangeIndex += 1;
		}
		const covering = merged[rangeIndex];
		if (!covering || covering.start > word.startSeconds || covering.end < word.endSeconds) {
			outside.push(word);
		}
	}
	return outside;
}

function sameSpeedRamp(left: TimelineItem['speedRamp'], right: TimelineItem['speedRamp']): boolean {
	if (left === right) return true;
	if (!left || !right || left.length !== right.length) return false;
	for (let i = 0; i < left.length; i += 1) {
		const a = left[i]!;
		const b = right[i]!;
		if (a.sourceFrame !== b.sourceFrame || a.speed !== b.speed || a.easing !== b.easing)
			return false;
	}
	return true;
}

/** True when two item arrays agree on every clip/caption field that affects transcripts. */
function sameTranscriptTimingItems(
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
			a.sourceDuration !== b.sourceDuration ||
			a.sourceFps !== b.sourceFps ||
			a.speed !== b.speed ||
			a.isReversed !== b.isReversed ||
			a.originId !== b.originId ||
			a.audioDetached !== b.audioDetached ||
			a.linkedGroupId !== b.linkedGroupId ||
			a.cues !== b.cues ||
			a.captionSource !== b.captionSource ||
			!sameSpeedRamp(a.speedRamp, b.speedRamp)
		) {
			return false;
		}
	}
	return true;
}

function sameScope(
	left: readonly string[] | undefined,
	right: readonly string[] | undefined
): boolean {
	if (left === right) return true;
	if (!left || !right || left.length !== right.length) return false;
	for (let i = 0; i < left.length; i += 1) {
		if (left[i] !== right[i]) return false;
	}
	return true;
}

interface WordsByMediaCache {
	items: readonly TimelineItem[];
	fps: number;
	storedEntries: ReadonlyArray<readonly [string, unknown]>;
	result: Map<string, TranscriptWord[]>;
}

let wordsByMediaCache: WordsByMediaCache | null = null;
let timelineTranscriptCache: {
	items: readonly TimelineItem[];
	fps: number;
	wordsByMedia: Map<string, TranscriptWord[]>;
	scope: readonly string[] | undefined;
	result: TranscriptSourceWord[];
} | null = null;
let deletedWordGapsCache: {
	items: readonly TimelineItem[];
	fps: number;
	wordsByMedia: Map<string, TranscriptWord[]>;
	result: DeletedWordGap[];
} | null = null;

/**
 * Words of every media file on the timeline, in source seconds. Stored transcripts win; caption
 * words fill the windows a stored transcript does not cover. Reactive.
 */
export function transcriptWordsByMedia(
	items: readonly TimelineItem[] = timelineStore.items,
	timelineFps: number = timelineStore.fps
): Map<string, TranscriptWord[]> {
	const mediaIds = [...clipMediaIds(items)];
	const storedEntries: Array<
		readonly [string, ReturnType<typeof transcriptionService.storedTranscript>]
	> = mediaIds.map((mediaId) => [mediaId, transcriptionService.storedTranscript(mediaId)] as const);

	if (
		wordsByMediaCache &&
		wordsByMediaCache.fps === timelineFps &&
		wordsByMediaCache.storedEntries.length === storedEntries.length &&
		wordsByMediaCache.storedEntries.every(
			([id, transcript], index) =>
				id === storedEntries[index]![0] && transcript === storedEntries[index]![1]
		) &&
		sameTranscriptTimingItems(wordsByMediaCache.items, items)
	) {
		return wordsByMediaCache.result;
	}

	const needsCaptionFallback = storedEntries.some(
		([, stored]) => !stored || stored.coveredRanges !== undefined
	);
	const derived = needsCaptionFallback ? captionDerivedSourceWords(items, timelineFps) : null;
	const result = new Map<string, TranscriptWord[]>();
	for (const [mediaId, stored] of storedEntries) {
		const fallback = derived?.get(mediaId) ?? [];
		if (!stored) {
			if (fallback.length) result.set(mediaId, fallback);
			continue;
		}
		const outside =
			stored.coveredRanges && fallback.length > 0
				? wordsUncoveredByRanges(fallback, stored.coveredRanges)
				: [];
		if (outside.length === 0) {
			result.set(mediaId, stored.words);
		} else {
			result.set(
				mediaId,
				[...stored.words, ...outside].toSorted(
					(left, right) => left.startSeconds - right.startSeconds
				)
			);
		}
	}
	wordsByMediaCache = { items, fps: timelineFps, storedEntries, result };
	return result;
}

/**
 * Timeline-ordered words of the clips in scope (clip or caption ids), or of the whole timeline.
 * Reactive over the timeline and loaded transcripts.
 */
export function timelineTranscript(scope?: readonly string[]): TranscriptSourceWord[] {
	const items = timelineStore.items;
	const fps = timelineStore.fps;
	const wordsByMedia = transcriptWordsByMedia(items, fps);
	if (
		timelineTranscriptCache &&
		timelineTranscriptCache.fps === fps &&
		timelineTranscriptCache.wordsByMedia === wordsByMedia &&
		sameScope(timelineTranscriptCache.scope, scope) &&
		sameTranscriptTimingItems(timelineTranscriptCache.items, items)
	) {
		return timelineTranscriptCache.result;
	}
	const result = timelineTranscriptWords(
		scope ? items : withoutReplacedSound(items),
		wordsByMedia,
		fps,
		scope
	);
	timelineTranscriptCache = {
		items,
		fps,
		wordsByMedia,
		scope: scope ? [...scope] : undefined,
		result
	};
	return result;
}

/** Load the stored transcripts of every media file used on the timeline. */
export async function loadTimelineTranscripts(
	items: readonly TimelineItem[] = timelineStore.items
): Promise<void> {
	await Promise.all(
		[...clipMediaIds(items)].map((mediaId) =>
			transcriptionService.hydrateSourceTranscript(mediaId).catch(() => null)
		)
	);
}

/**
 * Correct the text of selected words without cutting media. The media file's transcript is
 * updated and attached caption layers are rebuilt from it. Words must come from one media file.
 */
export async function correctTranscript(
	words: readonly TranscriptSourceWord[],
	text: string
): Promise<boolean> {
	const mediaId = words[0]?.mediaId;
	if (!mediaId || words.some((word) => word.mediaId !== mediaId)) return false;
	const items = timelineStore.items;
	const fps = timelineStore.fps;
	const current = transcriptWordsByMedia(items, fps).get(mediaId) ?? [];
	const selection = {
		start: Math.min(...words.map((word) => word.start)),
		end: Math.max(...words.map((word) => word.end))
	};
	const next = correctSourceWords(current, selection, text);
	const saved = await transcriptionService.saveCorrectedWords(
		mediaId,
		next,
		captionWindows(items, mediaId, fps)
	);
	resyncTranscriptCaptions(mediaId, saved.words);
	return true;
}

/**
 * Store the words of media that only has them in caption layers as its transcript, so the
 * layers can go without losing the text (older projects, or a project opened on another device).
 */
export async function keepCaptionWordsAsTranscript(mediaIds: Iterable<string>): Promise<void> {
	const items = timelineStore.items;
	const fps = timelineStore.fps;
	const derived = captionDerivedSourceWords(items, fps);
	for (const mediaId of new Set(mediaIds)) {
		const words = derived.get(mediaId);
		if (transcriptionService.storedTranscript(mediaId) || !words?.length) continue;
		await transcriptionService.saveCorrectedWords(
			mediaId,
			words,
			captionWindows(items, mediaId, fps)
		);
	}
}

/** Source times of clip ends that touch an earlier cut. */
function cutClipEdges(): Map<string, Partial<SourceRange>> {
	const edges = new Map<string, Partial<SourceRange>>();
	for (const { left, right, leftSpan, rightSpan } of skippedSourceRanges(
		timelineStore.items,
		timelineStore.fps
	)) {
		edges.set(left.id, { ...edges.get(left.id), end: leftSpan.end });
		edges.set(right.id, { ...edges.get(right.id), start: rightSpan.start });
	}
	return edges;
}

/**
 * The same cuts with their edges at quiet spots, where the sound of the recording is known.
 * @param removed ids of the words that go
 */
export function quietCuts(cuts: TranscriptCuts, removed: ReadonlySet<string>): TranscriptCuts {
	const clips = Object.keys(cuts);
	const edges = cutClipEdges();
	const kept = Map.groupBy(
		timelineTranscript(clips).filter((word) => !removed.has(word.id)),
		(word) => word.sourceItemId
	);
	return Object.fromEntries(
		Object.entries(cuts).map(([id, ranges]) => {
			const mediaId = timelineStore.itemById.get(id)?.mediaId;
			const levels = mediaId ? recordingLevels(mediaId) : undefined;
			return [
				id,
				levels ? quietCutRanges(ranges, kept.get(id) ?? [], edges.get(id) ?? {}, levels) : ranges
			];
		})
	);
}

/** Source ranges, per clip, that the transcript gives the words. */
export function spokenRanges(words: readonly TranscriptSourceWord[]): TranscriptCuts {
	const clips = [...new Set(words.map((word) => word.sourceItemId))];
	return buildTranscriptSelectionRanges(words, timelineTranscript(clips), cutClipEdges());
}

/** Source ranges, per clip, that cutting the words removes. */
function transcriptCuts(words: readonly TranscriptSourceWord[]): TranscriptCuts {
	return quietCuts(spokenRanges(words), new Set(words.map((word) => word.id)));
}

/** Playback seconds that cutting the words removes, with the pauses between neighbours. */
export function transcriptCutSeconds(words: readonly TranscriptSourceWord[]): number {
	const cuts = transcriptCuts(words);
	return selectedRecordingDuration(
		timelineStore.items,
		Object.keys(cuts),
		timelineStore.fps,
		Object.entries(cuts).flatMap(([sourceItemId, ranges]) =>
			ranges.map((range) => ({ ...range, sourceItemId }))
		)
	);
}

/** Cut the media under the selected words from every linked track, as one undo step. */
export function removeTranscriptWords(words: readonly TranscriptSourceWord[]): RangeRemovalResult {
	const cuts = transcriptCuts(words);
	return keepPiecesSelected(() => removeTranscriptItemRanges(cuts));
}

/** Words cut out between back-to-back pieces of a recording, in timeline order. Reactive. */
export function timelineDeletedWordGaps(): DeletedWordGap[] {
	const items = timelineStore.items;
	const fps = timelineStore.fps;
	const wordsByMedia = transcriptWordsByMedia(items, fps);
	if (
		deletedWordGapsCache &&
		deletedWordGapsCache.fps === fps &&
		deletedWordGapsCache.wordsByMedia === wordsByMedia &&
		sameTranscriptTimingItems(deletedWordGapsCache.items, items)
	) {
		return deletedWordGapsCache.result;
	}
	const result = deletedWordGaps(withoutReplacedSound(items), wordsByMedia, fps);
	deletedWordGapsCache = { items, fps, wordsByMedia, result };
	return result;
}

/**
 * Put deleted words back: the skipped source range returns between its two pieces and the
 * captions of the grown piece are rebuilt from the transcript. One undo step.
 */
export function restoreDeletedWords(
	gap: Pick<DeletedWordGap, 'leftItemId' | 'rightItemId'>
): boolean {
	return execute('RESTORE_TRANSCRIPT_RANGE', () => {
		const restored = restoreRemovedSourceRange(gap.leftItemId, gap.rightItemId);
		if (!restored) return false;
		const items = timelineStore.items;
		const wordsByMedia = transcriptWordsByMedia(items, timelineStore.fps);
		const grown = new Set(restored.extendedIds);
		for (const caption of items) {
			const source = caption.captionSource;
			if (caption.type !== 'subtitle' || source?.type !== 'transcript' || !grown.has(source.clipId))
				continue;
			const clip = timelineStore.itemById.get(source.clipId);
			const words = clip?.mediaId ? wordsByMedia.get(clip.mediaId) : undefined;
			if (!clip || !words) continue;
			const window = transcriptionSourceWindow(clip);
			addGeneratedSubtitleItem(
				clip.id,
				wordsInSourceWindow(words, window.sourceStartSeconds, window.sourceEndSeconds)
			);
		}
		return true;
	});
}
