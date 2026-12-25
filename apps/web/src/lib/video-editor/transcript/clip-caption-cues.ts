/** Caption cues for one clip, built from transcript words at the clip's own speed. */
import type { SubtitleCue, TimelineItem } from '../project/types';
import { hasVariableSpeed, sourceFrameToTimelineOffset } from '../timeline/source-time-map';
import {
	getMediaSourceFps,
	sourceSecondsToTimelinePosition
} from '../timeline/utils/media-item-frames';
import { buildCuesFromWords, type TranscriptWord } from './cues';
import { buildCueText, getCueFormatFlags, parseSubtitleCueText } from './subtitle-cue-format';

export interface CaptionCueLayout {
	wordsPerLine?: number;
	maxLines?: number;
	maxCharsPerLine?: number;
}

export function sourceWindowSeconds(item: TimelineItem, timelineFps: number) {
	const sourceFps = getMediaSourceFps(item, timelineFps);
	const speed = item.speed && item.speed > 0 ? item.speed : 1;
	const sourceStart = item.sourceStart ?? 0;
	const sourceEnd =
		item.sourceEnd ??
		sourceStart + (item.durationInFrames * speed * sourceFps) / Math.max(1, timelineFps);
	const start = Math.max(0, sourceStart / sourceFps);
	const end = Math.max(start, sourceEnd / sourceFps);
	return { start, end };
}

/** Rebuilt cues keep the bold, italic, underline and alignment of the cue they overlap most. */
export function carryCueFormatting(
	previous: readonly SubtitleCue[],
	next: SubtitleCue[]
): SubtitleCue[] {
	if (previous.length === 0) return next;
	return next.map((cue) => {
		let best: SubtitleCue | undefined;
		let bestOverlap = 0;
		for (const old of previous) {
			const overlap =
				Math.min(old.endFrame, cue.endFrame) - Math.max(old.startFrame, cue.startFrame);
			if (overlap > bestOverlap) {
				best = old;
				bestOverlap = overlap;
			}
		}
		const source = best ?? previous[0]!;
		return {
			...cue,
			text: buildCueText(
				cue.text,
				getCueFormatFlags(parseSubtitleCueText(source.text)),
				source.text
			)
		};
	});
}

/**
 * Build clip-local subtitle cues from words timed relative to the clip's source
 * window (`0 .. sourceEnd - sourceStart`), honoring constant speed, speed ramps
 * and reverse playback.
 */
export function buildTranscriptCaptionCues(
	source: TimelineItem,
	windowWords: readonly TranscriptWord[],
	timelineFps: number,
	layout: CaptionCueLayout = {}
): SubtitleCue[] {
	const safeFps = Math.max(1, timelineFps);
	const { start: windowStart } = sourceWindowSeconds(source, safeFps);
	const sourceFps = getMediaSourceFps(source, safeFps);
	const mappedWords: TranscriptWord[] = [];
	for (const word of windowWords) {
		const absStart = windowStart + word.startSeconds;
		const absEnd = windowStart + word.endSeconds;
		let firstOffset: number;
		let secondOffset: number;
		if (hasVariableSpeed(source)) {
			firstOffset = sourceFrameToTimelineOffset(source, absStart * sourceFps, safeFps);
			secondOffset = sourceFrameToTimelineOffset(source, absEnd * sourceFps, safeFps);
		} else {
			firstOffset = sourceSecondsToTimelinePosition(source, absStart, safeFps) - source.from;
			secondOffset = sourceSecondsToTimelinePosition(source, absEnd, safeFps) - source.from;
		}
		const startOffset = Math.max(
			0,
			Math.min(source.durationInFrames, Math.min(firstOffset, secondOffset))
		);
		const endOffset = Math.max(
			0,
			Math.min(source.durationInFrames, Math.max(firstOffset, secondOffset))
		);
		if (endOffset <= startOffset) continue;
		mappedWords.push({
			text: word.text,
			startSeconds: startOffset / safeFps,
			endSeconds: endOffset / safeFps
		});
	}
	mappedWords.sort((left, right) => left.startSeconds - right.startSeconds);
	return buildCuesFromWords(mappedWords, {
		fps: safeFps,
		maxWordsPerLine: layout.wordsPerLine,
		maxLines: layout.maxLines,
		maxCharsPerLine: layout.maxCharsPerLine
	});
}
