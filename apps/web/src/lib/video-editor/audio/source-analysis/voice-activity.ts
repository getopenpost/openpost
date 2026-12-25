/**
 * Streaming voiced-speech detector for ~16 kHz mono PCM.
 * Requires BOTH voiced fundamental pitch (85..300 Hz autocorrelation with
 * multi-harmonic vocal-band energy, rejecting noise, fans, wind, pure tones and
 * timer beeps) AND syllable-rate envelope modulation (2..7 bursts/s with clear
 * valleys, rejecting steady drones and sustained musical chords).
 */
import { PowerSpectrum } from './spectrum';

const FRAME_SIZE = 512;
const HOPS_PER_SECOND = 50;
const MIN_FRAME_RMS = 0.005;
const MIN_PITCH_HZ = 85;
const MAX_PITCH_HZ = 300;
const MIN_PITCH_CORR = 0.55;
const MAX_VOICED_FLATNESS = 0.35;
const MAX_SINGLE_BAND_SHARE = 0.78;
const MIN_LOW_FUNDAMENTAL_RATIO = 0.06;
const MIN_VOCAL_BAND_RATIO = 0.2;
const MIN_VOICED_FRAMES = 10; // at least 0.2 s of voiced speech frames
const MIN_MODULATION_CV = 0.25;

export interface VoiceActivityResult {
	speechLikely: boolean;
	voicedFrames: number;
	totalActiveFrames: number;
	voicedShare: number;
	modulatedWindows: number;
}

/** Counts syllable-rate amplitude peaks separated by 120..500 ms inside a 50 Hz RMS slice. */
function countVoicedSyllablePulses(rms: readonly number[], from: number, to: number): number {
	let max = 0;
	let sum = 0;
	for (let i = from; i < to; i++) {
		const v = rms[i]!;
		if (v > max) max = v;
		sum += v;
	}
	if (max < MIN_FRAME_RMS) return 0;
	const mean = sum / (to - from);
	if (mean <= 0) return 0;
	let variance = 0;
	for (let i = from; i < to; i++) {
		const d = rms[i]! - mean;
		variance += d * d;
	}
	const cv = Math.sqrt(variance / (to - from)) / mean;
	if (cv < MIN_MODULATION_CV) return 0;

	const threshold = Math.max(mean * 1.12, max * 0.42);
	const valley = threshold * 0.65;
	let pulses = 0;
	let lastPeak = from - 10;
	let sawValley = true;
	for (let i = from + 1; i < to - 1; i++) {
		const cur = rms[i]!;
		if (cur <= valley) sawValley = true;
		if (
			sawValley &&
			cur >= threshold &&
			cur >= rms[i - 1]! &&
			cur >= rms[i + 1]! &&
			i - lastPeak >= 6
		) {
			pulses++;
			lastPeak = i;
			sawValley = false;
		}
	}
	return pulses;
}

/** Normalized autocorrelation peak in the human voiced fundamental pitch range (85..300 Hz). */
function voicedPitchCorrelation(
	samples: Float32Array,
	offset: number,
	minLag: number,
	maxLag: number
): number {
	// Step by 2 samples (~8 kHz effective rate) and 2 lags: preserves 85..300 Hz pitch peaks at 4x speed.
	const step = 2;
	let mean = 0;
	let count = 0;
	for (let i = 0; i < FRAME_SIZE; i += step) {
		mean += samples[offset + i]!;
		count++;
	}
	mean /= Math.max(1, count);

	let zeroLag = 0;
	for (let i = 0; i < FRAME_SIZE; i += step) {
		const centered = samples[offset + i]! - mean;
		zeroLag += centered * centered;
	}
	if (zeroLag < 1e-8) return 0;

	let best = 0;
	const safeMaxLag = Math.min(maxLag, FRAME_SIZE - 32);
	const lagStep = Math.max(1, Math.floor((safeMaxLag - minLag) / 48));
	for (let lag = minLag; lag <= safeMaxLag; lag += lagStep) {
		let dot = 0;
		let energyA = 0;
		let energyB = 0;
		const limit = FRAME_SIZE - lag;
		for (let i = 0; i < limit; i += step) {
			const a = samples[offset + i]! - mean;
			const b = samples[offset + i + lag]! - mean;
			dot += a * b;
			energyA += a * a;
			energyB += b * b;
		}
		const denom = Math.sqrt(energyA * energyB);
		if (denom > 1e-10) {
			const corr = dot / denom;
			if (corr > best) {
				best = corr;
				if (best >= MIN_PITCH_CORR) return best;
			}
		}
	}
	return best;
}

export class VoiceActivityDetector {
	private readonly spectrum = new PowerSpectrum(FRAME_SIZE);
	private readonly hop: number;
	private readonly minLag: number;
	private readonly maxLag: number;
	private readonly lowBin: number;
	private readonly fundamentalEndBin: number;
	private readonly vocalStartBin: number;
	private readonly vocalEndBin: number;
	private readonly highEndBin: number;
	private pending = new Float32Array(0);
	private readonly voicedRms: number[] = [];
	private voicedFrames = 0;
	private activeFrames = 0;

	constructor(private readonly sampleRate: number) {
		this.hop = Math.max(1, Math.round(sampleRate / HOPS_PER_SECOND));
		this.minLag = Math.max(2, Math.floor(sampleRate / MAX_PITCH_HZ));
		this.maxLag = Math.max(this.minLag + 1, Math.ceil(sampleRate / MIN_PITCH_HZ));
		const bin = (hz: number) =>
			Math.min(FRAME_SIZE / 2, Math.max(1, Math.round((hz * FRAME_SIZE) / sampleRate)));
		this.lowBin = bin(80);
		this.fundamentalEndBin = bin(500);
		this.vocalStartBin = bin(300);
		this.vocalEndBin = bin(3000);
		this.highEndBin = bin(6500);
	}

	push(samples: Float32Array): void {
		const joined = new Float32Array(this.pending.length + samples.length);
		joined.set(this.pending);
		joined.set(samples, this.pending.length);
		let offset = 0;
		for (; offset + FRAME_SIZE <= joined.length; offset += this.hop) {
			this.measureHop(joined, offset);
		}
		this.pending = joined.slice(offset);
	}

	private measureHop(samples: Float32Array, offset: number): void {
		let sumSq = 0;
		for (let i = 0; i < FRAME_SIZE; i++) {
			const s = samples[offset + i]!;
			sumSq += s * s;
		}
		const rms = Math.sqrt(sumSq / FRAME_SIZE);
		if (rms < MIN_FRAME_RMS) {
			this.voicedRms.push(0);
			return;
		}
		this.activeFrames++;

		const power = this.spectrum.measure(samples, offset);
		let total = 0;
		let lowFundamental = 0;
		let vocal = 0;
		let maxBin = this.lowBin;
		let maxBinPower = 0;
		let logSum = 0;
		let flatBins = 0;

		for (let b = this.lowBin; b <= this.highEndBin; b++) {
			const p = power[b]!;
			total += p;
			if (p > maxBinPower) {
				maxBinPower = p;
				maxBin = b;
			}
			if (b <= this.fundamentalEndBin) {
				lowFundamental += p;
			}
			if (b >= this.vocalStartBin && b <= this.vocalEndBin) {
				vocal += p;
			}
			if (b >= this.vocalStartBin && b <= this.highEndBin) {
				logSum += Math.log(p + 1e-18);
				flatBins++;
			}
		}

		if (total <= 1e-12) {
			this.voicedRms.push(0);
			return;
		}
		// Sum the peak bin and its 2 immediate neighbors on each side to catch leaked pure tones / timer beeps.
		let narrowPeakPower = 0;
		for (
			let b = Math.max(this.lowBin, maxBin - 2);
			b <= Math.min(this.highEndBin, maxBin + 2);
			b++
		) {
			narrowPeakPower += power[b]!;
		}
		const flatMean = flatBins > 0 ? total / Math.max(1, this.highEndBin - this.lowBin + 1) : 0;
		const flatness =
			flatBins > 0 && flatMean > 1e-15 ? Math.min(1, Math.exp(logSum / flatBins) / flatMean) : 1;
		const narrowPeakShare = narrowPeakPower / total;
		const lowFundamentalRatio = lowFundamental / total;
		const vocalRatio = vocal / total;

		if (
			flatness >= MAX_VOICED_FLATNESS ||
			narrowPeakShare >= MAX_SINGLE_BAND_SHARE ||
			lowFundamentalRatio < MIN_LOW_FUNDAMENTAL_RATIO ||
			vocalRatio < MIN_VOCAL_BAND_RATIO
		) {
			this.voicedRms.push(0);
			return;
		}

		const pitchCorr = voicedPitchCorrelation(samples, offset, this.minLag, this.maxLag);
		if (pitchCorr >= MIN_PITCH_CORR) {
			this.voicedFrames++;
			this.voicedRms.push(rms);
		} else {
			this.voicedRms.push(0);
		}
	}

	finish(): VoiceActivityResult {
		const windowHops = HOPS_PER_SECOND; // 1.0 s sliding window
		const stepHops = Math.floor(HOPS_PER_SECOND / 2); // 0.5 s hop
		let modulatedWindows = 0;

		if (this.voicedRms.length >= 25) {
			for (
				let start = 0;
				start + Math.min(windowHops, this.voicedRms.length) <= this.voicedRms.length;
				start += stepHops
			) {
				const end = Math.min(this.voicedRms.length, start + windowHops);
				let voicedInWindow = 0;
				for (let i = start; i < end; i++) {
					if (this.voicedRms[i]! > 0) voicedInWindow++;
				}
				if (voicedInWindow < 6) continue;
				const pulses = countVoicedSyllablePulses(this.voicedRms, start, end);
				if (pulses >= 2 && pulses <= 7) {
					modulatedWindows++;
				}
			}
		}

		const voicedShare = this.activeFrames > 0 ? this.voicedFrames / this.activeFrames : 0;
		const speechLikely =
			this.voicedFrames >= MIN_VOICED_FRAMES && voicedShare >= 0.15 && modulatedWindows >= 1;

		return {
			speechLikely,
			voicedFrames: this.voicedFrames,
			totalActiveFrames: this.activeFrames,
			voicedShare: Math.round(voicedShare * 1000) / 1000,
			modulatedWindows
		};
	}
}

/** One-shot helper for unit tests and quick audio probes. */
export function detectVoicedSpeech(samples: Float32Array, sampleRate: number): VoiceActivityResult {
	const detector = new VoiceActivityDetector(sampleRate);
	detector.push(samples);
	return detector.finish();
}
