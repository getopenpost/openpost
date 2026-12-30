import { AbsolutePhaseResampler } from '../../../audio/sample-rate-converter';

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
	/** Source samples placed so far, holes included. */
	private placed = 0;

	constructor(
		/** Media seconds the recording starts at. */
		private readonly start: number,
		private readonly emit: (samples: Float32Array) => void
	) {}

	push(samples: Float32Array, rate: number, timestamp: number): void {
		if (!this.resampler) {
			this.rate = rate;
			this.resampler = new AbsolutePhaseResampler(rate, SPEECH_SAMPLE_RATE);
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
		const rest = this.resampler?.processChunk(new Float32Array(0), true);
		if (rest?.length) this.emit(rest);
	}

	private fill(samples: number): void {
		const piece = FILL_SECONDS * this.rate;
		for (let left = samples; left > 0; left -= piece)
			this.place(new Float32Array(Math.min(left, piece)));
	}

	private place(samples: Float32Array): void {
		this.placed += samples.length;
		const output = this.resampler!.processChunk(samples, false);
		if (output.length > 0) this.emit(output);
	}
}
