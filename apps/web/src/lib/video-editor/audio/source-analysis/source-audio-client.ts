import type { SourceAudioAnalysis } from './source-audio';
import type { SourceAudioRequest, SourceAudioResponse } from './source-audio.worker';

/** Each request owns a worker, so cancelling also releases its decoder and buffers. */
export function analyzeSourceAudio(
	request: SourceAudioRequest,
	{ signal, onProgress }: { signal: AbortSignal; onProgress: (progress: number) => void }
): Promise<SourceAudioAnalysis> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const worker = new Worker(new URL('./source-audio.worker.ts', import.meta.url), {
			type: 'module'
		});
		const cleanup = () => {
			signal.removeEventListener('abort', abort);
			worker.terminate();
		};
		const abort = () => {
			cleanup();
			reject(new DOMException('Audio analysis cancelled', 'AbortError'));
		};
		signal.addEventListener('abort', abort, { once: true });
		worker.onmessage = ({ data }: MessageEvent<SourceAudioResponse>) => {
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
			reject(new Error(event.message || 'Audio analysis failed'));
		};
		worker.postMessage(request);
	});
}
