/**
 * What a recording sounds like over time, independent of how loud it is or
 * which microphone heard it: log energy in 40 bands, 50 times a second, with
 * each band's slow average removed. Two microphones in one room agree on this
 * even when their waveforms and overall loudness do not.
 */
import { PowerSpectrum } from '../source-analysis/spectrum';

export const BANDS = 40;
/** Coarse frames, used to find where two recordings line up. */
export const HOP_SECONDS = 0.02;
/** Fine frames, used on short windows to place the match within a millisecond. */
export const FINE_HOP_SECONDS = 0.002;

const LOWEST_HZ = 200;
const HIGHEST_HZ = 6000;
const WINDOW_SECONDS = 0.04;
/** Half the span of the moving average that is subtracted from each band. */
const MEAN_RADIUS_SECONDS = 1;
/** Below this a band counts as silent, so quiet noise and digital silence stay flat. */
const FLOOR = 1e-9;
/** Raw log energy and finished values are kept as small integers to bound memory. */
const RAW_SCALE = 512;
const VALUE_SCALE = 16;

/** One recording's features. `values` holds `BANDS` numbers per frame. */
export interface SoundFeatures {
	hopSeconds: number;
	frames: number;
	values: Int8Array;
}

export class FeatureExtractor {
	private readonly factor: number;
	private readonly rate: number;
	private readonly spectrum: PowerSpectrum;
	private readonly edges: number[];
	private raw = new Int16Array(BANDS * 4096);
	private frames = 0;
	private carry = 0;
	private carried = 0;
	private buffer: Float32Array;
	private filled = 0;
	/** Position of `buffer[0]` in the reduced signal. */
	private origin = 0;

	constructor(
		sampleRate: number,
		private readonly hopSeconds: number
	) {
		this.factor = Math.max(1, Math.floor(sampleRate / 14_000));
		this.rate = sampleRate / this.factor;
		const window = Math.round(WINDOW_SECONDS * this.rate);
		this.spectrum = new PowerSpectrum(2 ** Math.ceil(Math.log2(Math.max(1024, window))), window);
		this.edges = Array.from({ length: BANDS + 1 }, (_, band) =>
			Math.round(
				((LOWEST_HZ * (HIGHEST_HZ / LOWEST_HZ) ** (band / BANDS)) / this.rate) * this.spectrum.size
			)
		);
		this.buffer = new Float32Array(window * 8);
	}

	/** Mono samples in order. Averaging neighbours is enough of a filter for this band range. */
	push(samples: Float32Array): void {
		for (let index = 0; index < samples.length; index++) {
			this.carry += samples[index]!;
			if (++this.carried < this.factor) continue;
			if (this.filled === this.buffer.length) this.measure();
			this.buffer[this.filled++] = this.carry / this.factor;
			this.carry = 0;
			this.carried = 0;
		}
	}

	finish(): SoundFeatures {
		this.measure();
		return {
			hopSeconds: this.hopSeconds,
			frames: this.frames,
			values: withoutMovingMean(
				this.raw,
				this.frames,
				Math.round(MEAN_RADIUS_SECONDS / this.hopSeconds)
			)
		};
	}

	private frameStart(frame: number): number {
		return Math.round(frame * this.hopSeconds * this.rate);
	}

	/** Measures every complete frame in the buffer, then keeps only what the next frame needs. */
	private measure(): void {
		const { spectrum, edges, buffer } = this;
		let start = this.frameStart(this.frames) - this.origin;
		while (start + spectrum.windowSize <= this.filled) {
			if ((this.frames + 1) * BANDS > this.raw.length) {
				const grown = new Int16Array(this.raw.length * 2);
				grown.set(this.raw);
				this.raw = grown;
			}
			const power = spectrum.measure(buffer, start);
			for (let band = 0; band < BANDS; band++) {
				const from = edges[band]!;
				const to = Math.min(power.length, Math.max(from + 1, edges[band + 1]!));
				let sum = 0;
				for (let bin = from; bin < to; bin++) sum += power[bin]!;
				const mean = to > from ? sum / (to - from) / spectrum.windowSize : 0;
				this.raw[this.frames * BANDS + band] = Math.round(Math.log(mean + FLOOR) * RAW_SCALE);
			}
			this.frames++;
			start = this.frameStart(this.frames) - this.origin;
		}
		const keep = Math.min(start, this.filled);
		buffer.copyWithin(0, keep, this.filled);
		this.filled -= keep;
		this.origin += keep;
	}
}

function withoutMovingMean(raw: Int16Array, frames: number, radius: number): Int8Array {
	const values = new Int8Array(frames * BANDS);
	for (let band = 0; band < BANDS; band++) {
		let sum = 0;
		let from = 0;
		let to = 0;
		for (let frame = 0; frame < frames; frame++) {
			while (to < Math.min(frames, frame + radius + 1)) sum += raw[to++ * BANDS + band]!;
			while (from < frame - radius) sum -= raw[from++ * BANDS + band]!;
			const value = (raw[frame * BANDS + band]! - sum / (to - from)) / RAW_SCALE;
			values[frame * BANDS + band] = Math.max(-127, Math.min(127, Math.round(value * VALUE_SCALE)));
		}
	}
	return values;
}

export function measureFeatures(
	samples: Float32Array,
	sampleRate: number,
	hopSeconds: number
): SoundFeatures {
	const extractor = new FeatureExtractor(sampleRate, hopSeconds);
	extractor.push(samples);
	return extractor.finish();
}
