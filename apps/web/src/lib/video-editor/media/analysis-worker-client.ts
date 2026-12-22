/** What a source analysis worker posts: progress from 0 to 1, then one result or error. */
export type AnalysisWorkerResponse<Analysis> =
	| { type: 'progress'; progress: number }
	| { type: 'result'; analysis: Analysis }
	| { type: 'error'; message: string };

export interface AnalysisRunOptions {
	signal: AbortSignal;
	onProgress: (progress: number) => void;
}

/** Each request owns a worker, so cancelling also releases its decoder and buffers. */
export function runAnalysisWorker<Request, Analysis>(
	createWorker: () => Worker,
	request: Request,
	label: string,
	{ signal, onProgress }: AnalysisRunOptions
): Promise<Analysis> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const worker = createWorker();
		const cleanup = () => {
			signal.removeEventListener('abort', abort);
			worker.terminate();
		};
		const abort = () => {
			cleanup();
			reject(new DOMException(`${label} cancelled`, 'AbortError'));
		};
		signal.addEventListener('abort', abort, { once: true });
		worker.onmessage = ({ data }: MessageEvent<AnalysisWorkerResponse<Analysis>>) => {
			if (data.type === 'progress') {
				onProgress(data.progress);
				return;
			}
			cleanup();
			if (data.type === 'result') resolve(data.analysis);
			else reject(new Error(data.message));
		};
		worker.onerror = (event) => {
			cleanup();
			reject(new Error(event.message || `${label} failed`));
		};
		worker.postMessage(request);
	});
}
