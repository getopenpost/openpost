import type { TimelineItem } from '$lib/video-editor/project/types';

export function isColorTimelineItem(item: TimelineItem): boolean {
	return item.type !== 'audio' && item.type !== 'subtitle' && item.type !== 'controller';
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
