/** Power spectra of fixed-size real frames. Tables and buffers are reused, so long files stay cheap. */
export class PowerSpectrum {
	readonly power: Float64Array;
	private readonly window: Float64Array;
	private readonly real: Float64Array;
	private readonly imag: Float64Array;
	private readonly cos: Float64Array;
	private readonly sin: Float64Array;
	private readonly reversed: Uint32Array;

	/** `size` is a power of two. */
	constructor(readonly size: number) {
		const bits = Math.log2(size);
		if (!Number.isInteger(bits)) throw new Error('Spectrum size must be a power of two');
		this.power = new Float64Array(size / 2 + 1);
		this.real = new Float64Array(size);
		this.imag = new Float64Array(size);
		this.window = Float64Array.from(
			{ length: size },
			(_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / size)
		);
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

	/** Hann-windowed power of `samples[offset .. offset + size)`, valid until the next call. */
	measure(samples: Float32Array, offset: number): Float64Array {
		const { size, real, imag, window, cos, sin, reversed, power } = this;
		for (let index = 0; index < size; index++) {
			const target = reversed[index]!;
			real[target] = (samples[offset + index] ?? 0) * window[index]!;
			imag[target] = 0;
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
		for (let bin = 0; bin < power.length; bin++)
			power[bin] = real[bin]! * real[bin]! + imag[bin]! * imag[bin]!;
		return power;
	}
}
