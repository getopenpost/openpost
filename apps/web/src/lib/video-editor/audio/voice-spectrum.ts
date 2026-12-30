/**
 * Short spectrum frames of a voice, grouped into bands about as wide as the ear hears them.
 * Two channels share one transform, so a stereo file costs what a mono one does.
 */
import {
	AUDIO_KERNEL_LAYOUT,
	getAudioKernel,
	type AudioKernelRuntime
} from './audio-kernel/kernel';

/** Max 512-sample hops processed per WASM scratch block (~1.28 s at 48 kHz). */
const MAX_WASM_HOPS = 120;
const VS_BUF1 = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK;
const VS_BUF2 = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK + 16_384;
const VS_OV_L = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK + 32_768;
const VS_OV_R = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK + 36_864;
const VS_POWERS = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK + 40_960;
const VS_BANDS = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK + 41_216;
const VS_BAND_OF_BIN = AUDIO_KERNEL_LAYOUT.SCRATCH_STATE;
const VS_LOWER = AUDIO_KERNEL_LAYOUT.SCRATCH_STATE + 2_112;
const VS_SHARE = AUDIO_KERNEL_LAYOUT.SCRATCH_STATE + 4_224;

/** Hz where bands end. Gains move smoothly from one band's middle to the next. */
const BAND_EDGES = [
	100, 200, 300, 400, 510, 630, 770, 920, 1080, 1270, 1480, 1720, 2000, 2320, 2700, 3150, 3700,
	4400, 5300, 6400, 7700, 9500, 12000, 15500
];
const SIBILANT_FROM = 4400;
const SIBILANT_TO = 12000;

export function voiceFrameSize(sampleRate: number): number {
	return 2 ** Math.round(Math.log2(sampleRate * 0.0213));
}

class Transform {
	private readonly reversed: Uint16Array;
	private readonly cos: Float64Array;
	private readonly sin: Float64Array;

	constructor(private readonly size: number) {
		const bits = Math.log2(size);
		this.reversed = Uint16Array.from({ length: size }, (_, index) => {
			let value = 0;
			for (let bit = 0; bit < bits; bit++) value |= ((index >> bit) & 1) << (bits - 1 - bit);
			return value;
		});
		this.cos = Float64Array.from({ length: (3 * size) / 4 }, (_, i) =>
			Math.cos((2 * Math.PI * i) / size)
		);
		this.sin = Float64Array.from(
			{ length: (3 * size) / 4 },
			(_, i) => -Math.sin((2 * Math.PI * i) / size)
		);
	}

	/** Forward transform in place. Swapping the two arrays gives the inverse, times `size`. */
	run(real: Float64Array, imag: Float64Array): void {
		const { size, reversed, cos, sin } = this;
		for (let i = 0; i < size; i++) {
			const j = reversed[i]!;
			if (j <= i) continue;
			const r = real[i]!;
			real[i] = real[j]!;
			real[j] = r;
			const m = imag[i]!;
			imag[i] = imag[j]!;
			imag[j] = m;
		}
		// The first two rounds need no multiplication.
		for (let a = 0; a < size; a += 4) {
			const r0 = real[a]! + real[a + 1]!;
			const i0 = imag[a]! + imag[a + 1]!;
			const r1 = real[a]! - real[a + 1]!;
			const i1 = imag[a]! - imag[a + 1]!;
			const r2 = real[a + 2]! + real[a + 3]!;
			const i2 = imag[a + 2]! + imag[a + 3]!;
			const r3 = real[a + 2]! - real[a + 3]!;
			const i3 = imag[a + 2]! - imag[a + 3]!;
			real[a] = r0 + r2;
			imag[a] = i0 + i2;
			real[a + 1] = r1 + i3;
			imag[a + 1] = i1 - r3;
			real[a + 2] = r0 - r2;
			imag[a + 2] = i0 - i2;
			real[a + 3] = r1 - i3;
			imag[a + 3] = i1 + r3;
		}
		let half = 4;
		// Rounds run in pairs, which saves a quarter of the multiplications. An odd one goes first.
		if (Math.log2(size / half) % 2 === 1) {
			this.single(real, imag, half);
			half *= 2;
		}
		for (; half < size; half *= 4) this.pair(real, imag, half);
	}

	private single(real: Float64Array, imag: Float64Array, half: number): void {
		const { size, cos, sin } = this;
		const stride = size / (2 * half);
		for (let j = 0; j < half; j++) {
			const wr = cos[j * stride]!;
			const wi = sin[j * stride]!;
			for (let a = j; a < size; a += 2 * half) {
				const b = a + half;
				const vr = real[b]! * wr - imag[b]! * wi;
				const vi = real[b]! * wi + imag[b]! * wr;
				real[b] = real[a]! - vr;
				imag[b] = imag[a]! - vi;
				real[a] = real[a]! + vr;
				imag[a] = imag[a]! + vi;
			}
		}
	}

	private pair(real: Float64Array, imag: Float64Array, half: number): void {
		const { size, cos, sin } = this;
		const stride = size / (4 * half);
		for (let j = 0; j < half; j++) {
			const turn = j * stride;
			const w1r = cos[2 * turn]!;
			const w1i = sin[2 * turn]!;
			const w2r = cos[turn]!;
			const w2i = sin[turn]!;
			const w3r = cos[3 * turn]!;
			const w3i = sin[3 * turn]!;
			for (let a = j; a < size; a += 4 * half) {
				const b = a + half;
				const c = b + half;
				const d = c + half;
				const br = real[b]! * w1r - imag[b]! * w1i;
				const bi = real[b]! * w1i + imag[b]! * w1r;
				const cr = real[c]! * w2r - imag[c]! * w2i;
				const ci = real[c]! * w2i + imag[c]! * w2r;
				const dr = real[d]! * w3r - imag[d]! * w3i;
				const di = real[d]! * w3i + imag[d]! * w3r;
				const r0 = real[a]! + br;
				const i0 = imag[a]! + bi;
				const r1 = real[a]! - br;
				const i1 = imag[a]! - bi;
				const r2 = cr + dr;
				const i2 = ci + di;
				const r3 = cr - dr;
				const i3 = ci - di;
				real[a] = r0 + r2;
				imag[a] = i0 + i2;
				real[b] = r1 + i3;
				imag[b] = i1 - r3;
				real[c] = r0 - r2;
				imag[c] = i0 - i2;
				real[d] = r1 - i3;
				imag[d] = i1 + r3;
			}
		}
	}
}

export class VoiceSpectrum {
	readonly hop: number;
	readonly bandCount = BAND_EDGES.length + 1;
	private readonly size: number;
	private transform: Transform | null = null;
	private readonly window: Float64Array;
	/** For each bin, the lower of the two bands it lies between and its share of the upper one. */
	private readonly lower: Uint8Array;
	private readonly lowerI32: Int32Array;
	private readonly share: Float64Array;
	private readonly bandOfBin: Uint8Array;
	private readonly bandOfBinI32: Int32Array;
	private readonly sibilant: boolean[];
	private readonly weights: Float64Array;
	private readonly real: Float64Array;
	private readonly imag: Float64Array;
	private readonly powers: Float64Array;
	private readonly overlap: Float64Array[];
	private input: Float32Array[];
	/** Samples of silence put before the input so frames sit on the source's grid. */
	private lead: number;

	constructor(
		private readonly channelCount: number,
		readonly sampleRate: number,
		inputStart = 0
	) {
		const size = voiceFrameSize(sampleRate);
		this.size = size;
		this.hop = size / 2;
		this.window = Float64Array.from({ length: size }, (_, i) =>
			Math.sin((Math.PI * (i + 0.5)) / size)
		);
		const edges = [0, ...BAND_EDGES, Math.max(sampleRate / 2, BAND_EDGES.at(-1)! + 1)];
		const middles = Array.from(
			{ length: this.bandCount },
			(_, band) => (edges[band]! + edges[band + 1]!) / 2
		);
		const bins = this.hop + 1;
		this.lower = new Uint8Array(bins);
		this.lowerI32 = new Int32Array(bins);
		this.share = new Float64Array(bins);
		this.bandOfBin = new Uint8Array(bins);
		this.bandOfBinI32 = new Int32Array(bins);
		for (let bin = 0; bin < bins; bin++) {
			const hz = (bin * sampleRate) / size;
			let band = 0;
			while (band < this.bandCount - 1 && hz >= edges[band + 1]!) band++;
			this.bandOfBin[bin] = band;
			this.bandOfBinI32[bin] = band;
			const low = Math.max(0, Math.min(this.bandCount - 2, hz < middles[band]! ? band - 1 : band));
			this.lower[bin] = low;
			this.lowerI32[bin] = low;
			this.share[bin] = Math.max(
				0,
				Math.min(1, (hz - middles[low]!) / (middles[low + 1]! - middles[low]!))
			);
		}
		this.sibilant = middles.map((hz) => hz > SIBILANT_FROM && hz < SIBILANT_TO);
		// Close to how loud each band sounds, without the rumble under a voice.
		this.weights = Float64Array.from(middles, (hz) => (hz < 100 ? 0 : hz < 1500 ? 1 : 2));
		this.real = new Float64Array(size);
		this.imag = new Float64Array(size);
		this.powers = new Float64Array(this.bandCount);
		this.overlap = Array.from({ length: channelCount }, () => new Float64Array(this.hop));
		// The first frame starts half a frame early; what it adds before the input is dropped.
		this.lead = this.hop + (inputStart % this.hop);
		this.input = Array.from({ length: channelCount }, () => new Float32Array(this.lead));
	}

	isSibilant(band: number): boolean {
		return this.sibilant[band]!;
	}

	loudness(powers: Float64Array): number {
		let sum = 0;
		for (let band = 0; band < powers.length; band++) sum += powers[band]! * this.weights[band]!;
		return sum;
	}

	sibilance(powers: Float64Array): number {
		let sum = 0;
		for (let band = 0; band < powers.length; band++) if (this.sibilant[band]) sum += powers[band]!;
		return sum;
	}

	/** Runs every complete frame through `gains`, which turns band powers into band gains. */
	process(
		channels: readonly Float32Array[],
		isLast: boolean,
		gains: (powers: Float64Array) => Float64Array,
		useWasm = true
	): Float32Array[] {
		const { hop, size } = this;
		const kept = this.input[0]!.length;
		const added = channels[0]?.length ?? 0;
		const total = kept + added;
		// Every sample lies in two frames, so the end needs up to a frame of silence after it.
		const frames = isLast
			? Math.ceil(total / hop)
			: Math.max(0, Math.floor((total - size) / hop) + 1);
		const input = Array.from({ length: this.channelCount }, (_, channel) => {
			const joined = new Float32Array(isLast ? (frames + 1) * hop : total);
			joined.set(this.input[channel]!);
			joined.set((channels[channel] ?? channels[0])!, kept);
			return joined;
		});
		const output = input.map(() => new Float32Array(frames * hop));
		if (frames > 0) {
			const rt =
				useWasm && size === 1024 && (this.channelCount === 1 || this.channelCount === 2)
					? getAudioKernel()
					: null;
			if (rt) {
				this.processFramesWasm(rt, input, output, frames, gains);
			} else {
				this.transform ??= new Transform(size);
				for (let frame = 0; frame < frames; frame++) this.frame(input, output, frame * hop, gains);
			}
		}
		this.input = input.map((channel) => channel.slice(frames * hop));
		const skipped = Math.min(this.lead, frames * hop);
		this.lead -= skipped;
		return output.map((channel) => channel.subarray(skipped, isLast ? total : undefined));
	}

	private processFramesWasm(
		rt: AudioKernelRuntime,
		input: readonly Float32Array[],
		output: readonly Float32Array[],
		frames: number,
		gains: (powers: Float64Array) => Float64Array
	): void {
		const { hop, bandCount } = this;
		const isStereo = this.channelCount === 2 ? 1 : 0;
		const { exports, f32, f64, i32 } = rt;
		i32.set(this.bandOfBinI32, VS_BAND_OF_BIN >> 2);
		i32.set(this.lowerI32, VS_LOWER >> 2);
		f64.set(this.share, VS_SHARE >> 3);
		f64.set(this.overlap[0]!, VS_OV_L >> 3);
		if (isStereo) f64.set(this.overlap[1]!, VS_OV_R >> 3);

		const inLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L >> 2;
		const inRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R >> 2;
		const outLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L >> 2;
		const outRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_R >> 2;
		const powersBase = VS_POWERS >> 3;
		const bandsBase = VS_BANDS >> 3;
		const powersView = f64.subarray(powersBase, powersBase + bandCount);
		const inL = input[0]!;
		const inR = isStereo ? input[1]! : inL;
		const outL = output[0]!;
		const outR = isStereo ? output[1]! : outL;

		let done = 0;
		while (done < frames) {
			const batch = Math.min(MAX_WASM_HOPS, frames - done);
			const sampleOffset = done * hop;
			const inLen = (batch + 1) * hop;
			const outLen = batch * hop;
			f32.set(inL.subarray(sampleOffset, sampleOffset + inLen), inLIdx);
			if (isStereo) f32.set(inR.subarray(sampleOffset, sampleOffset + inLen), inRIdx);

			for (let f = 0; f < batch; f++) {
				const frameStart = f * hop;
				exports.voiceSpectrumFrameFwd(
					AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
					AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R,
					isStereo,
					frameStart,
					AUDIO_KERNEL_LAYOUT.BITREV,
					AUDIO_KERNEL_LAYOUT.SINE_WIN,
					AUDIO_KERNEL_LAYOUT.TW_FWD,
					VS_BAND_OF_BIN,
					bandCount,
					VS_POWERS,
					VS_BUF1
				);
				const bands = gains(powersView);
				f64.set(bands, bandsBase);
				exports.voiceSpectrumFrameInv(
					AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L,
					AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_R,
					isStereo,
					frameStart,
					AUDIO_KERNEL_LAYOUT.BITREV,
					AUDIO_KERNEL_LAYOUT.SINE_WIN,
					AUDIO_KERNEL_LAYOUT.TW_INV,
					VS_LOWER,
					VS_SHARE,
					VS_BANDS,
					VS_OV_L,
					VS_OV_R,
					VS_BUF1,
					VS_BUF2
				);
			}

			outL.set(f32.subarray(outLIdx, outLIdx + outLen), sampleOffset);
			if (isStereo) outR.set(f32.subarray(outRIdx, outRIdx + outLen), sampleOffset);
			done += batch;
		}

		this.overlap[0]!.set(f64.subarray(VS_OV_L >> 3, (VS_OV_L >> 3) + hop));
		if (isStereo) this.overlap[1]!.set(f64.subarray(VS_OV_R >> 3, (VS_OV_R >> 3) + hop));
	}

	private frame(
		input: readonly Float32Array[],
		output: readonly Float32Array[],
		start: number,
		gains: (powers: Float64Array) => Float64Array
	): void {
		const { size, hop, real, imag, window, powers } = this;
		const first = input[0]!;
		const second = input[1] ?? null;
		for (let i = 0; i < size; i++) {
			real[i] = first[start + i]! * window[i]!;
			imag[i] = second ? second[start + i]! * window[i]! : 0;
		}
		this.transform!.run(real, imag);
		powers.fill(0);
		const scale = 1 / (this.channelCount > 1 ? 2 : 1);
		for (let bin = 0; bin <= hop; bin++) {
			const mirror = bin === 0 ? 0 : size - bin;
			powers[this.bandOfBin[bin]!]! +=
				(real[bin]! ** 2 + imag[bin]! ** 2 + real[mirror]! ** 2 + imag[mirror]! ** 2) * scale;
		}
		const bands = gains(powers);
		for (let bin = 0; bin <= hop; bin++) {
			const low = this.lower[bin]!;
			const share = this.share[bin]!;
			// The unscaled inverse leaves a factor of `size`.
			const gain = (bands[low]! * (1 - share) + bands[low + 1]! * share) / size;
			real[bin]! *= gain;
			imag[bin]! *= gain;
			if (bin > 0 && bin < hop) {
				real[size - bin]! *= gain;
				imag[size - bin]! *= gain;
			}
		}
		this.transform!.run(imag, real);
		for (let channel = 0; channel < output.length; channel++) {
			const samples = channel === 0 ? real : imag;
			const out = output[channel]!;
			const overlap = this.overlap[channel]!;
			for (let i = 0; i < hop; i++) {
				out[start + i] = overlap[i]! + samples[i]! * window[i]!;
				overlap[i] = samples[hop + i]! * window[hop + i]!;
			}
		}
	}
}
