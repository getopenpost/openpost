import { runAnalysisWorker, type AnalysisRunOptions } from '../../media/analysis-worker-client';
import type { SourceAudioAnalysis } from './source-audio';
import type { SourceAudioRequest } from './source-audio.worker';

export function analyzeSourceAudio(
	request: SourceAudioRequest,
	options: AnalysisRunOptions
): Promise<SourceAudioAnalysis> {
	return runAnalysisWorker(
		() => new Worker(new URL('./source-audio.worker.ts', import.meta.url), { type: 'module' }),
		request,
		'Audio analysis',
		options
	);
}
