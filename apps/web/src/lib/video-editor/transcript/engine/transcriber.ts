import { TranscriptionBridge } from './bridge';
import { DEFAULT_TRANSCRIPTION_MODEL, resolveTranscriptionEngine } from './models';
import type {
	EngineTranscriptWord,
	PCMChunk,
	ResolvedTranscriptionEngine,
	TranscriptSegment,
	TranscribeOptions
} from '@openpost/editor-shared/transcript';
import type { SourceRange } from '../../timeline/source-range';
import type { FastCutWindowPlan } from './lib/cut-audio-mix';

export interface EngineTranscribeOptions extends TranscribeOptions {
	/** The long quiet ranges and every separate sound, measured during decode in source seconds. */
	onQuietRanges?: (ranges: SourceRange[], sounds: SourceRange[]) => void;
}

export class BrowserTranscriber {
	private readonly defaults: EngineTranscribeOptions;

	constructor(defaults: EngineTranscribeOptions = {}) {
		this.defaults = defaults;
	}

	transcribe(file: File, options: EngineTranscribeOptions = {}): TranscriptionJob {
		return new TranscriptionJob(file, { ...this.defaults, ...options });
	}
}

export class TranscriptionJob implements AsyncIterable<TranscriptSegment> {
	readonly resolved: ResolvedTranscriptionEngine;
	private readonly file: File;
	private readonly options: EngineTranscribeOptions;
	private readonly queue: TranscriptSegment[] = [];
	private bridge: TranscriptionBridge | null = null;
	private wake: (() => void) | null = null;
	private failure: Error | null = null;
	private done = false;
	private started = false;
	private abortCleanup: (() => void) | null = null;

	constructor(file: File, options: EngineTranscribeOptions) {
		this.file = file;
		this.options = options;
		this.resolved = resolveTranscriptionEngine(
			options.model ?? DEFAULT_TRANSCRIPTION_MODEL,
			options.language
		);
		if (this.resolved.fallbackReason) options.onFallback?.(this.resolved);
	}

	async *[Symbol.asyncIterator](): AsyncGenerator<TranscriptSegment> {
		this.start();
		while (true) {
			const next = this.queue.shift();
			if (next) yield next;
			else if (this.failure) throw this.failure;
			else if (this.done) return;
			else await new Promise<void>((resolve) => (this.wake = resolve));
		}
	}

	async collect(): Promise<TranscriptSegment[]> {
		const segments: TranscriptSegment[] = [];
		for await (const segment of this) segments.push(segment);
		return segments;
	}

	cancel(reason = 'Transcription cancelled'): void {
		if (this.done || this.failure) return;
		this.bridge?.cancel();
		this.failure = new DOMException(reason, 'AbortError');
		this.cleanup();
		this.notify();
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		if (this.options.signal?.aborted) {
			this.cancel();
			return;
		}
		const abort = (): void => this.cancel();
		this.options.signal?.addEventListener('abort', abort, { once: true });
		this.abortCleanup = () => this.options.signal?.removeEventListener('abort', abort);
		this.bridge = new TranscriptionBridge({
			onSegment: (segment) => {
				this.queue.push(segment);
				this.options.onSegment?.(segment);
				this.notify();
			},
			onProgress: (event) => this.options.onProgress?.(event),
			onRuntimeInfo: (info) => this.options.onRuntimeInfo?.(info),
			...(this.options.onQuietRanges && { onQuietRanges: this.options.onQuietRanges }),
			onDone: () => {
				this.done = true;
				this.cleanup();
				this.notify();
			},
			onError: (message) => {
				this.failure = new Error(message);
				this.cleanup();
				this.notify();
			}
		});
		try {
			this.bridge.start(
				this.file,
				this.resolved.model,
				this.options.language,
				this.options.quantization ?? 'hybrid',
				this.resolved.engine,
				this.options.sourceStartSeconds,
				this.options.sourceEndSeconds,
				this.options.audioTrackIndex
			);
		} catch (error) {
			this.failure = error instanceof Error ? error : new Error(String(error));
			this.cleanup();
			this.notify();
		}
	}

	private cleanup(): void {
		this.abortCleanup?.();
		this.abortCleanup = null;
	}

	private notify(): void {
		const wake = this.wake;
		this.wake = null;
		wake?.();
	}
}

/**
 * Decode and transcribe merged timeline cut windows directly from source media files in the
 * decoder worker, streaming 16 kHz mono PCM straight into the warm ASR worker.
 */
export function transcribeCutWindows(
	files: Record<string, File>,
	windows: readonly FastCutWindowPlan[],
	totalDuration: number,
	options: TranscribeOptions = {}
): Promise<EngineTranscriptWord[]> {
	return runDirectBridge(options, (bridge, resolved) =>
		bridge.startCutWindows(
			files,
			windows,
			totalDuration,
			resolved.model,
			options.language,
			options.quantization ?? 'hybrid',
			resolved.engine
		)
	);
}

/**
 * Transcribe pre-mixed 16 kHz mono `PCMChunk`s directly through the warm ASR worker without
 * encoding or re-decoding an intermediate WAV file.
 */
export function transcribePcmChunks(
	chunks: readonly PCMChunk[],
	options: TranscribeOptions = {}
): Promise<EngineTranscriptWord[]> {
	return runDirectBridge(options, (bridge, resolved) =>
		bridge.startPcmChunks(
			chunks,
			resolved.model,
			options.language,
			options.quantization ?? 'hybrid',
			resolved.engine
		)
	);
}

function runDirectBridge(
	options: TranscribeOptions,
	start: (bridge: TranscriptionBridge, resolved: ResolvedTranscriptionEngine) => void
): Promise<EngineTranscriptWord[]> {
	const resolved = resolveTranscriptionEngine(
		options.model ?? DEFAULT_TRANSCRIPTION_MODEL,
		options.language
	);
	if (resolved.fallbackReason) options.onFallback?.(resolved);
	if (options.signal?.aborted) {
		return Promise.reject(new DOMException('Transcription cancelled', 'AbortError'));
	}
	return new Promise<EngineTranscriptWord[]>((resolve, reject) => {
		const words: EngineTranscriptWord[] = [];
		let settled = false;
		const cleanup = () => {
			options.signal?.removeEventListener('abort', onAbort);
		};
		const bridge = new TranscriptionBridge({
			onSegment: (segment) => {
				if (segment.words) words.push(...segment.words);
				options.onSegment?.(segment);
			},
			onProgress: (event) => options.onProgress?.(event),
			onRuntimeInfo: (info) => options.onRuntimeInfo?.(info),
			onDone: () => {
				if (settled) return;
				settled = true;
				cleanup();
				resolve(words);
			},
			onError: (message) => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(new Error(message));
			}
		});
		const onAbort = () => {
			if (settled) return;
			settled = true;
			cleanup();
			bridge.cancel();
			reject(new DOMException('Transcription cancelled', 'AbortError'));
		};
		options.signal?.addEventListener('abort', onAbort, { once: true });
		try {
			start(bridge, resolved);
		} catch (error) {
			if (!settled) {
				settled = true;
				cleanup();
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		}
	});
}
