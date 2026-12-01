import { paintOrder } from '#lib/video-editor/media/render-plan.ts';
import type { TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';

export function isColorTimelineItem(item: TimelineItem): boolean {
	return item.type !== 'audio' && item.type !== 'subtitle' && item.type !== 'controller';
}

const PICTURE_TYPES = new Set(['video', 'image', 'composition']);

/**
 * The clip the Color page grades when nothing is selected: the topmost visible
 * picture (video, image or nested sequence) under the playhead, else any
 * gradeable item there.
 */
export function colorClipAtFrame(
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	frame: number
): TimelineItem | undefined {
	const candidates = paintOrder([...items], [...tracks])
		.filter(
			(item) =>
				isColorTimelineItem(item) && item.from <= frame && frame < item.from + item.durationInFrames
		)
		.toReversed();
	return candidates.find((item) => PICTURE_TYPES.has(item.type)) ?? candidates[0];
}

/** Resolve a clip's source-native start to the shared one-frame-per-second filmstrip index. */
export function colorClipStartFrameIndex(options: {
	sourceStart?: number;
	sourceDuration?: number;
	sourceFps?: number;
	mediaDuration?: number;
	mediaFps?: number;
}): number {
	const sourceStart = Math.max(0, options.sourceStart ?? 0);
	const sourceFps =
		options.sourceFps && options.sourceFps > 0
			? options.sourceFps
			: options.mediaFps && options.mediaFps > 0
				? options.mediaFps
				: 30;
	const startSeconds =
		options.mediaDuration &&
		options.mediaDuration > 0 &&
		options.sourceDuration &&
		options.sourceDuration > 0
			? (sourceStart / options.sourceDuration) * options.mediaDuration
			: sourceStart / sourceFps;
	return Math.max(0, Math.floor(startSeconds));
}
