/**
 * Loudness measurement and normalization shared by preview and export.
 *
 * - `LoudnessMeter`: ITU-R BS.1770-4 integrated loudness (K-weighting,
 *   400 ms blocks with 75% overlap, absolute gate at -70 LUFS and relative
 *   gate 10 LU below the ungated mean), plus true peak.
 * - `TruePeakLimiter`: look-ahead brickwall limiter on 4x oversampled peaks,
 *   so the output stays at or below the ceiling between samples too.
 * - `LoudnessNormalizer`: the clip stage Enhance voice adds after the effect
 *   rack: a fixed gain to reach the target, then the limiter.
 *
 * Every class processes planar `Float32Array` channels in chunks of any size,
 * so the bounded export mixer and the preview AudioWorklet run the same code.
 */
import {
	AUDIO_KERNEL_BLOCK_FRAMES,
	AUDIO_KERNEL_LAYOUT,
	getAudioKernel,
	type AudioKernelRuntime
} from './audio-kernel/kernel';

export const LOUDNESS_TARGET_LUFS = -14;
export const TRUE_PEAK_CEILING_DB = -1;
/**
 * Largest boost normalization applies, so a recording of a silent room does not turn into noise.
 * Voices recorded without any processing sit as low as -40 LUFS.
 */
const LOUDNESS_MAX_GAIN_DB = 30;

const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = -10;
const LOUDNESS_OFFSET = -0.691;
const BLOCK_SECONDS = 0.4;
const STEP_SECONDS = 0.1;

export interface BiquadCoefficients {
	b0: number;
	b1: number;
	b2: number;
	a1: number;
	a2: number;
}

/**
 * K-weighting at any sample rate: the BS.1770 high-shelf ("head") and
 * high-pass (RLB) stages derived through the bilinear transform from their
 * analog prototypes. At 48 kHz these reproduce the coefficients printed in
 * the recommendation.
 */
function kWeightingCoefficients(sampleRate: number): [BiquadCoefficients, BiquadCoefficients] {
	const shelfFrequency = 1681.974450955533;
	const shelfGainDb = 3.999843853973347;
	const shelfQ = 0.7071752369554196;
	let k = Math.tan((Math.PI * shelfFrequency) / sampleRate);
	const vh = Math.pow(10, shelfGainDb / 20);
	const vb = Math.pow(vh, 0.4996667741545416);
	let a0 = 1 + k / shelfQ + k * k;
	const shelf: BiquadCoefficients = {
		b0: (vh + (vb * k) / shelfQ + k * k) / a0,
		b1: (2 * (k * k - vh)) / a0,
		b2: (vh - (vb * k) / shelfQ + k * k) / a0,
		a1: (2 * (k * k - 1)) / a0,
		a2: (1 - k / shelfQ + k * k) / a0
	};
	const highPassFrequency = 38.13547087602444;
	const highPassQ = 0.5003270373238773;
	k = Math.tan((Math.PI * highPassFrequency) / sampleRate);
	a0 = 1 + k / highPassQ + k * k;
	const highPass: BiquadCoefficients = {
		b0: 1,
		b1: -2,
		b2: 1,
		a1: (2 * (k * k - 1)) / a0,
		a2: (1 - k / highPassQ + k * k) / a0
	};
	return [shelf, highPass];
}

class Biquad {
	private z1 = 0;
	private z2 = 0;

	constructor(private readonly c: BiquadCoefficients) {}

	/** Transposed direct form II. */
	next(input: number): number {
		const output = this.c.b0 * input + this.z1;
		this.z1 = this.c.b1 * input - this.c.a1 * output + this.z2;
		this.z2 = this.c.b2 * input - this.c.a2 * output;
		return output;
	}
}

// 4x oversampling interpolator: Kaiser-windowed sinc, 12 taps per phase.
const OVERSAMPLE = 4;
const HALF_TAPS = 6;
const TAPS = HALF_TAPS * 2;
const TP_HISTORY_LEN = TAPS - 1; // 11 prior samples
/** Max limiter window size handled by the fixed scratch layout (covers up to >300 kHz). */
const MAX_WASM_LIMITER_WINDOW = 512;

function besselI0(x: number): number {
	let sum = 1;
	let term = 1;
	for (let k = 1; k < 32; k++) {
		term *= (x / (2 * k)) * (x / (2 * k));
		sum += term;
		if (term < 1e-12 * sum) break;
	}
	return sum;
}

/** `PHASES[p][j]` weights source sample `n - HALF_TAPS + 1 + j` for time `n + p / 4`. */
const PHASES: Float64Array[] = (() => {
	const beta = 6;
	const halfWidth = HALF_TAPS + 0.5;
	const norm = besselI0(beta);
	return Array.from({ length: OVERSAMPLE }, (_, phase) => {
		const taps = new Float64Array(TAPS);
		let sum = 0;
		for (let j = 0; j < TAPS; j++) {
			const offset = phase / OVERSAMPLE + HALF_TAPS - 1 - j;
			const ratio = offset / halfWidth;
			const window =
				Math.abs(ratio) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - ratio * ratio)) / norm;
			const sinc = offset === 0 ? 1 : Math.sin(Math.PI * offset) / (Math.PI * offset);
			taps[j] = sinc * window;
			sum += taps[j]!;
		}
		for (let j = 0; j < TAPS; j++) taps[j]! /= sum;
		return taps;
	});
})();

/**
 * Streaming 4x true-peak estimate for one channel. `push` returns the largest
 * absolute value of the reconstructed signal on [n, n + 1), where n trails the
 * newest pushed sample by `TRUE_PEAK_LATENCY` samples.
 */
const TRUE_PEAK_LATENCY = HALF_TAPS;

class TruePeakChannel {
	// Two copies of the window so the newest TAPS samples are always contiguous.
	private readonly history = new Float64Array(TAPS * 2);
	private cursor = 0;

	push(sample: number): number {
		this.history[this.cursor] = sample;
		this.history[this.cursor + TAPS] = sample;
		this.cursor = this.cursor + 1 === TAPS ? 0 : this.cursor + 1;
		// Phase 0 is an exact unit impulse at HALF_TAPS - 1 (index 5).
		const start = this.cursor;
		const h = this.history;
		const s5 = h[start + 5]!;
		let peak = s5 < 0 ? -s5 : s5;
		for (let phase = 1; phase < OVERSAMPLE; phase++) {
			const taps = PHASES[phase]!;
			let value = 0;
			for (let j = 0; j < TAPS; j++) value += taps[j]! * h[start + j]!;
			const magnitude = value < 0 ? -value : value;
			if (magnitude > peak) peak = magnitude;
		}
		return peak;
	}
}

export function dbToGain(db: number): number {
	return Math.pow(10, db / 20);
}

function gainToDb(gain: number): number {
	return gain > 0 ? 20 * Math.log10(gain) : Number.NEGATIVE_INFINITY;
}

/** Compute BS.1770-4 integrated loudness directly from 100 ms K-weighted step energies. */
export function integratedLoudnessFromSteps(
	stepEnergy: readonly number[] | Float64Array,
	stepSamples: number,
	stepsPerBlock = Math.round(BLOCK_SECONDS / STEP_SECONDS)
): number {
	const blockSamples = stepSamples * stepsPerBlock;
	const powers: number[] = [];
	let window = 0;
	for (let index = 0; index < stepEnergy.length; index++) {
		window += stepEnergy[index]!;
		if (index >= stepsPerBlock) window -= stepEnergy[index - stepsPerBlock]!;
		if (index >= stepsPerBlock - 1) powers.push(Math.max(0, window) / blockSamples);
	}
	const loudness = (power: number) => LOUDNESS_OFFSET + 10 * Math.log10(power);
	const absolute = powers.filter((power) => power > 0 && loudness(power) > ABSOLUTE_GATE_LUFS);
	if (absolute.length === 0) return Number.NEGATIVE_INFINITY;
	const relativeGate =
		loudness(absolute.reduce((sum, power) => sum + power, 0) / absolute.length) + RELATIVE_GATE_LU;
	const gated = absolute.filter((power) => loudness(power) > relativeGate);
	if (gated.length === 0) return Number.NEGATIVE_INFINITY;
	return loudness(gated.reduce((sum, power) => sum + power, 0) / gated.length);
}

/** Compute windowed loudness curve in LUFS from 100 ms K-weighted step energies. */
export function levelsFromSteps(
	stepEnergy: readonly number[] | Float64Array,
	stepSamples: number,
	steps: number
): number[] {
	const levels: number[] = [];
	for (let start = 0; start < stepEnergy.length; start += steps) {
		const end = Math.min(stepEnergy.length, start + steps);
		let power = 0;
		for (let i = start; i < end; i++) power += stepEnergy[i]!;
		levels.push(LOUDNESS_OFFSET + 10 * Math.log10(power / ((end - start) * stepSamples) + 1e-12));
	}
	return levels;
}

/** BS.1770-4 integrated loudness and true peak of a stream of planar chunks. */
export class LoudnessMeter {
	private readonly filters: Array<[Biquad, Biquad]>;
	private readonly peaks: TruePeakChannel[];
	readonly stepSamples: number;
	readonly stepsPerBlock: number;
	/** Sum of K-weighted squares, all channels, of each completed 100 ms step. */
	private readonly stepEnergy: number[] = [];
	private currentEnergy = 0;
	private currentCount = 0;
	private peak = 0;
	private readonly truePeakEnabled: boolean;
	private readonly wasm: AudioKernelRuntime | null;
	private readonly kwCoeff: Float64Array | null;
	private readonly kwState: Float64Array | null;
	private readonly tpHistory: Float32Array[] | null;

	/** `truePeak: false` skips the oversampled peak, the slow part, for long analysis. */
	constructor(
		readonly sampleRate: number,
		readonly channelCount: number,
		{ truePeak = true }: { truePeak?: boolean } = {}
	) {
		this.truePeakEnabled = truePeak;
		const [shelf, highPass] = kWeightingCoefficients(sampleRate);
		this.stepSamples = Math.round(sampleRate * STEP_SECONDS);
		this.stepsPerBlock = Math.round(BLOCK_SECONDS / STEP_SECONDS);
		const rt = channelCount === 1 || channelCount === 2 ? getAudioKernel() : null;
		if (rt) {
			this.wasm = rt;
			this.kwCoeff = new Float64Array([
				shelf.b0,
				shelf.b1,
				shelf.b2,
				shelf.a1,
				shelf.a2,
				highPass.b0,
				highPass.b1,
				highPass.b2,
				highPass.a1,
				highPass.a2
			]);
			this.kwState = new Float64Array(10);
			this.tpHistory = truePeak
				? Array.from({ length: channelCount }, () => new Float32Array(TP_HISTORY_LEN))
				: null;
			this.filters = [];
			this.peaks = [];
		} else {
			this.wasm = null;
			this.kwCoeff = null;
			this.kwState = null;
			this.tpHistory = null;
			this.filters = Array.from({ length: channelCount }, () => [
				new Biquad(shelf),
				new Biquad(highPass)
			]);
			this.peaks = truePeak
				? Array.from({ length: channelCount }, () => new TruePeakChannel())
				: [];
		}
	}

	push(channels: readonly Float32Array[]): void {
		const frames = channels[0]?.length ?? 0;
		if (frames === 0) return;
		if (this.wasm) {
			this.pushWasm(this.wasm, channels, frames);
			return;
		}
		for (let frame = 0; frame < frames; frame++) {
			let energy = 0;
			for (let channel = 0; channel < this.channelCount; channel++) {
				const sample = channels[channel]?.[frame] ?? channels[0]![frame]!;
				const [shelf, highPass] = this.filters[channel]!;
				const weighted = highPass.next(shelf.next(sample));
				energy += weighted * weighted;
				const peak = this.peaks[channel]?.push(sample) ?? 0;
				if (peak > this.peak) this.peak = peak;
			}
			this.currentEnergy += energy;
			this.currentCount++;
			if (this.currentCount === this.stepSamples) {
				this.stepEnergy.push(this.currentEnergy);
				this.currentEnergy = 0;
				this.currentCount = 0;
			}
		}
	}

	private pushWasm(
		rt: AudioKernelRuntime,
		channels: readonly Float32Array[],
		frames: number
	): void {
		const { exports: k, f32, f64, truePeakL1Norm } = rt;
		const coeffPtr = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK;
		const statePtr = coeffPtr + 128;
		const outStepsPtr = statePtr + 128;
		const inLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L >> 2;
		const inRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R >> 2;
		const left = channels[0]!;
		const right = this.channelCount === 2 ? (channels[1] ?? left) : left;

		f64.set(this.kwCoeff!, coeffPtr >> 3);
		this.kwState![8] = this.currentEnergy;
		this.kwState![9] = this.currentCount;
		f64.set(this.kwState!, statePtr >> 3);

		const maxChunk = AUDIO_KERNEL_BLOCK_FRAMES;
		const histOffset = this.truePeakEnabled ? TP_HISTORY_LEN : 0;
		const histBytes = histOffset << 2;

		for (let offset = 0; offset < frames; offset += maxChunk) {
			const count = Math.min(maxChunk, frames - offset);
			if (this.truePeakEnabled) {
				f32.set(this.tpHistory![0]!, inLIdx);
				if (this.channelCount === 2) f32.set(this.tpHistory![1]!, inRIdx);
			}
			f32.set(left.subarray(offset, offset + count), inLIdx + histOffset);
			if (this.channelCount === 2) {
				f32.set(right.subarray(offset, offset + count), inRIdx + histOffset);
			}
			const written =
				this.channelCount === 2
					? k.kWeightMeterStereo(
							AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L + histBytes,
							AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R + histBytes,
							count,
							this.stepSamples,
							coeffPtr,
							statePtr,
							outStepsPtr
						)
					: k.kWeightMeterMono(
							AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L + histBytes,
							count,
							this.stepSamples,
							coeffPtr,
							statePtr,
							outStepsPtr
						);
			const stepsBase = outStepsPtr >> 3;
			for (let s = 0; s < written; s++) this.stepEnergy.push(f64[stepsBase + s]!);

			if (this.truePeakEnabled) {
				this.peak = k.truePeakMaxChannel(
					AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
					count,
					AUDIO_KERNEL_LAYOUT.TP_TAPS,
					truePeakL1Norm,
					this.peak
				);
				this.tpHistory![0]!.set(f32.subarray(inLIdx + count, inLIdx + count + TP_HISTORY_LEN));
				if (this.channelCount === 2) {
					this.peak = k.truePeakMaxChannel(
						AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R,
						count,
						AUDIO_KERNEL_LAYOUT.TP_TAPS,
						truePeakL1Norm,
						this.peak
					);
					this.tpHistory![1]!.set(f32.subarray(inRIdx + count, inRIdx + count + TP_HISTORY_LEN));
				}
			}
		}

		this.kwState!.set(f64.subarray(statePtr >> 3, (statePtr >> 3) + 10));
		this.currentEnergy = this.kwState![8]!;
		this.currentCount = Math.round(this.kwState![9]!);
	}

	/**
	 * Clears accumulated step energies and peak while preserving the warmed-up K-weighting
	 * filter state and true-peak FIR history. Used after pushing stretch preroll audio.
	 */
	resetMeasurements(): void {
		this.stepEnergy.length = 0;
		this.currentEnergy = 0;
		this.currentCount = 0;
		this.peak = 0;
		if (this.kwState) {
			this.kwState[8] = 0;
			this.kwState[9] = 0;
		}
	}

	/** Completed 100 ms K-weighted step energies accumulated so far. */
	stepEnergies(): Float64Array {
		return Float64Array.from(this.stepEnergy);
	}

	/** Raw linear maximum 4x true-peak amplitude observed so far. */
	truePeakLinear(): number {
		return this.peak;
	}

	/** Integrated loudness in LUFS; -Infinity when every block is gated (silence). */
	integratedLoudness(): number {
		return integratedLoudnessFromSteps(this.stepEnergy, this.stepSamples, this.stepsPerBlock);
	}

	/** Loudness in LUFS of each run of `steps` 100 ms steps, for level curves and quiet ranges. */
	levels(steps: number): number[] {
		return levelsFromSteps(this.stepEnergy, this.stepSamples, steps);
	}

	/** Largest 4x oversampled absolute sample value seen so far, in dBTP. */
	truePeakDb(): number {
		return gainToDb(this.peak);
	}
}

/** Gain that brings `measuredLufs` to `targetLufs`, bounded so silence never explodes. */
export function loudnessNormalizationGainDb(
	measuredLufs: number,
	targetLufs = LOUDNESS_TARGET_LUFS,
	maxGainDb = LOUDNESS_MAX_GAIN_DB
): number {
	if (!Number.isFinite(measuredLufs)) return 0;
	return Math.min(maxGainDb, targetLufs - measuredLufs);
}

class RingMin {
	// Monotonic deque of (index, value) for a sliding minimum.
	private readonly indices: Int32Array;
	private readonly values: Float64Array;
	private head = 0;
	private size = 0;

	constructor(private readonly length: number) {
		this.indices = new Int32Array(length + 1);
		this.values = new Float64Array(length + 1);
	}

	push(index: number, value: number): number {
		const capacity = this.indices.length;
		while (this.size > 0) {
			const tail = (this.head + this.size - 1) % capacity;
			if (this.values[tail]! < value) break;
			this.size--;
		}
		const slot = (this.head + this.size) % capacity;
		this.indices[slot] = index;
		this.values[slot] = value;
		this.size++;
		while (this.indices[this.head]! <= index - this.length) {
			this.head = (this.head + 1) % capacity;
			this.size--;
		}
		return this.values[this.head]!;
	}
}

/**
 * Look-ahead limiter on 4x true peaks. The output is the input delayed by
 * `latency` samples with a gain that never lets a reconstructed peak exceed
 * the ceiling: a sliding minimum of the required gain over the look-ahead,
 * smoothed by a moving average of the same length (the attack), with an
 * exponential release.
 */
export class TruePeakLimiter {
	readonly latency: number;
	private readonly ceiling: number;
	private readonly window: number;
	private readonly releaseCoefficient: number;
	private readonly detectors: TruePeakChannel[];
	private readonly delay: Float32Array[];
	private readonly minimum: RingMin;
	private readonly averageRing: Float64Array;
	private averageSum: number;
	private gain = 1;
	private index = 0;
	private readonly wasm: AudioKernelRuntime | null;
	private readonly tpHistory: Float32Array[] | null;
	private readonly wasmMinIdx: Int32Array | null;
	private readonly wasmMinVal: Float64Array | null;
	private readonly wasmState: Float64Array | null;

	constructor(
		sampleRate: number,
		readonly channelCount: number,
		options: {
			ceilingDb?: number;
			lookaheadSeconds?: number;
			releaseSeconds?: number;
		} = {}
	) {
		this.ceiling = dbToGain(options.ceilingDb ?? TRUE_PEAK_CEILING_DB);
		const lookahead = Math.max(1, Math.round(sampleRate * (options.lookaheadSeconds ?? 0.0015)));
		this.window = lookahead + 1;
		this.latency = lookahead + TRUE_PEAK_LATENCY;
		this.releaseCoefficient = 1 - Math.exp(-1 / (sampleRate * (options.releaseSeconds ?? 0.08)));
		this.delay = Array.from({ length: channelCount }, () => new Float32Array(this.latency + 1));
		this.averageRing = new Float64Array(this.window).fill(1);
		this.averageSum = this.window;

		const rt =
			(channelCount === 1 || channelCount === 2) && this.window <= MAX_WASM_LIMITER_WINDOW
				? getAudioKernel()
				: null;
		if (rt) {
			this.wasm = rt;
			this.detectors = [];
			this.minimum = new RingMin(1);
			this.tpHistory = Array.from({ length: channelCount }, () => new Float32Array(TP_HISTORY_LEN));
			this.wasmMinIdx = new Int32Array(this.window + 1);
			this.wasmMinVal = new Float64Array(this.window + 1);
			this.wasmState = new Float64Array([1, this.window, 0, 0, 0, 0]);
		} else {
			this.wasm = null;
			this.detectors = Array.from({ length: channelCount }, () => new TruePeakChannel());
			this.minimum = new RingMin(this.window);
			this.tpHistory = null;
			this.wasmMinIdx = null;
			this.wasmMinVal = null;
			this.wasmState = null;
		}
	}

	/** Processes `frames` samples in place (output delayed by `latency`). */
	processInPlace(channels: Float32Array[], frames = channels[0]?.length ?? 0): void {
		if (frames <= 0) return;
		if (this.wasm) {
			this.processInPlaceWasm(this.wasm, channels, frames);
			return;
		}
		const delayLength = this.latency + 1;
		for (let frame = 0; frame < frames; frame++) {
			let peak = 0;
			for (let channel = 0; channel < this.channelCount; channel++) {
				const sample = channels[channel]?.[frame] ?? channels[0]![frame]!;
				const value = this.detectors[channel]!.push(sample);
				if (value > peak) peak = value;
			}
			const required = peak > this.ceiling ? this.ceiling / peak : 1;
			const windowMinimum = this.minimum.push(this.index, required);
			const slot = this.index % this.window;
			this.averageSum += windowMinimum - this.averageRing[slot]!;
			this.averageRing[slot] = windowMinimum;
			const target = Math.min(1, this.averageSum / this.window);
			this.gain =
				target < this.gain ? target : this.gain + (target - this.gain) * this.releaseCoefficient;
			const write = this.index % delayLength;
			const read = (this.index + 1) % delayLength;
			for (let channel = 0; channel < this.channelCount; channel++) {
				const line = this.delay[channel]!;
				const samples = channels[channel];
				line[write] = (samples ?? channels[0]!)[frame]!;
				if (samples) samples[frame] = line[read]! * this.gain;
			}
			this.index++;
		}
	}

	private processInPlaceWasm(
		rt: AudioKernelRuntime,
		channels: Float32Array[],
		frames: number
	): void {
		const { exports: k, f32, f64, i32, truePeakL1Norm } = rt;
		const delayLen = this.latency + 1;
		const capacity = this.window + 1;
		// Pack limiter state neatly inside SCRATCH_STATE (all 64-byte aligned, <= 20 KB)
		const align64 = (n: number) => (n + 63) & ~63;
		const delayLPtr = AUDIO_KERNEL_LAYOUT.SCRATCH_STATE;
		const delayRPtr = align64(delayLPtr + delayLen * 4);
		const minIdxPtr = align64(delayRPtr + delayLen * 4);
		const minValPtr = align64(minIdxPtr + capacity * 4);
		const avgRingPtr = align64(minValPtr + capacity * 8);
		const statePtr = align64(avgRingPtr + this.window * 8);

		f32.set(this.delay[0]!, delayLPtr >> 2);
		if (this.channelCount === 2) f32.set(this.delay[1]!, delayRPtr >> 2);
		i32.set(this.wasmMinIdx!, minIdxPtr >> 2);
		f64.set(this.wasmMinVal!, minValPtr >> 3);
		f64.set(this.averageRing, avgRingPtr >> 3);
		f64.set(this.wasmState!, statePtr >> 3);

		const inLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L >> 2;
		const inRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R >> 2;
		const outLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L >> 2;
		const outRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_R >> 2;
		const left = channels[0]!;
		const right = this.channelCount === 2 ? (channels[1] ?? left) : left;
		const writeRight = this.channelCount === 2 && channels[1] !== undefined && channels[1] !== left;

		for (let offset = 0; offset < frames; offset += AUDIO_KERNEL_BLOCK_FRAMES) {
			const count = Math.min(AUDIO_KERNEL_BLOCK_FRAMES, frames - offset);
			f32.set(this.tpHistory![0]!, inLIdx);
			f32.set(left.subarray(offset, offset + count), inLIdx + TP_HISTORY_LEN);
			if (this.channelCount === 2) {
				f32.set(this.tpHistory![1]!, inRIdx);
				f32.set(right.subarray(offset, offset + count), inRIdx + TP_HISTORY_LEN);
				k.truePeakLimiterStereo(
					AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
					AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R,
					AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L,
					AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_R,
					count,
					this.ceiling,
					truePeakL1Norm,
					this.window,
					this.latency,
					this.releaseCoefficient,
					AUDIO_KERNEL_LAYOUT.TP_TAPS,
					delayLPtr,
					delayRPtr,
					minIdxPtr,
					minValPtr,
					avgRingPtr,
					statePtr
				);
				this.tpHistory![0]!.set(f32.subarray(inLIdx + count, inLIdx + count + TP_HISTORY_LEN));
				this.tpHistory![1]!.set(f32.subarray(inRIdx + count, inRIdx + count + TP_HISTORY_LEN));
				left.set(f32.subarray(outLIdx, outLIdx + count), offset);
				if (writeRight) right.set(f32.subarray(outRIdx, outRIdx + count), offset);
			} else {
				k.truePeakLimiterMono(
					AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
					AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L,
					count,
					this.ceiling,
					truePeakL1Norm,
					this.window,
					this.latency,
					this.releaseCoefficient,
					AUDIO_KERNEL_LAYOUT.TP_TAPS,
					delayLPtr,
					minIdxPtr,
					minValPtr,
					avgRingPtr,
					statePtr
				);
				this.tpHistory![0]!.set(f32.subarray(inLIdx + count, inLIdx + count + TP_HISTORY_LEN));
				left.set(f32.subarray(outLIdx, outLIdx + count), offset);
			}
		}

		this.delay[0]!.set(f32.subarray(delayLPtr >> 2, (delayLPtr >> 2) + delayLen));
		if (this.channelCount === 2) {
			this.delay[1]!.set(f32.subarray(delayRPtr >> 2, (delayRPtr >> 2) + delayLen));
		}
		this.wasmMinIdx!.set(i32.subarray(minIdxPtr >> 2, (minIdxPtr >> 2) + capacity));
		this.wasmMinVal!.set(f64.subarray(minValPtr >> 3, (minValPtr >> 3) + capacity));
		this.averageRing.set(f64.subarray(avgRingPtr >> 3, (avgRingPtr >> 3) + this.window));
		this.wasmState!.set(f64.subarray(statePtr >> 3, (statePtr >> 3) + 6));
	}
}

/**
 * Normalization stage for one clip: fixed gain, then the true-peak limiter.
 * `process` keeps the output aligned with the input (it hides the limiter's
 * latency) and returns exactly as many frames as it was given in total once
 * `isLast` is passed.
 */
export class LoudnessNormalizer {
	private readonly limiter: TruePeakLimiter;
	private readonly gain: number;
	private pendingLatency: number;

	constructor(
		sampleRate: number,
		readonly channelCount: number,
		gainDb: number,
		ceilingDb = TRUE_PEAK_CEILING_DB
	) {
		this.limiter = new TruePeakLimiter(sampleRate, channelCount, { ceilingDb });
		this.gain = dbToGain(gainDb);
		this.pendingLatency = this.limiter.latency;
	}

	process(channels: readonly Float32Array[], isLast = false): Float32Array[] {
		const frames = channels[0]?.length ?? 0;
		const tail = isLast ? this.limiter.latency : 0;
		const working = Array.from({ length: this.channelCount }, (_, channel) => {
			const source = channels[channel] ?? channels[0];
			const buffer = new Float32Array(frames + tail);
			if (source) {
				const g = this.gain;
				for (let frame = 0; frame < frames; frame++) buffer[frame] = source[frame]! * g;
			}
			return buffer;
		});
		this.limiter.processInPlace(working);
		const skip = Math.min(this.pendingLatency, frames + tail);
		this.pendingLatency -= skip;
		return working.map((channel) => channel.subarray(skip));
	}
}
