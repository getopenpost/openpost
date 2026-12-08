import type { EngineTranscriptWord, PCMChunk } from '@openpost/editor-shared/transcript';

const RECENT_WORD_RETENTION_SECONDS = 8;
const DUPLICATE_WORD_START_TOLERANCE_SECONDS = 0.5;

export interface PcmTranscriptionQueueOptions {
	/** True once the model can transcribe. */
	isReady: () => boolean;
	transcribe: (chunk: PCMChunk) => Promise<void>;
	/** Receives the queue depth after each enqueue and dequeue, for decoder backpressure. */
	reportDepth: (depth: number) => void;
	reportError: (message: string) => void;
}

/**
 * Transcribes PCM chunks one at a time in arrival order. A failed chunk reports an error
 * and stops the queue until the next chunk, resume or `start()` call.
 */
export class PcmTranscriptionQueue {
	private readonly chunks: PCMChunk[] = [];
	private processing = false;
	private paused = false;

	constructor(private readonly options: PcmTranscriptionQueueOptions) {}

	enqueue(chunk: PCMChunk): void {
		this.chunks.push(chunk);
		this.options.reportDepth(this.chunks.length);
		this.start();
	}

	/** Drop queued chunks and unpause for a new job. */
	reset(): void {
		this.chunks.length = 0;
		this.processing = false;
		this.paused = false;
	}

	pause(): void {
		this.paused = true;
	}

	resume(): void {
		if (!this.paused) return;
		this.paused = false;
		this.start();
	}

	/** Process queued chunks when the model is ready and the queue is idle. */
	start(): void {
		if (this.options.isReady() && !this.processing && !this.paused && this.chunks.length > 0) {
			void this.processNext();
		}
	}

	private async processNext(): Promise<void> {
		if (!this.options.isReady() || this.paused) {
			this.processing = false;
			return;
		}
		const chunk = this.chunks.shift();
		if (!chunk) {
			this.processing = false;
			return;
		}
		this.processing = true;
		this.options.reportDepth(this.chunks.length);
		try {
			await this.options.transcribe(chunk);
		} catch (error) {
			this.options.reportError(error instanceof Error ? error.message : String(error));
			this.processing = false;
			return;
		}
		this.processing = false;
		if (this.chunks.length > 0 && !this.paused) void this.processNext();
	}
}

function normalizeWordText(text: string): string {
	return text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Drops words that repeat a recently emitted word, so overlapping chunk windows do not
 * produce the same word twice. A repeat has the same normalized text and either starts
 * within half a second of the earlier word or overlaps it in time.
 */
export class RecentWordFilter {
	private readonly recent: EngineTranscriptWord[] = [];

	reset(): void {
		this.recent.length = 0;
	}

	/** Return the words not already emitted, and remember them for later chunks. */
	accept(words: EngineTranscriptWord[]): EngineTranscriptWord[] {
		const fresh = words.filter((word) => !this.isRepeat(word));
		const newestEnd = fresh.at(-1)?.end;
		if (newestEnd === undefined) return fresh;
		this.recent.push(...fresh);
		while (
			this.recent.length > 0 &&
			(this.recent[0]?.end ?? 0) < newestEnd - RECENT_WORD_RETENTION_SECONDS
		) {
			this.recent.shift();
		}
		return fresh;
	}

	private isRepeat(word: EngineTranscriptWord): boolean {
		const normalized = normalizeWordText(word.text);
		if (!normalized) return false;
		return this.recent.some((recent) => {
			if (normalizeWordText(recent.text) !== normalized) return false;
			const startsClose =
				Math.abs(recent.start - word.start) <= DUPLICATE_WORD_START_TOLERANCE_SECONDS;
			const overlaps = recent.start < word.end && word.start < recent.end;
			return startsClose || overlaps;
		});
	}
}
