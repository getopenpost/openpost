import type { Request, Response } from './activity-analysis.worker.ts';
import type { Suggestion } from './activity-detector.ts';
export function analyzeActivity(
	request: Request,
	signal: AbortSignal,
	progress: (value: number) => void
) {
	signal.throwIfAborted();
	const worker = new Worker(new URL('./activity-analysis.worker.ts', import.meta.url), {
		type: 'module'
	});
	let abort: () => void;
	return new Promise<Suggestion[]>((resolve, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		worker.onerror = () => reject(new Error('Worker'));
		worker.onmessage = ({ data }: MessageEvent<Response>) => {
			if ('progress' in data) progress(data.progress);
			else if ('results' in data) resolve(data.results);
			else reject(new Error('Analysis'));
		};
		worker.postMessage(request);
	}).finally(() => {
		worker.terminate();
		signal.removeEventListener('abort', abort);
	});
}
