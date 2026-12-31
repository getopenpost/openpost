import type { PCMChunk } from '@openpost/editor-shared/transcript';

const SAMPLE_RATE = 16_000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 320 samples per 20 ms frame
const FRAMES_PER_SECOND = SAMPLE_RATE / FRAME_SAMPLES; // 50 Hz
const DB_FLOOR = -100;
/** Below this a microphone is muted or gated and says nothing about room noise floor. */
const MUTED_DB = -78;
const MUTED_BIN = MUTED_DB - DB_FLOOR;

export interface SpeechChunkerOptions {
	/** Target length before looking for a quiet valley to split an active speech stretch. */
	targetChunkSeconds?: number;
	/** Hard maximum chunk length so Conformer attention stays small and fast. */
	maxChunkSeconds?: number;
	/** Overlap kept only when forced to split mid-speech without a quiet valley. */
	forcedOverlapSeconds?: number;
	/** Uninterrupted silence at least this long is skipped (after keeping edge padding). */
	minSkipSilenceSeconds?: number;
	/** Room tone kept before speech resumes after a skipped silence. */
	padBeforeSeconds?: number;
	/** Room tone kept after speech ends before a skipped silence. */
	padAfterSeconds?: number;
	/** Maximum initial lookahead window used to calibrate noise floor vs speech level. */
	calibrationSeconds?: number;
	/** Called when silence is skipped so progress updates stay smooth. */
	onSkipProgress?: (seconds: number) => void;
}

const DEFAULTS = {
	targetChunkSeconds: 32,
	maxChunkSeconds: 40,
	forcedOverlapSeconds: 2,
	minSkipSilenceSeconds: 4.5,
	padBeforeSeconds: 0.45,
	padAfterSeconds: 0.45,
	calibrationSeconds: 60
} as const;

function amplitudeToDb(rms: number): number {
	if (rms <= 0) return DB_FLOOR;
	return Math.max(DB_FLOOR, 20 * Math.log10(rms));
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

/**
 * Streaming silence-aware chunker for 16 kHz mono speech models (Parakeet TDT).
 *
 * Skips unambiguous long silences while keeping generous padding around every spoken stretch,
 * and splits continuous speech into ~20-28 s chunks at low-energy valleys so quadratic Conformer
 * attention stays cheap and bounded in memory. Every emitted chunk carries the exact media-time
 * timestamp `startSample / 16000` so word times stay drift-free even hours into a recording.
 */
export class SpeechChunker {
	private readonly emit: (chunk: PCMChunk) => void;
	private readonly totalDuration: number;
	private readonly targetFrames: number;
	private readonly maxFrames: number;
	private readonly forcedOverlapFrames: number;
	private readonly minSkipFrames: number;
	private readonly padBeforeFrames: number;
	private readonly padAfterFrames: number;
	private readonly calibrationMaxFrames: number;
	private readonly calibrationEarlyFrames: number;
	private readonly minAudioFrames = 3; // 60 ms
	private readonly onSkipProgress?: (seconds: number) => void;

	// Sliding buffer of whole 20 ms frames + trailing partial frame.
	private readonly frames: Float32Array[] = [];
	private readonly frameRms: number[] = [];
	/** Global frame index of `frames[0]`. */
	private baseFrameIndex = 0;
	/** Next global frame index to inspect in the silence/chunk state machine. */
	private cursorFrame = 0;
	private partial = new Float32Array(FRAME_SAMPLES);
	private partialLen = 0;
	private totalSamplesPushed = 0;

	// O(1) 101-bin dB histogram (-100..0 dB) for noise floor and speech level estimation.
	private readonly dbHist = new Int32Array(101);
	private dbHistCount = 0;
	private calibrated = false;
	private silenceThresholdDb = DB_FLOOR;
	private audioThresholdDb = DB_FLOOR;
	private flatSilenceMode = false;

	// Hysteresis state machine (global frame indices).
	private chunkStartFrame = 0;
	private belowStartFrame = -1;
	private silenceStartFrame = -1;
	private aboveStartFrame = -1;
	private inSkippedSilence = false;
	private emittedAny = false;

	constructor(
		emit: (chunk: PCMChunk) => void,
		totalDuration: number,
		options: SpeechChunkerOptions = {}
	) {
		this.emit = emit;
		this.totalDuration = totalDuration;
		const target = options.targetChunkSeconds ?? DEFAULTS.targetChunkSeconds;
		const max = Math.max(target + 2, options.maxChunkSeconds ?? DEFAULTS.maxChunkSeconds);
		this.targetFrames = Math.round(target * FRAMES_PER_SECOND);
		this.maxFrames = Math.round(max * FRAMES_PER_SECOND);
		this.forcedOverlapFrames = Math.round(
			(options.forcedOverlapSeconds ?? DEFAULTS.forcedOverlapSeconds) * FRAMES_PER_SECOND
		);
		this.minSkipFrames = Math.round(
			(options.minSkipSilenceSeconds ?? DEFAULTS.minSkipSilenceSeconds) * FRAMES_PER_SECOND
		);
		this.padBeforeFrames = Math.round(
			(options.padBeforeSeconds ?? DEFAULTS.padBeforeSeconds) * FRAMES_PER_SECOND
		);
		this.padAfterFrames = Math.round(
			(options.padAfterSeconds ?? DEFAULTS.padAfterSeconds) * FRAMES_PER_SECOND
		);
		const calSec = options.calibrationSeconds ?? DEFAULTS.calibrationSeconds;
		this.calibrationMaxFrames = Math.round(calSec * FRAMES_PER_SECOND);
		this.calibrationEarlyFrames = Math.min(
			this.calibrationMaxFrames,
			Math.round(20 * FRAMES_PER_SECOND)
		);
		this.onSkipProgress = options.onSkipProgress;
	}

	push(samples: Float32Array): void {
		if (samples.length === 0) return;
		this.totalSamplesPushed += samples.length;
		let offset = 0;
		while (offset < samples.length) {
			const need = FRAME_SAMPLES - this.partialLen;
			const take = Math.min(need, samples.length - offset);
			this.partial.set(samples.subarray(offset, offset + take), this.partialLen);
			this.partialLen += take;
			offset += take;
			if (this.partialLen === FRAME_SAMPLES) {
				const frame = this.partial;
				this.partial = new Float32Array(FRAME_SAMPLES);
				this.partialLen = 0;
				this.appendFrame(frame);
			}
		}

		if (!this.calibrated) {
			this.maybeCalibrate(false);
		}
		if (this.calibrated) {
			this.processBuffered(false);
		}
	}

	flush(): void {
		if (this.partialLen > 0) {
			// Keep the exact final samples in a short tail frame.
			const tail = this.partial.slice(0, this.partialLen);
			this.partialLen = 0;
			this.appendFrame(tail);
		}
		if (!this.calibrated) {
			this.maybeCalibrate(true);
		}
		this.processBuffered(true);

		const totalFrames = this.baseFrameIndex + this.frames.length;
		if (!this.inSkippedSilence) {
			let endFrame = totalFrames;
			if (this.silenceStartFrame >= 0) {
				// Trailing silence long enough to skip: trim after padAfter.
				endFrame = Math.min(totalFrames, this.silenceStartFrame + this.padAfterFrames);
			}
			if (endFrame > this.chunkStartFrame) {
				this.emitFrameRange(this.chunkStartFrame, endFrame, true);
				this.dropBefore(totalFrames);
				return;
			}
		}

		// No remaining spoken samples; emit final marker so the worker completes cleanly.
		this.dropBefore(totalFrames);
		this.emit({
			samples: new Float32Array(0),
			timestamp: this.totalSamplesPushed / SAMPLE_RATE,
			final: true,
			totalDuration: this.totalDuration
		});
	}

	private appendFrame(frame: Float32Array): void {
		let sumSq = 0;
		for (let i = 0; i < frame.length; i += 1) {
			const v = frame[i]!;
			sumSq += v * v;
		}
		const rms = Math.sqrt(sumSq / Math.max(1, frame.length));
		this.frames.push(frame);
		this.frameRms.push(rms);

		const db = amplitudeToDb(rms);
		const bin = clamp(Math.floor(db - DB_FLOOR), 0, 100);
		this.dbHist[bin] = (this.dbHist[bin] ?? 0) + 1;
		this.dbHistCount += 1;

		// If calibration started on flat silence (>60s silence at start) and real speech finally
		// arrives, refine the thresholds from the updated distribution.
		if (this.flatSilenceMode && db > this.audioThresholdDb + 6) {
			this.updateThresholdsFromHistogram();
		}
	}

	private quantileDb(q: number, minBin = 0): number {
		let total = 0;
		for (let bin = minBin; bin <= 100; bin += 1) total += this.dbHist[bin] ?? 0;
		if (total === 0) return DB_FLOOR;
		const target = Math.floor(clamp(q, 0, 1) * (total - 1));
		let acc = 0;
		for (let bin = minBin; bin <= 100; bin += 1) {
			acc += this.dbHist[bin] ?? 0;
			if (acc > target) return DB_FLOOR + bin;
		}
		return 0;
	}

	private updateThresholdsFromHistogram(): void {
		let heardCount = 0;
		for (let bin = MUTED_BIN + 1; bin <= 100; bin += 1) heardCount += this.dbHist[bin] ?? 0;
		const minBin = heardCount > 0 && heardCount < this.dbHistCount ? MUTED_BIN + 1 : 0;
		const p20 = this.quantileDb(0.2, minBin);
		const p95 = this.quantileDb(0.95, minBin);
		const spread = p95 - p20;
		if (spread >= 10) {
			this.flatSilenceMode = false;
			this.silenceThresholdDb = clamp(Math.min(p20 + 4, p95 - 18), -80, -20);
			this.audioThresholdDb = clamp(
				Math.min(this.silenceThresholdDb + 4, p95 - 10),
				this.silenceThresholdDb + 3,
				-6
			);
		} else if (p95 < -45) {
			// Still flat room tone / digital silence; only skip strictly quiet audio until speech appears.
			this.flatSilenceMode = true;
			this.silenceThresholdDb = clamp(p95 + 2, -80, -43);
			this.audioThresholdDb = clamp(Math.max(this.silenceThresholdDb + 4, -44), -76, -38);
		} else {
			// Continuous loud speech or music with no real silences: disable silence skipping.
			this.flatSilenceMode = false;
			this.silenceThresholdDb = DB_FLOOR;
			this.audioThresholdDb = DB_FLOOR;
		}
	}

	private maybeCalibrate(force: boolean): void {
		if (!force) {
			if (this.dbHistCount < this.calibrationEarlyFrames) return;
			const p20 = this.quantileDb(0.2);
			const p95 = this.quantileDb(0.95);
			const clearSpeechSeen = p95 - p20 >= 12 && p95 >= -45;
			if (!clearSpeechSeen && this.dbHistCount < this.calibrationMaxFrames) return;
		}
		this.calibrated = true;
		this.updateThresholdsFromHistogram();
	}

	/** 3-frame (60 ms) smoothed RMS in dB around global frame `index`. */
	private smoothedDb(globalIndex: number): number {
		const local = globalIndex - this.baseFrameIndex;
		const last = this.frameRms.length - 1;
		const a = this.frameRms[Math.max(0, local - 1)] ?? 0;
		const b = this.frameRms[clamp(local, 0, last)] ?? 0;
		const c = this.frameRms[Math.min(last, local + 1)] ?? 0;
		return amplitudeToDb(Math.sqrt((a * a + b * b + c * c) / 3));
	}

	private processBuffered(flushing: boolean): void {
		const totalFrames = this.baseFrameIndex + this.frames.length;
		// Keep 1 frame of right-side lookahead for 3-frame smoothing unless flushing.
		const limit = flushing ? totalFrames : totalFrames - 1;

		while (this.cursorFrame < limit) {
			const i = this.cursorFrame;
			const db = this.smoothedDb(i);
			this.cursorFrame += 1;

			if (this.silenceStartFrame < 0) {
				if (db <= this.silenceThresholdDb) {
					if (this.belowStartFrame < 0) this.belowStartFrame = i;
					if (i - this.belowStartFrame + 1 >= this.minSkipFrames) {
						this.silenceStartFrame = this.belowStartFrame;
						this.aboveStartFrame = -1;
					}
				} else {
					this.belowStartFrame = -1;
				}

				// If we are in a long active stretch without a skippable silence, split at a quiet valley.
				if (this.silenceStartFrame < 0 && !this.inSkippedSilence) {
					const activeLen = i - this.chunkStartFrame;
					// Wait for a small lookahead past maxFrames so valley energy has right-side samples.
					if (activeLen >= this.maxFrames + 5) {
						this.splitLongChunk();
					}
				}
				continue;
			}

			// Currently inside a confirmed silence (silenceStartFrame >= 0).
			if (!this.inSkippedSilence) {
				// Emit preceding active speech as soon as we have `padAfter + padBefore` past silenceStart
				// so latency stays low and silence buffers are released immediately. When silence begins
				// right at `chunkStartFrame` (e.g. silent intro), there is no preceding speech to pad.
				const hasPrecedingSpeech = this.silenceStartFrame > this.chunkStartFrame;
				const emitEnd = hasPrecedingSpeech
					? this.silenceStartFrame + this.padAfterFrames
					: this.chunkStartFrame;
				if (i >= emitEnd + this.padBeforeFrames) {
					if (emitEnd > this.chunkStartFrame) {
						this.emitFrameRange(this.chunkStartFrame, emitEnd, false);
					}
					this.inSkippedSilence = true;
					this.dropBefore(Math.max(emitEnd, i - this.padBeforeFrames - 2));
					this.onSkipProgress?.(i / FRAMES_PER_SECOND);
				}
			} else if (i % (FRAMES_PER_SECOND * 2) === 0) {
				// Keep buffer tiny (~0.5 s) during multi-minute silences and report progress.
				this.dropBefore(i - this.padBeforeFrames - 2);
				this.onSkipProgress?.(i / FRAMES_PER_SECOND);
			}

			if (db >= this.audioThresholdDb) {
				if (this.aboveStartFrame < 0) this.aboveStartFrame = i;
				if (i - this.aboveStartFrame + 1 >= this.minAudioFrames) {
					const resumeAt = Math.max(
						this.baseFrameIndex,
						this.aboveStartFrame - this.padBeforeFrames
					);
					if (this.inSkippedSilence) {
						this.chunkStartFrame = resumeAt;
						this.inSkippedSilence = false;
					} else {
						const emitEnd =
							this.silenceStartFrame > this.chunkStartFrame
								? this.silenceStartFrame + this.padAfterFrames
								: this.chunkStartFrame;
						if (resumeAt > emitEnd) {
							if (emitEnd > this.chunkStartFrame) {
								this.emitFrameRange(this.chunkStartFrame, emitEnd, false);
							}
							this.chunkStartFrame = resumeAt;
						}
					}
					this.dropBefore(this.chunkStartFrame - 2);
					this.silenceStartFrame = -1;
					this.belowStartFrame = -1;
					this.aboveStartFrame = -1;
				}
			} else {
				this.aboveStartFrame = -1;
			}
		}

		// During flushing, split any remaining active chunk still above maxFrames.
		if (flushing && !this.inSkippedSilence) {
			const endFrame =
				this.silenceStartFrame >= 0
					? Math.min(totalFrames, this.silenceStartFrame + this.padAfterFrames)
					: totalFrames;
			while (endFrame - this.chunkStartFrame > this.maxFrames) {
				this.splitLongChunk();
			}
		}
	}

	private splitLongChunk(): void {
		const searchStart = this.chunkStartFrame + this.targetFrames;
		const totalFrames = this.baseFrameIndex + this.frames.length;
		const searchEnd = Math.min(totalFrames - 1, this.chunkStartFrame + this.maxFrames);
		let bestFrame = searchEnd;
		let bestPower = Number.POSITIVE_INFINITY;

		for (let f = searchStart; f <= searchEnd; f += 1) {
			// 200 ms (10-frame) average power centered at `f`.
			let power = 0;
			let count = 0;
			for (let d = -5; d < 5; d += 1) {
				const local = f + d - this.baseFrameIndex;
				if (local >= 0 && local < this.frameRms.length) {
					const r = this.frameRms[local]!;
					power += r * r;
					count += 1;
				}
			}
			const meanPower = power / Math.max(1, count);
			if (meanPower < bestPower) {
				bestPower = meanPower;
				bestFrame = f;
			}
		}

		const valleyDb = amplitudeToDb(Math.sqrt(bestPower));
		const isQuietValley = this.audioThresholdDb > DB_FLOOR && valleyDb <= this.audioThresholdDb + 2;

		this.emitFrameRange(this.chunkStartFrame, bestFrame, false);
		this.chunkStartFrame = isQuietValley
			? bestFrame
			: Math.max(this.chunkStartFrame + 1, bestFrame - this.forcedOverlapFrames);
		this.dropBefore(this.chunkStartFrame - 2);
	}

	private emitFrameRange(startGlobal: number, endGlobal: number, final: boolean): void {
		const from = Math.max(startGlobal, this.baseFrameIndex);
		const to = Math.min(endGlobal, this.baseFrameIndex + this.frames.length);
		if (to <= from) return;

		let sampleCount = 0;
		for (let f = from; f < to; f += 1) {
			sampleCount += this.frames[f - this.baseFrameIndex]!.length;
		}
		const samples = new Float32Array(sampleCount);
		let offset = 0;
		for (let f = from; f < to; f += 1) {
			const frame = this.frames[f - this.baseFrameIndex]!;
			samples.set(frame, offset);
			offset += frame.length;
		}
		this.emittedAny = true;
		this.emit({
			samples,
			timestamp: (from * FRAME_SAMPLES) / SAMPLE_RATE,
			final,
			totalDuration: this.totalDuration
		});
	}

	private dropBefore(globalFrame: number): void {
		const target = Math.max(this.baseFrameIndex, globalFrame);
		const count = Math.min(this.frames.length, target - this.baseFrameIndex);
		if (count <= 0) return;
		this.frames.splice(0, count);
		this.frameRms.splice(0, count);
		this.baseFrameIndex += count;
	}

	get hasEmitted(): boolean {
		return this.emittedAny;
	}
}
