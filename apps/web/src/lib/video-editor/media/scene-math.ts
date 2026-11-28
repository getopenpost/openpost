/**
 * Pure cut-position mapping for scene splits. Kept free of mediabunny/DOM
 * types so it can be unit-tested directly.
 */

export interface CutFrameMapping {
	/** Cut positions in the media's own source frames. */
	cutSourceFrames: number[];
	sourceFps: number;
	sourceStart?: number;
	speed?: number;
	from: number;
	timelineFps: number;
}

/**
 * Map source-frame cut positions onto timeline frames within one item,
 * inverting the same source-window math `_splitItem` uses when it shifts
 * the right piece.
 */
export function cutFramesForItem(mapping: CutFrameMapping): number[] {
	const speed = mapping.speed && mapping.speed > 0 ? mapping.speed : 1;
	const sourceFps = mapping.sourceFps > 0 ? mapping.sourceFps : mapping.timelineFps;
	const sourceStart = mapping.sourceStart ?? 0;
	return mapping.cutSourceFrames.map(
		(sourceFrame) =>
			mapping.from +
			Math.round(((sourceFrame - sourceStart) / sourceFps / speed) * mapping.timelineFps)
	);
}
