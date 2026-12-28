/**
 * Words cut out of the timeline by a transcript edit, cleanup or a ripple cut. When two pieces of
 * one recording sit back to back on a track and the source skips ahead between them, the words
 * in the skipped source range are deleted words: the Speech script shows them struck through
 * where they were, and restoring one puts the whole skipped range back (Descript's ignored text).
 *
 * Pure: the reactive facade and the restore edit are in `timeline-transcript.svelte.ts`.
 */
import type { TimelineItem } from '../project/types';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames';
import type { TranscriptWord } from './cues';
import { forEachWordInSourceSpan, type SourceWordsByMedia } from './source-transcript-model';

export interface DeletedWordGap {
	/** Stable while the two pieces keep their ids and trims. */
	id: string;
	mediaId: string;
	/** The piece before the cut; restoring extends it. */
	leftItemId: string;
	rightItemId: string;
	/** Skipped source range, in source-media seconds. */
	start: number;
	end: number;
	words: TranscriptWord[];
	/** Timeline frame of the cut. */
	frame: number;
}

const EPSILON_SECONDS = 1e-3;

function isPlayableClip(item: TimelineItem): boolean {
	return (item.type === 'video' || item.type === 'audio') && Boolean(item.mediaId);
}

function overlapSeconds(word: TranscriptWord, span: { start: number; end: number }): number {
	return Math.max(0, Math.min(span.end, word.endSeconds) - Math.max(span.start, word.startSeconds));
}

/** Back-to-back pieces of a recording with a cut between them, even if its words are gone. */
export function* skippedSourceRanges(items: readonly TimelineItem[], timelineFps: number) {
	const byTrack = new Map<string, TimelineItem[]>();
	for (const item of items) {
		if (!isPlayableClip(item) || item.isReversed) continue;
		const list = byTrack.get(item.trackId) ?? [];
		list.push(item);
		byTrack.set(item.trackId, list);
	}
	for (const pieces of byTrack.values()) {
		pieces.sort((left, right) => left.from - right.from);
		for (let index = 1; index < pieces.length; index += 1) {
			const left = pieces[index - 1]!;
			const right = pieces[index]!;
			if (
				left.mediaId !== right.mediaId ||
				left.from + left.durationInFrames !== right.from ||
				(left.speed ?? 1) !== (right.speed ?? 1)
			)
				continue;
			const leftSpan = getItemSourceSpanSeconds(left, timelineFps);
			const rightSpan = getItemSourceSpanSeconds(right, timelineFps);
			if (!leftSpan || !rightSpan || rightSpan.start - leftSpan.end <= EPSILON_SECONDS) continue;
			yield { left, right, leftSpan, rightSpan };
		}
	}
}

/** Cuts between back-to-back pieces of one recording that skipped transcribed words. */
export function deletedWordGaps(
	items: readonly TimelineItem[],
	wordsByMedia: SourceWordsByMedia,
	timelineFps: number
): DeletedWordGap[] {
	const seen = new Set<string>();
	const gaps: DeletedWordGap[] = [];
	for (const { left, right, leftSpan, rightSpan } of skippedSourceRanges(items, timelineFps)) {
		// Cuts snap to frames, so a word whose edge either piece keeps for less than a frame
		// still counts as cut: it no longer plays, and it must stay restorable.
		const frameSeconds = (left.speed ?? 1) / timelineFps + EPSILON_SECONDS;
		const mediaWords = wordsByMedia.get(left.mediaId!);
		if (!mediaWords?.length) continue;
		const words: TranscriptWord[] = [];
		forEachWordInSourceSpan(
			mediaWords,
			leftSpan.end + EPSILON_SECONDS,
			rightSpan.start - EPSILON_SECONDS,
			(word) => {
				if (
					overlapSeconds(word, leftSpan) < frameSeconds &&
					overlapSeconds(word, rightSpan) < frameSeconds
				) {
					words.push(word);
				}
			}
		);
		if (words.length === 0) continue;
		// Linked video and audio pieces describe the same cut once.
		const key = `${left.mediaId}:${leftSpan.end.toFixed(3)}:${rightSpan.start.toFixed(3)}:${right.from}`;
		if (seen.has(key)) continue;
		seen.add(key);
		gaps.push({
			id: `${left.id}|${right.id}`,
			mediaId: left.mediaId!,
			leftItemId: left.id,
			rightItemId: right.id,
			start: leftSpan.end,
			end: rightSpan.start,
			words,
			frame: right.from
		});
	}
	return gaps.sort((left, right) => left.frame - right.frame);
}
