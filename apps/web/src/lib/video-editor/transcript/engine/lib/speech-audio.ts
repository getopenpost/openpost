import { AbsolutePhaseResampler, expectedOutputFrames } from '../../../audio/sample-rate-converter';

const SPEECH_SAMPLE_RATE = 16_000;
/** Packet times wobble by less than this; a longer step is a hole in the recording. */
const HOLE_SECONDS = 0.05;
/** A long hole is filled in pieces, so it never needs one huge buffer. */
const FILL_SECONDS = 10;

/**
 * Joins decoded audio into one 16 kHz recording in which every sample sits at its media time.
 *
 * Models count word times in samples from the start of what they are given. Rounding each packet
 * by itself lost a third of a sample per packet, which put words half a second early after ten
 * minutes and 17 seconds early after five hours; a hole in the recording moved them by its length.
 */
export class SpeechAudio {
	private resampler: AbsolutePhaseResampler | null = null;
	private rate = 0;
	/** Exact integer stride when `rate` is an integer multiple of 16 kHz (e.g. 48 kHz -> 3). */
	private integerStride = 0;
	/** Source samples placed so far, holes included. */
	private placed = 0;
	/** 16 kHz samples emitted so far (used by the exact integer-stride fast path). */
	private emitted16k = 0;
	/** Deferred exact-stride sample sitting on the trailing edge until enough inputs arrive. */
	private heldSrcIndex = -1;
	private heldValue = 0;
	private pendingZeroFill: Float32Array | null = null;

	constructor(
		/** Media seconds the recording starts at. */
		private readonly start: number,
		private readonly emit: (samples: Float32Array) => void
	) {}

	push(samples: Float32Array, rate: number, timestamp: number): void {
		if (this.rate === 0) {
			this.rate = rate;
			if (rate >= SPEECH_SAMPLE_RATE && rate % SPEECH_SAMPLE_RATE === 0) {
				this.integerStride = rate / SPEECH_SAMPLE_RATE;
			} else {
				this.resampler = new AbsolutePhaseResampler(rate, SPEECH_SAMPLE_RATE);
			}
		}
		const ahead = Math.round((timestamp - this.start) * this.rate) - this.placed;
		if (this.placed === 0 && ahead < 0) {
			this.place(samples.subarray(-ahead));
			return;
		}
		if (this.placed === 0 || ahead > HOLE_SECONDS * this.rate) this.fill(ahead);
		this.place(samples);
	}

	flush(): void {
		if (this.integerStride > 0) {
			const desired = expectedOutputFrames(this.placed, this.rate, SPEECH_SAMPLE_RATE);
			const remaining = desired - this.emitted16k;
			if (remaining > 0) {
				const out = new Float32Array(remaining);
				for (let i = 0; i < remaining; i += 1) {
					const srcIndex = (this.emitted16k + i) * this.integerStride;
					out[i] = srcIndex === this.heldSrcIndex ? this.heldValue : 0;
				}
				this.emitted16k += remaining;
				this.heldSrcIndex = -1;
				this.emit(out);
			}
			return;
		}
		const rest = this.resampler?.processChunk(new Float32Array(0), true);
		if (rest?.length) this.emit(rest);
	}

	private fill(samples: number): void {
		if (samples <= 0) return;
		if (this.integerStride > 0) {
			this.placed += samples;
			const desired = expectedOutputFrames(this.placed, this.rate, SPEECH_SAMPLE_RATE);
			const count = Math.max(0, desired - this.emitted16k);
			if (count > 0) {
				const hasHeld = this.heldSrcIndex === this.emitted16k * this.integerStride;
				const piece = FILL_SECONDS * SPEECH_SAMPLE_RATE;
				let first = true;
				for (let left = count; left > 0; left -= piece) {
					const out = new Float32Array(Math.min(left, piece));
					if (first && hasHeld) {
						out[0] = this.heldValue;
						this.heldSrcIndex = -1;
					}
					first = false;
					this.emit(out);
				}
				this.emitted16k += count;
			}
			return;
		}
		const piece = FILL_SECONDS * this.rate;
		for (let left = samples; left > 0; left -= piece) {
			const len = Math.min(left, piece);
			if (!this.pendingZeroFill || this.pendingZeroFill.length !== len) {
				this.pendingZeroFill = new Float32Array(len);
			}
			this.place(this.pendingZeroFill);
		}
	}

	private place(samples: Float32Array): void {
		if (samples.length === 0) return;
		if (this.integerStride === 1) {
			this.placed += samples.length;
			this.emitted16k += samples.length;
			this.emit(samples);
			return;
		}
		if (this.integerStride > 1) {
			const stride = this.integerStride;
			const baseIndex = this.placed;
			this.placed += samples.length;
			const desired = expectedOutputFrames(this.placed, this.rate, SPEECH_SAMPLE_RATE);
			const maxAvailable = Math.floor((this.placed - 1) / stride) + 1;
			const targetEmitted = Math.min(desired, maxAvailable);
			const count = Math.max(0, targetEmitted - this.emitted16k);
			if (count > 0) {
				const out = new Float32Array(count);
				for (let i = 0; i < count; i += 1) {
					const srcIndex = (this.emitted16k + i) * stride;
					if (srcIndex === this.heldSrcIndex) {
						out[i] = this.heldValue;
						this.heldSrcIndex = -1;
					} else {
						out[i] = samples[srcIndex - baseIndex]!;
					}
				}
				this.emitted16k += count;
				this.emit(out);
			}
			const nextSrc = this.emitted16k * stride;
			if (nextSrc >= baseIndex && nextSrc < this.placed) {
				this.heldSrcIndex = nextSrc;
				this.heldValue = samples[nextSrc - baseIndex]!;
			}
			return;
		}
		this.placed += samples.length;
		const output = this.resampler!.processChunk(samples, false);
		if (output.length > 0) this.emit(output);
	}
}
