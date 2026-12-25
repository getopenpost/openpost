import type { Request, Response } from './activity-analysis.worker.ts';
import type { Suggestion } from './activity-detector.ts';
import type { ScreenAnalysisResult } from './screen-activity.ts';

function runWorker(
	request: Request,
	signal: AbortSignal,
	progress: (value: number) => void
): Promise<{ results: Suggestion[]; screen?: ScreenAnalysisResult }> {
	signal.throwIfAborted();
	const worker = new Worker(new URL('./activity-analysis.worker.ts', import.meta.url), {
		type: 'module'
	});
	let abort: () => void;
	return new Promise<{ results: Suggestion[]; screen?: ScreenAnalysisResult }>(
		(resolve, reject) => {
			abort = () => reject(signal.reason);
			signal.addEventListener('abort', abort, { once: true });
			worker.onerror = () => reject(new Error('Worker'));
			worker.onmessage = ({ data }: MessageEvent<Response>) => {
				if ('progress' in data) progress(data.progress);
				else if ('results' in data) {
					progress(1);
					resolve(data);
				} else reject(new Error('Analysis'));
			};
			worker.postMessage(request);
		}
	).finally(() => {
		worker.terminate();
		signal.removeEventListener('abort', abort);
	});
}

export async function analyzeScreenRecording(
	request: Omit<Request, 'mode'>,
	signal: AbortSignal,
	progress: (value: number) => void
): Promise<ScreenAnalysisResult> {
	const response = await runWorker({ ...request, mode: 'screen' }, signal, progress);
	if (!response.screen) throw new Error('Analysis');
	return response.screen;
}

export async function analyzeActivity(
	request: Omit<Request, 'mode'>,
	signal: AbortSignal,
	progress: (value: number) => void
): Promise<Suggestion[]> {
	const response = await runWorker({ ...request, mode: 'review' }, signal, progress);
	return response.results;
}
