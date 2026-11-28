import type { SubtitleCue, TimelineItem } from '../project/types';
import { captionTimelineOffset } from './caption-source-mapping';
import type { TranscriptSourceWord } from './source-transcript-model';

/** One word of the transcript view, at its timeline frames. */
export interface TranscriptToken {
	id: string;
	/** The clip the word plays through. */
	itemId: string;
	text: string;
	startFrame: number;
	endFrame: number;
	source: TranscriptSourceWord;
}

export function transcriptDocument(words: readonly TranscriptSourceWord[]): TranscriptToken[] {
	return words.map((word) => ({
		id: word.id,
		itemId: word.sourceItemId,
		text: word.text,
		startFrame: word.timelineStartFrame,
		endFrame: word.timelineEndFrame,
		source: word
	}));
}

/** Caption cues generated from the selected words' clips that overlap the selection in time. */
export function selectedTranscriptCues(
	tokens: readonly TranscriptToken[],
	items: readonly TimelineItem[]
): Array<{ item: TimelineItem; cue: SubtitleCue }> {
	if (tokens.length === 0) return [];
	const clipIds = new Set(tokens.map((token) => token.itemId));
	return items.flatMap((item) => {
		if (
			item.type !== 'subtitle' ||
			item.captionSource?.type !== 'transcript' ||
			!clipIds.has(item.captionSource.clipId)
		)
			return [];
		const offset = captionTimelineOffset(item);
		return (item.cues ?? [])
			.filter((cue) =>
				tokens.some(
					(token) =>
						token.itemId === item.captionSource?.clipId &&
						cue.startFrame + offset < token.endFrame &&
						cue.endFrame + offset > token.startFrame
				)
			)
			.map((cue) => ({ item, cue }));
	});
}
