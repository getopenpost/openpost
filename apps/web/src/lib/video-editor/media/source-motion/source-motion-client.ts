import { runAnalysisWorker, type AnalysisRunOptions } from '../analysis-worker-client';
import type { SourceMotionAnalysis } from './source-motion';
import type { SourceMotionRequest } from './source-motion.worker';

export function analyzeSourceMotion(
	request: SourceMotionRequest,
	options: AnalysisRunOptions
): Promise<SourceMotionAnalysis> {
	return runAnalysisWorker(
		() => new Worker(new URL('./source-motion.worker.ts', import.meta.url), { type: 'module' }),
		request,
		'Motion analysis',
		options
	);
}
