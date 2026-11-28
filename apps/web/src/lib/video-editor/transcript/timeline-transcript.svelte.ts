/**
 * The one transcript API for the editor. The transcript view, edit-by-text cuts, cleanup,
 * caption generation and agents read words and change them only through this module.
 *
 * Words come from each media file's stored transcript (`transcriptionService`), mapped through
 * clip trims by `timelineTranscriptWords`. Media without a stored transcript falls back to
 * words rebuilt from its transcript caption layers, so older projects and cloud projects opened
 * on another device keep working.
 */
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
import { deletedWordGaps, type DeletedWordGap } from './deleted-words';
import {
	captionDerivedSourceWords,
	correctSourceWords,
	mergeSourceRanges,
	subtractSourceRanges,
	timelineTranscriptWords,
	wordsInSourceWindow,
	type TranscriptSourceWord
} from './source-transcript-model';
import { resolveTranscriptCaptionTiming } from './caption-source-mapping';
import {
	addGeneratedSubtitleItem,
	resyncTranscriptCaptions,
	transcriptionSourceWindow
} from './transcribe-action';
import { buildTranscriptSelectionRanges } from './transcript-edit-model';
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

/**
 * Words of every media file on the timeline, in source seconds. Stored transcripts win; caption
 * words fill the windows a stored transcript does not cover. Reactive.
 */
export function transcriptWordsByMedia(
	items: readonly TimelineItem[] = timelineStore.items,
	timelineFps: number = timelineStore.fps
): Map<string, TranscriptWord[]> {
	const derived = captionDerivedSourceWords(items, timelineFps);
	const result = new Map<string, TranscriptWord[]>();
	for (const mediaId of clipMediaIds(items)) {
		const stored = transcriptionService.storedTranscript(mediaId);
		const fallback = derived.get(mediaId) ?? [];
		if (!stored) {
			if (fallback.length) result.set(mediaId, fallback);
			continue;
		}
		const covered = stored.coveredRanges;
		const outside = covered
			? fallback.filter(
					(word) =>
						subtractSourceRanges([{ start: word.startSeconds, end: word.endSeconds }], covered)
							.length > 0
				)
			: [];
		result.set(
			mediaId,
			[...stored.words, ...outside].toSorted(
				(left, right) => left.startSeconds - right.startSeconds
			)
		);
	}
	return result;
}

/**
 * Timeline-ordered words of the clips in scope (clip or caption ids), or of the whole timeline.
 * Reactive over the timeline and loaded transcripts.
 */
export function timelineTranscript(scope?: readonly string[]): TranscriptSourceWord[] {
	const items = timelineStore.items;
	const fps = timelineStore.fps;
	return timelineTranscriptWords(items, transcriptWordsByMedia(items, fps), fps, scope);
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

/** Cut the media under the selected words from every linked track, as one undo step. */
export function removeTranscriptWords(words: readonly TranscriptSourceWord[]): RangeRemovalResult {
	return removeTranscriptItemRanges(
		Object.fromEntries(
			Object.entries(buildTranscriptSelectionRanges(words)).map(([id, target]) => [
				id,
				target.ranges
			])
		)
	);
}

/** Words cut out between back-to-back pieces of a recording, in timeline order. Reactive. */
export function timelineDeletedWordGaps(): DeletedWordGap[] {
	const items = timelineStore.items;
	const fps = timelineStore.fps;
	return deletedWordGaps(items, transcriptWordsByMedia(items, fps), fps);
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
