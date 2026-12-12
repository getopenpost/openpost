import type {
	EngineTranscriptWord,
	MainThreadMessage,
	PCMChunk,
	TranscriptionWorkerMessage
} from '@openpost/editor-shared/transcript';
import { getChunkStartProgress, transcribingProgressEvent } from '../lib/chunk-progress';
import { PcmTranscriptionQueue, RecentWordFilter } from '../pcm-transcription-queue';

type Initialization = Extract<TranscriptionWorkerMessage, { type: 'init' }>;

interface SpeechModel {
	name: string;
	initialize: (message: Initialization) => Promise<void>;
	transcribe: (chunk: PCMChunk) => Promise<EngineTranscriptWord[]>;
	join: (words: string[]) => string;
}

function parseRejectionReason(reason: unknown): string {
	if (reason instanceof Error) return `${reason.name}: ${reason.message}`;
	return typeof reason === 'string' ? reason : 'Unknown worker error';
}

export function postMain(message: MainThreadMessage): void {
	self.postMessage(message);
}

export function installTranscriptionWorker(model: SpeechModel): void {
	let port: MessagePort | undefined;
	let ready = false;
	let initialization = Promise.resolve();
	const recentWords = new RecentWordFilter();
	const reportError = (message: string) => postMain({ type: 'error', message });
	const queue = new PcmTranscriptionQueue({
		isReady: () => ready,
		reportDepth: (depth) => port?.postMessage(depth),
		reportError,
		async transcribe(chunk) {
			if (chunk.samples.length) {
				const progress = getChunkStartProgress(chunk);
				if (progress !== null)
					postMain({ type: 'progress', event: { stage: 'transcribing', progress } });
				const words = recentWords.accept(await model.transcribe(chunk));
				const first = words[0];
				const last = words.at(-1);
				if (first && last) {
					postMain({
						type: 'segment',
						segment: {
							text: model.join(words.map((word) => word.text)),
							start: first.start,
							end: last.end,
							words
						}
					});
				}
			} else if (!chunk.final) return;
			postMain({ type: 'progress', event: transcribingProgressEvent(chunk) });
			if (chunk.final) postMain({ type: 'done' });
		}
	});

	self.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
		reportError(parseRejectionReason(event.reason));
		event.preventDefault();
	});
	self.addEventListener('error', (event: ErrorEvent) => {
		reportError(
			event.message || (event.error instanceof Error ? event.error.message : 'Worker error')
		);
	});

	self.onmessage = ({ data }: MessageEvent<TranscriptionWorkerMessage>) => {
		switch (data.type) {
			case 'port':
				port?.close();
				port = data.port;
				port.onmessage = (event: MessageEvent<PCMChunk>) => queue.enqueue(event.data);
				break;
			case 'init':
				// Pre-warming and the first job can request the same model concurrently.
				ready = false;
				recentWords.reset();
				queue.reset();
				initialization = initialization.then(async () => {
					try {
						await model.initialize(data);
					} catch (error) {
						reportError(
							`Failed to initialize ${model.name} model: ${error instanceof Error ? error.message : String(error)}`
						);
						return;
					}
					ready = true;
					postMain({ type: 'progress', event: { stage: 'preparing', progress: 1 } });
					postMain({ type: 'ready' });
					queue.start();
				});
				break;
			case 'pause':
				queue.pause();
				break;
			case 'resume':
				queue.resume();
		}
	};
}
