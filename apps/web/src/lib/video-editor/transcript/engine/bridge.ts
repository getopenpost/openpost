import { m } from '#lib/paraglide/messages.js';
import {
	MODEL_IDS,
	type MainThreadMessage,
	type PCMChunk,
	type TranscriptionEngine,
	type TranscribeProgress,
	type TranscribeRuntimeInfo,
	type TranscriptionModel,
	type TranscriptionQuantization,
	type TranscriptSegment
} from '@openpost/editor-shared/transcript';
import type { SourceRange } from '../../timeline/source-range';
import type { FastCutWindowPlan } from './lib/cut-audio-mix';
import type { DecoderInitMessage } from './workers/decoder.worker';
import {
	acquireTranscriptionWorker,
	disposeTranscriptionWorker,
	onTranscriptionWorkerUnload,
	releaseTranscriptionWorker
} from './lib/transcription-worker-pool';

type DecoderMainMessage =
	| MainThreadMessage
	| { type: 'quiet-ranges'; ranges: SourceRange[]; sounds: SourceRange[] };

export interface TranscriptionBridgeCallbacks {
	onSegment: (segment: TranscriptSegment) => void;
	onProgress: (event: TranscribeProgress) => void;
	onRuntimeInfo: (info: TranscribeRuntimeInfo) => void;
	onQuietRanges?: (ranges: SourceRange[], sounds: SourceRange[]) => void;
	onDone: () => void;
	onError: (message: string) => void;
}

/**
 * One transcription job. Audio decoding stays in a short-lived worker while the heavy ASR
 * worker remains warm for the next job. MessageChannel backpressure caps decoded PCM in memory.
 */
export class TranscriptionBridge {
	private readonly callbacks: TranscriptionBridgeCallbacks;
	private decoder: Worker | null = null;
	private engineWorker: Worker | null = null;
	private activeEngine: TranscriptionEngine = 'whisper';
	private engineReady = false;
	private detachEngine: (() => void) | null = null;
	private closePorts: (() => void) | null = null;
	private detachUnload: (() => void) | null = null;
	private ended = false;

	constructor(callbacks: TranscriptionBridgeCallbacks) {
		this.callbacks = callbacks;
	}

	start(
		file: File,
		model: TranscriptionModel,
		language: string | undefined,
		quantization: TranscriptionQuantization,
		engine: TranscriptionEngine,
		sourceStartSeconds = 0,
		sourceEndSeconds?: number,
		audioTrackIndex?: number
	): void {
		this.startWithDecoderMessage(
			{
				type: 'init',
				file,
				engine,
				collectQuietRanges: Boolean(this.callbacks.onQuietRanges),
				sourceStartSeconds,
				sourceEndSeconds,
				audioTrackIndex
			},
			model,
			language,
			quantization,
			engine
		);
	}

	startCutWindows(
		files: Record<string, File>,
		windows: readonly FastCutWindowPlan[],
		totalDuration: number,
		model: TranscriptionModel,
		language: string | undefined,
		quantization: TranscriptionQuantization,
		engine: TranscriptionEngine
	): void {
		this.startWithDecoderMessage(
			{
				type: 'init-cut-windows',
				files,
				windows,
				totalDuration
			},
			model,
			language,
			quantization,
			engine
		);
	}

	startPcmChunks(
		chunks: readonly PCMChunk[],
		model: TranscriptionModel,
		language: string | undefined,
		quantization: TranscriptionQuantization,
		engine: TranscriptionEngine
	): void {
		if (this.decoder || this.engineWorker) throw new Error('Transcription job already started');
		this.activeEngine = engine;
		this.engineReady = false;
		const engineWorker = acquireTranscriptionWorker(engine);
		this.engineWorker = engineWorker;

		const { port1, port2 } = new MessageChannel();
		this.closePorts = () => {
			port1.close();
			port2.close();
		};
		let nextIndex = 0;
		const pump = (depth = 0) => {
			while (!this.ended && nextIndex < chunks.length && depth < 8) {
				const chunk = chunks[nextIndex++]!;
				const samplesCopy = chunk.samples.slice();
				port1.postMessage({ ...chunk, samples: samplesCopy }, [samplesCopy.buffer]);
				depth += 1;
			}
		};
		port1.onmessage = (event: MessageEvent<number>) => pump(event.data);

		this.attachEngineWorker(engineWorker, engine, () => pump(0));
		engineWorker.postMessage({ type: 'port', port: port2 }, [port2]);
		engineWorker.postMessage({
			type: 'init',
			modelId: MODEL_IDS[model],
			language: language || undefined,
			quantization
		});
	}

	private startWithDecoderMessage(
		decoderInit: DecoderInitMessage,
		model: TranscriptionModel,
		language: string | undefined,
		quantization: TranscriptionQuantization,
		engine: TranscriptionEngine
	): void {
		if (this.decoder || this.engineWorker) throw new Error('Transcription job already started');
		this.activeEngine = engine;
		this.engineReady = false;
		const engineWorker = acquireTranscriptionWorker(engine);
		const decoder = new Worker(new URL('./workers/decoder.worker.ts', import.meta.url), {
			type: 'module'
		});
		this.engineWorker = engineWorker;
		this.decoder = decoder;

		this.attachEngineWorker(engineWorker, engine, () => {
			decoder.postMessage({ type: 'decode' });
		});

		decoder.onmessage = (event: MessageEvent<DecoderMainMessage>): void => {
			if (this.ended) return;
			const data = event.data;
			if (data.type === 'audio-ready') {
				engineWorker.postMessage({
					type: 'init',
					modelId: MODEL_IDS[model],
					language: language || undefined,
					quantization
				});
			} else if (data.type === 'quiet-ranges') {
				this.callbacks.onQuietRanges?.(data.ranges, data.sounds);
			} else if (data.type === 'progress') {
				this.callbacks.onProgress(data.event);
			} else if (data.type === 'error') {
				this.callbacks.onError(
					data.code === 'no-audio'
						? m.video_editor_transcribe_no_audio()
						: `Audio decoder: ${data.message}`
				);
				this.finish(true);
			}
		};
		decoder.onerror = (event): void => {
			this.callbacks.onError(event.message || 'Audio decoder failed');
			this.finish(true);
		};

		const { port1, port2 } = new MessageChannel();
		this.closePorts = () => {
			port1.close();
			port2.close();
		};
		decoder.postMessage({ type: 'port', port: port1 }, [port1]);
		engineWorker.postMessage({ type: 'port', port: port2 }, [port2]);
		decoder.postMessage(decoderInit);
	}

	private attachEngineWorker(
		engineWorker: Worker,
		engine: TranscriptionEngine,
		onReady: () => void
	): void {
		const handleEngineMessage = (event: MessageEvent<MainThreadMessage>): void => {
			if (this.ended) return;
			const message = event.data;
			if (message.type === 'ready') {
				this.engineReady = true;
				onReady();
			} else if (message.type === 'segment') {
				this.callbacks.onSegment(message.segment);
			} else if (message.type === 'progress') {
				this.callbacks.onProgress(message.event);
			} else if (message.type === 'runtime') {
				this.callbacks.onRuntimeInfo(message.info);
			} else if (message.type === 'done') {
				this.callbacks.onDone();
				this.finish(false);
			} else if (message.type === 'error') {
				this.callbacks.onError(message.message);
				this.finish(true);
			}
		};
		const handleEngineError = (event: ErrorEvent): void => {
			this.callbacks.onError(event.message || `${engine} worker failed`);
			this.finish(true);
		};
		engineWorker.addEventListener('message', handleEngineMessage);
		engineWorker.addEventListener('error', handleEngineError);
		this.detachEngine = () => {
			engineWorker.removeEventListener('message', handleEngineMessage);
			engineWorker.removeEventListener('error', handleEngineError);
		};
		this.detachUnload = onTranscriptionWorkerUnload(engine, () => {
			if (this.ended) return;
			this.callbacks.onError('Local transcription model was unloaded');
			this.finish(false);
		});
	}

	setPaused(paused: boolean): void {
		if (this.ended) return;
		const message = { type: paused ? 'pause' : 'resume' };
		this.engineWorker?.postMessage(message);
		this.decoder?.postMessage(message);
	}

	cancel(): void {
		if (this.ended) return;
		if (this.activeEngine === 'parakeet' && this.engineReady && this.engineWorker) {
			this.engineWorker.postMessage({ type: 'cancel' });
			this.finish(false);
			return;
		}
		this.finish(true);
	}

	private finish(disposeEngine: boolean): void {
		if (this.ended) return;
		this.ended = true;
		this.detachEngine?.();
		this.detachEngine = null;
		this.detachUnload?.();
		this.detachUnload = null;
		this.decoder?.terminate();
		this.decoder = null;
		this.closePorts?.();
		this.closePorts = null;
		if (this.engineWorker) {
			if (disposeEngine) disposeTranscriptionWorker(this.activeEngine);
			else releaseTranscriptionWorker(this.activeEngine);
			this.engineWorker = null;
		}
	}
}
