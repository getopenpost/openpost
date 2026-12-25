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
	/** Half the size: even and odd samples travel as real and imaginary parts, which halves the work. */
	private readonly fft: Fft;
	private readonly cos: Float64Array;
	private readonly sin: Float64Array;

	/** `size` is a power of two. A shorter `windowSize` is padded with silence. */
	constructor(
		readonly size: number,
		readonly windowSize = size
	) {
		const half = size / 2;
		this.fft = new Fft(half);
		this.power = new Float64Array(half + 1);
		this.real = new Float64Array(half);
		this.imag = new Float64Array(half);
		this.cos = Float64Array.from({ length: half + 1 }, (_, bin) =>
			Math.cos((Math.PI * bin) / half)
		);
		this.sin = Float64Array.from({ length: half + 1 }, (_, bin) =>
			Math.sin((Math.PI * bin) / half)
		);
		this.window = Float64Array.from(
			{ length: windowSize },
			(_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / windowSize)
		);
	}

	/** Hann-windowed power of `samples[offset .. offset + windowSize)`, valid until the next call. */
	measure(samples: Float32Array, offset: number): Float64Array {
		const { windowSize, real, imag, window, power, cos, sin } = this;
		const half = real.length;
		real.fill(0);
		imag.fill(0);
		for (let index = 0; index < windowSize; index += 2) {
			real[index / 2] = (samples[offset + index] ?? 0) * window[index]!;
			if (index + 1 < windowSize)
				imag[index / 2] = (samples[offset + index + 1] ?? 0) * window[index + 1]!;
		}
		this.fft.transform(real, imag);
		for (let bin = 0; bin <= half; bin++) {
			const at = bin === half ? 0 : bin;
			const mirror = bin === 0 ? 0 : half - bin;
			const evenReal = (real[at]! + real[mirror]!) / 2;
			const evenImag = (imag[at]! - imag[mirror]!) / 2;
			const oddReal = (imag[at]! + imag[mirror]!) / 2;
			const oddImag = (real[mirror]! - real[at]!) / 2;
			const re = evenReal + cos[bin]! * oddReal + sin[bin]! * oddImag;
			const im = evenImag + cos[bin]! * oddImag - sin[bin]! * oddReal;
			power[bin] = re * re + im * im;
		}
		return power;
	}
}
