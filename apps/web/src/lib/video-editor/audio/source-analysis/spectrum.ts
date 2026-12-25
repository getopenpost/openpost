/** In-place complex transforms of one power-of-two size. Tables are shared by every call. */
export class Fft {
	private readonly cos: Float64Array;
	private readonly sin: Float64Array;
	private readonly reversed: Uint32Array;

	constructor(readonly size: number) {
		const bits = Math.log2(size);
		if (!Number.isInteger(bits)) throw new Error('Spectrum size must be a power of two');
		this.cos = Float64Array.from({ length: size / 2 }, (_, k) =>
			Math.cos((2 * Math.PI * k) / size)
		);
		this.sin = Float64Array.from(
			{ length: size / 2 },
			(_, k) => -Math.sin((2 * Math.PI * k) / size)
		);
		this.reversed = Uint32Array.from({ length: size }, (_, index) => {
			let value = 0;
			for (let bit = 0; bit < bits; bit++) if (index & (1 << bit)) value |= 1 << (bits - 1 - bit);
			return value;
		});
	}

	/** Forward transform. Swap the two arrays to run it backwards (unscaled). */
	transform(real: Float64Array, imag: Float64Array): void {
		const { size, cos, sin, reversed } = this;
		for (let index = 0; index < size; index++) {
			const target = reversed[index]!;
			if (target <= index) continue;
			const re = real[index]!;
			const im = imag[index]!;
			real[index] = real[target]!;
			imag[index] = imag[target]!;
			real[target] = re;
			imag[target] = im;
		}
		for (let half = 1; half < size; half *= 2) {
			const stride = size / (half * 2);
			for (let start = 0; start < size; start += half * 2) {
				for (let k = 0; k < half; k++) {
					const even = start + k;
					const odd = even + half;
					const wr = cos[k * stride]!;
					const wi = sin[k * stride]!;
					const re = real[odd]! * wr - imag[odd]! * wi;
					const im = real[odd]! * wi + imag[odd]! * wr;
					real[odd] = real[even]! - re;
					imag[odd] = imag[even]! - im;
					real[even] = real[even]! + re;
					imag[even] = imag[even]! + im;
				}
			}
		}
	}
}

/** Power spectra of fixed-size real frames. Tables and buffers are reused, so long files stay cheap. */
export class PowerSpectrum {
	readonly power: Float64Array;
	private readonly window: Float64Array;
	private readonly real: Float64Array;
	private readonly imag: Float64Array;
	private readonly fft: Fft;

	/** `size` is a power of two. A shorter `windowSize` is padded with silence. */
	constructor(
		readonly size: number,
		readonly windowSize = size
	) {
		this.fft = new Fft(size);
		this.power = new Float64Array(size / 2 + 1);
		this.real = new Float64Array(size);
		this.imag = new Float64Array(size);
		this.window = Float64Array.from(
			{ length: windowSize },
			(_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / windowSize)
		);
	}

	/** Hann-windowed power of `samples[offset .. offset + windowSize)`, valid until the next call. */
	measure(samples: Float32Array, offset: number): Float64Array {
		const { windowSize, real, imag, window, power } = this;
		for (let index = 0; index < windowSize; index++)
			real[index] = (samples[offset + index] ?? 0) * window[index]!;
		real.fill(0, windowSize);
		imag.fill(0);
		this.fft.transform(real, imag);
		for (let bin = 0; bin < power.length; bin++)
			power[bin] = real[bin]! * real[bin]! + imag[bin]! * imag[bin]!;
		return power;
	}
}
