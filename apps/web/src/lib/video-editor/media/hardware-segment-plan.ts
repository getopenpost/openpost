/**
 * Merges adjacent non-splice segments for hardware encoders so each session pays fewer
 * flush stalls and warm-up frames while keeping splice boundaries intact.
 */
import type { VideoSegment } from './render-segments';

/** Cap per-segment compressed bytes so buffered lookahead stays bounded in RAM. */
const MAX_HARDWARE_SEGMENT_BYTES = 64 * 1024 * 1024;
const MAX_HARDWARE_RUN_SECONDS = 45;
const ONE_WAVE_SECONDS_PER_HW_WORKER = 30;

export interface HardwareCoalesceOptions {
	fps: number;
	bitrate: number;
	hwWorkers: number;
	flushCostFrames: number;
	/** Frame offsets (e.g. prepared piece borders) that coalescing must never merge across. */
	lockedBoundaries?: ReadonlySet<number>;
}

export interface CoalescedSegments {
	segments: VideoSegment[];
	workCosts: number[];
}

function maxRunFramesFor(fps: number, bitrate: number): number {
	const safeBitrate = Number.isFinite(bitrate) && bitrate > 0 ? bitrate : 12_000_000;
	const byBytesSeconds = Math.floor((MAX_HARDWARE_SEGMENT_BYTES * 8) / safeBitrate);
	const maxSeconds = Math.max(12, Math.min(MAX_HARDWARE_RUN_SECONDS, byBytesSeconds));
	return Math.max(1, Math.round(maxSeconds * fps));
}

/** Segments whose encoding strategy or stream borders must never be merged across. */
function isFixedSegment(segment: VideoSegment): boolean {
	return segment.splice !== undefined || segment.damage !== undefined;
}

/**
 * Coalesce adjacent encoded segments when hardware flush overhead is significant.
 * Leaves spliced (copied) and damage-tracked (static/partial/probe/repeat) segments untouched
 * and preserves every remaining cut point, frame coverage, and warm-up count.
 */
export function coalesceHardwareSegments(
	segments: readonly VideoSegment[],
	workCosts: readonly number[],
	options: HardwareCoalesceOptions
): CoalescedSegments {
	const { fps, bitrate, hwWorkers, flushCostFrames, lockedBoundaries } = options;
	if (hwWorkers <= 0 || flushCostFrames <= 0 || segments.length <= 1) {
		return { segments: [...segments], workCosts: [...workCosts] };
	}

	const totalEncodedFrames = segments.reduce(
		(sum, segment) => sum + (isFixedSegment(segment) ? 0 : segment.frameCount),
		0
	);
	if (totalEncodedFrames <= 0) {
		return { segments: [...segments], workCosts: [...workCosts] };
	}

	const totalEncodedSeconds = totalEncodedFrames / Math.max(1, fps);
	const maxRunFrames = maxRunFramesFor(fps, bitrate);

	// Aim for one contiguous wave per hardware session on typical exports (up to 30s/session).
	const targetPieces =
		totalEncodedSeconds <= hwWorkers * ONE_WAVE_SECONDS_PER_HW_WORKER
			? hwWorkers
			: Math.ceil(totalEncodedSeconds / Math.min(MAX_HARDWARE_RUN_SECONDS, 22));

	const targetFrames = Math.min(
		maxRunFrames,
		Math.max(Math.round(fps * 4), Math.ceil(totalEncodedFrames / Math.max(1, targetPieces)))
	);

	const minEncodedSegments = Math.max(1, hwWorkers);
	const cappedFlushFrames = Math.min(Math.max(1, flushCostFrames), Math.round(fps * 2));

	// Precompute how many plain encoded segments exist strictly after each index so
	// coalescing never leaves any worker idle on a short or clip-cut timeline.
	const remainingEncodedAfter = new Array<number>(segments.length).fill(0);
	let remaining = 0;
	for (let i = segments.length - 1; i >= 0; i--) {
		remainingEncodedAfter[i] = remaining;
		if (!isFixedSegment(segments[i]!)) remaining++;
	}

	const merged: VideoSegment[] = [];
	const mergedCosts: number[] = [];
	let mergedEncodedCount = 0;

	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i]!;
		const cost = workCosts[i] ?? segment.frameCount;
		const prev = merged.at(-1);
		if (
			prev &&
			!isFixedSegment(prev) &&
			!isFixedSegment(segment) &&
			!lockedBoundaries?.has(segment.firstFrame) &&
			prev.firstFrame + prev.frameCount === segment.firstFrame &&
			mergedEncodedCount + remainingEncodedAfter[i]! >= minEncodedSegments
		) {
			const combinedFrames = prev.frameCount + segment.frameCount;
			// Merge when the combined span stays near target (or absorbs a tiny trailing sliver
			// whose flush cost rivals its encode work).
			const withinTarget = combinedFrames <= Math.round(targetFrames * 1.15);
			const tinyTail =
				segment.frameCount <= Math.max(Math.round(fps * 3), cappedFlushFrames * 2) &&
				combinedFrames <= maxRunFrames;
			if (combinedFrames <= maxRunFrames && (withinTarget || tinyTail)) {
				prev.frameCount = combinedFrames;
				// Removing the interior cut eliminates the second segment's warm-up work.
				const droppedWarmUp = segment.warmUpFrames ?? 0;
				mergedCosts[mergedCosts.length - 1] =
					mergedCosts[mergedCosts.length - 1]! + Math.max(1, cost - droppedWarmUp);
				continue;
			}
		}
		merged.push({ ...segment, index: merged.length });
		mergedCosts.push(cost);
		if (!isFixedSegment(segment)) mergedEncodedCount++;
	}

	for (let i = 0; i < merged.length; i++) {
		merged[i]!.index = i;
	}
	return { segments: merged, workCosts: mergedCosts };
}
