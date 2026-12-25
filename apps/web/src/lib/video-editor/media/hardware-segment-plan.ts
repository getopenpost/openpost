/**
 * Hardware-aware segment coalescing built on top of segment-plan.ts.
 *
 * Software segment planning splits timelines into many 4 to 10 s pieces for
 * 6 to 10 CPU workers. On a hardware encoder, every segment boundary stalls
 * the async pipeline for a 45 to 70 ms flush and adds warm-up frames. Merging
 * adjacent non-splice segments keeps the exact clip-cut and source-keyframe
 * boundaries already chosen by segment-plan.ts while reducing flush stalls to
 * roughly one contiguous wave per hardware session.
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
	swWorkers: number;
	flushCostFrames: number;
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

/**
 * Coalesce adjacent encoded segments when hardware flush overhead is significant.
 * Leaves spliced (copied) segments untouched and preserves every remaining cut
 * point, frame coverage, and warm-up count.
 */
export function coalesceHardwareSegments(
	segments: readonly VideoSegment[],
	workCosts: readonly number[],
	options: HardwareCoalesceOptions
): CoalescedSegments {
	const { fps, bitrate, hwWorkers, swWorkers, flushCostFrames } = options;
	if (hwWorkers <= 0 || flushCostFrames <= 0 || segments.length <= 1) {
		return { segments: [...segments], workCosts: [...workCosts] };
	}

	const totalEncodedFrames = segments.reduce(
		(sum, segment) => sum + (segment.splice ? 0 : segment.frameCount),
		0
	);
	if (totalEncodedFrames <= 0) {
		return { segments: [...segments], workCosts: [...workCosts] };
	}

	const totalEncodedSeconds = totalEncodedFrames / Math.max(1, fps);
	const maxRunFrames = maxRunFramesFor(fps, bitrate);

	// Pure hardware: 1 contiguous wave per session on typical exports (up to 30s/session).
	// Hybrid HW+SW: smaller pieces so fast hardware workers take heavy runs and software
	// workers do not become a long-pole straggler at the end.
	const targetPieces =
		swWorkers > 0
			? Math.max(hwWorkers + swWorkers, hwWorkers * 2 + swWorkers)
			: totalEncodedSeconds <= hwWorkers * ONE_WAVE_SECONDS_PER_HW_WORKER
				? hwWorkers
				: Math.ceil(totalEncodedSeconds / Math.min(MAX_HARDWARE_RUN_SECONDS, 22));

	const targetFrames = Math.min(
		maxRunFrames,
		Math.max(Math.round(fps * 4), Math.ceil(totalEncodedFrames / Math.max(1, targetPieces)))
	);

	const minEncodedSegments = Math.max(1, hwWorkers + swWorkers);
	const cappedFlushFrames = Math.min(Math.max(1, flushCostFrames), Math.round(fps * 2));

	// Precompute how many non-splice segments exist strictly after each index so
	// coalescing never leaves any worker idle on a short or clip-cut timeline.
	const remainingEncodedAfter = new Array<number>(segments.length).fill(0);
	let remaining = 0;
	for (let i = segments.length - 1; i >= 0; i--) {
		remainingEncodedAfter[i] = remaining;
		if (!segments[i]!.splice) remaining++;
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
			!prev.splice &&
			!segment.splice &&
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
		if (!segment.splice) mergedEncodedCount++;
	}

	for (let i = 0; i < merged.length; i++) {
		merged[i]!.index = i;
	}
	return { segments: merged, workCosts: mergedCosts };
}
