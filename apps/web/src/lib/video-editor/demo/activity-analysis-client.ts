import type { Request, Response } from './activity-analysis.worker.ts';
import type { Suggestion } from './activity-detector.ts';
import type { ScreenAnalysisResult } from './screen-activity.ts';

export function analyzeScreenRecording(
	request: Request,
	signal: AbortSignal,
	progress: (value: number) => void
): Promise<ScreenAnalysisResult> {
	signal.throwIfAborted();
	const worker = new Worker(new URL('./activity-analysis.worker.ts', import.meta.url), {
		type: 'module'
	});
	let abort: () => void;
	return new Promise<ScreenAnalysisResult>((resolve, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		worker.onerror = () => reject(new Error('Worker'));
		worker.onmessage = ({ data }: MessageEvent<Response>) => {
			if ('progress' in data) progress(data.progress);
			else if ('screen' in data) {
				progress(1);
				resolve(data.screen);
			} else reject(new Error('Analysis'));
		};
		worker.postMessage(request);
	}).finally(() => {
		worker.terminate();
		signal.removeEventListener('abort', abort);
	});
}

export async function analyzeActivity(
	request: Request,
	signal: AbortSignal,
	progress: (value: number) => void
): Promise<Suggestion[]> {
	const result = await analyzeScreenRecording(request, signal, progress);
	return result.suggestions;
}
