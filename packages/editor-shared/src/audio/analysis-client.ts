import type { AudioSilenceRange } from './audio-silence';
import type {
	AudioAnalysisOptions,
	AudioAnalysisRequest,
	AudioAnalysisResponse,
	AudioLevels
} from './analysis-types';

type Answer = Exclude<AudioAnalysisResponse, { type: 'progress' } | { type: 'error' }>;

/** Each request owns a worker, so cancellation also releases decoder and model memory. */
function runAnalysis(
	blob: Blob,
	options: AudioAnalysisRequest['options'],
	signal?: AbortSignal,
	onProgress?: (progress: number) => void
): Promise<Answer> {
	signal?.throwIfAborted();
	return new Promise((resolve, reject) => {
		const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
		const cleanup = () => {
			signal?.removeEventListener('abort', abort);
			worker.terminate();
		};
		const abort = () => {
			cleanup();
			reject(new DOMException('Audio analysis cancelled', 'AbortError'));
		};
		signal?.addEventListener('abort', abort, { once: true });
		worker.onmessage = (event: MessageEvent<AudioAnalysisResponse>) => {
			if (event.data.type === 'progress') {
				onProgress?.(event.data.progress);
				return;
			}
			cleanup();
			if (event.data.type === 'error') reject(new Error(event.data.message));
			else resolve(event.data);
		};
		worker.onerror = (event) => {
			cleanup();
			reject(new Error(event.message || 'Audio analysis failed'));
		};
		try {
			worker.postMessage({ blob, options } satisfies AudioAnalysisRequest);
		} catch (error) {
			cleanup();
			reject(error);
		}
	});
}

export async function analyzeAudioBlob(
	blob: Blob,
	{ signal, onProgress, ...settings }: AudioAnalysisOptions
): Promise<AudioSilenceRange[]> {
	// Reactive selections must become plain wire data without changing the chosen streams.
	const audioTrackIndices = settings.audioTrackIndices && Array.from(settings.audioTrackIndices);
	const answer = await runAnalysis(blob, { ...settings, audioTrackIndices }, signal, onProgress);
	if (answer.type !== 'result') throw new Error('Audio analysis failed');
	return answer.ranges;
}

/** How loud a recording is every hundredth of a second. */
export async function measureAudioLevels(blob: Blob, signal?: AbortSignal): Promise<AudioLevels> {
	const answer = await runAnalysis(blob, { mode: 'levels' }, signal);
	if (answer.type !== 'levels') throw new Error('Audio analysis failed');
	return { step: answer.step, levels: answer.levels };
}
