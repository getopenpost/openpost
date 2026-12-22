/** What `motion_analyze` answers to the connected agent. */
import {
	SPARSE_SAMPLE_SECONDS,
	type SourceMotionAnalysis
} from '#lib/video-editor/media/source-motion/source-motion.ts';
import { analyzeSourceMotion } from '#lib/video-editor/media/source-motion/source-motion-client.ts';
import { MAX_RANGES, createAnalysisTool, longestRanges, rangePairs, round } from './analysis-jobs';

/** Longer ranges use keyframes only: decoding every frame of an hour takes minutes. */
const MAX_EXACT_SECONDS = 1200;

function motionAnalysisRecord(analysis: SourceMotionAnalysis) {
	const { range, ranges, pauses, levels, sampleSeconds } = analysis;
	return {
		range_seconds: [round(range.start, 1), round(range.end, 1)],
		sample_seconds: round(sampleSeconds, 2),
		...(sampleSeconds > SPARSE_SAMPLE_SECONDS && {
			next: `Samples are far apart because this file has few keyframes. Ask for at most ${MAX_EXACT_SECONDS} seconds to sample every second`
		}),
		ranges: longestRanges(ranges).map(({ kind, start, end, motionPercent }) => ({
			kind,
			start_seconds: round(start, 1),
			end_seconds: round(end, 1),
			motion_percent: round(motionPercent, 1)
		})),
		...(ranges.length > MAX_RANGES && { ranges_total: ranges.length }),
		pauses: rangePairs(pauses),
		...(pauses.length > MAX_RANGES && { pauses_total: pauses.length }),
		still_below_percent: round(analysis.stillBelowPercent, 1),
		large_from_percent: round(analysis.largeFromPercent, 1),
		window_seconds: round(levels.windowSeconds, 1),
		levels_percent: levels.percent.map((level) => round(level, 1))
	};
}

export const analyzeMotionForAgent = createAnalysisTool({
	name: 'motion_analyze',
	label: 'Motion analysis',
	run: (request, options) =>
		analyzeSourceMotion({ ...request, maxExactSeconds: MAX_EXACT_SECONDS }, options),
	record: motionAnalysisRecord
});
