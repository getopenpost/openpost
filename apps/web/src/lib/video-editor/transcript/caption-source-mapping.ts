import type { TimelineItem, TranscriptCaptionSource } from '../project/types';
import type { SourceRange } from '../timeline/source-range';

export interface ResolvedTranscriptCaptionTiming {
	sourceStartSeconds: number;
	sourceEndSeconds: number;
	playbackSpeed: number;
	isReversed: boolean;
}

export interface CaptionFrameRange {
	start: number;
	end: number;
}

/** A direct cue edit detaches a transcript caption layer so later transcript changes keep it. */
export function detachedCaptionPatch(
	item: TimelineItem
): Pick<TimelineItem, 'captionSource'> | null {
	return item.captionSource?.type === 'transcript' && !item.captionSource.detached
		? { captionSource: { ...item.captionSource, detached: true } }
		: null;
}

/** Generated cues use clip-local frames; imported subtitle files use sequence frames. */
export function captionTimelineOffset(item: TimelineItem): number {
	return item.captionSource?.type === 'transcript' ? item.from : 0;
}

export function resolveTranscriptCaptionTiming(
	source: TranscriptCaptionSource,
	sourceItem: TimelineItem | null | undefined,
	timelineFps: number
): ResolvedTranscriptCaptionTiming {
	const sourceFps =
		sourceItem?.sourceFps && sourceItem.sourceFps > 0 ? sourceItem.sourceFps : timelineFps;
	const sourceStartSeconds =
		source.sourceStartSeconds ?? Math.max(0, (sourceItem?.sourceStart ?? 0) / sourceFps);
	const playbackSpeed =
		source.playbackSpeed && source.playbackSpeed > 0
			? source.playbackSpeed
			: sourceItem?.speed && sourceItem.speed > 0
				? sourceItem.speed
				: 1;
	const derivedEnd =
		sourceStartSeconds +
		((sourceItem?.durationInFrames ?? 0) * playbackSpeed) / Math.max(1, timelineFps);
	const sourceEndSeconds = Math.max(
		sourceStartSeconds,
		source.sourceEndSeconds ??
			(sourceItem?.sourceEnd == null ? derivedEnd : sourceItem.sourceEnd / sourceFps)
	);
	return {
		sourceStartSeconds,
		sourceEndSeconds,
		playbackSpeed,
		isReversed: source.isReversed ?? sourceItem?.isReversed === true
	};
}

export function captionFramesToSourceRange(
	startFrame: number,
	endFrame: number,
	timing: ResolvedTranscriptCaptionTiming,
	timelineFps: number
): SourceRange {
	if (timing.isReversed) {
		return {
			start: timing.sourceEndSeconds - (endFrame * timing.playbackSpeed) / Math.max(1, timelineFps),
			end: timing.sourceEndSeconds - (startFrame * timing.playbackSpeed) / Math.max(1, timelineFps)
		};
	}
	return {
		start:
			timing.sourceStartSeconds + (startFrame * timing.playbackSpeed) / Math.max(1, timelineFps),
		end: timing.sourceStartSeconds + (endFrame * timing.playbackSpeed) / Math.max(1, timelineFps)
	};
}
