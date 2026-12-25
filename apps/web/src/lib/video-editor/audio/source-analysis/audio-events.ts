/**
 * Lightweight streaming detector for music, applause and laughter in 16 kHz mono audio.
 * Uses only spectral and envelope features from the existing PowerSpectrum so no ML models
 * or extra passes are needed.
 */
import { PowerSpectrum } from './spectrum';

export interface EventRange {
	start: number;
	end: number;
}

export interface DetectedAudioEvents {
	music: EventRange[];
	applause: EventRange[];
	laughter: EventRange[];
}

const FRAME_SIZE = 512;
const HOPS_PER_SECOND = 50;
const STEP_HOPS = 10; // 0.2 s analysis buckets
const STEP_SECONDS = STEP_HOPS / HOPS_PER_SECOND;
const ACTIVE_DB = -48;

interface FrameFeatures {
	db: number;
	flatness: number;
	vocalRatio: number;
	highRatio: number;
	bassRatio: number;
	peakiness: number;
	/** Per-hop RMS values inside this 200 ms bucket for syllable modulation. */
	rmsMax: number;
	rmsMin: number;
}

function mergeRanges(
	flags: readonly boolean[],
	stepSeconds: number,
	minDuration: number,
	maxGap: number,
	offsetSeconds: number,
	endSeconds: number
): EventRange[] {
	const raw: EventRange[] = [];
	let start = -1;
	for (let index = 0; index < flags.length; index++) {
		if (flags[index]) {
			if (start < 0) start = index;
		} else if (start >= 0) {
			raw.push({
				start: offsetSeconds + start * stepSeconds,
				end: Math.min(endSeconds, offsetSeconds + index * stepSeconds)
			});
			start = -1;
		}
	}
	if (start >= 0) {
		raw.push({
			start: offsetSeconds + start * stepSeconds,
			end: Math.min(endSeconds, offsetSeconds + flags.length * stepSeconds)
		});
	}
	const merged: EventRange[] = [];
	for (const range of raw) {
		const previous = merged.at(-1);
		if (previous && range.start - previous.end <= maxGap + 1e-6) {
			previous.end = range.end;
		} else {
			merged.push({ ...range });
		}
	}
	return merged.filter((range) => range.end - range.start >= minDuration - 1e-6);
}

/** Streaming audio event detector fed decimated (~16 kHz) mono blocks. */
export class AudioEventDetector {
	private readonly spectrum = new PowerSpectrum(FRAME_SIZE);
	private readonly hop: number;
	private readonly bins: {
		bassEnd: number;
		vocalStart: number;
		vocalEnd: number;
		highStart: number;
		highEnd: number;
	};
	private pending = new Float32Array(0);
	private readonly buckets: FrameFeatures[] = [];
	private readonly hopRms: number[] = [];

	private accCount = 0;
	private accActiveHops = 0;
	private accEnergy = 0;
	private accFlatness = 0;
	private accVocal = 0;
	private accHigh = 0;
	private accBass = 0;
	private accPeakiness = 0;
	private accRmsMax = 0;
	private accRmsMin = Number.POSITIVE_INFINITY;

	constructor(private readonly sampleRate: number) {
		this.hop = Math.max(1, Math.round(sampleRate / HOPS_PER_SECOND));
		const bin = (hz: number) =>
			Math.min(FRAME_SIZE / 2, Math.max(1, Math.round((hz * FRAME_SIZE) / sampleRate)));
		this.bins = {
			bassEnd: bin(250),
			vocalStart: bin(300),
			vocalEnd: bin(2800),
			highStart: bin(1500),
			highEnd: bin(6500)
		};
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
		for (let index = 0; index < FRAME_SIZE; index++) {
			const sample = samples[offset + index]!;
			sumSq += sample * sample;
		}
		const rms = Math.sqrt(sumSq / FRAME_SIZE);
		this.hopRms.push(rms);

		const power = this.spectrum.measure(samples, offset);
		const { bassEnd, vocalStart, vocalEnd, highStart, highEnd } = this.bins;
		let total = 0;
		let bass = 0;
		let vocal = 0;
		let high = 0;
		let logSum = 0;
		let flatBins = 0;
		let maxVocal = 0;
		let vocalBinCount = 0;

		for (let bin = 1; bin <= highEnd; bin++) {
			const value = power[bin]!;
			total += value;
			if (bin <= bassEnd) bass += value;
			if (bin >= vocalStart && bin <= vocalEnd) {
				vocal += value;
				if (value > maxVocal) maxVocal = value;
				vocalBinCount++;
			}
			if (bin >= highStart && bin <= highEnd) high += value;
			if (bin >= vocalStart && bin <= highEnd) {
				logSum += Math.log(value + 1e-18);
				flatBins++;
			}
		}

		const flatMean = (vocal + high) / Math.max(1, flatBins);
		const flatness =
			flatBins > 0 && flatMean > 1e-15 ? Math.min(1, Math.exp(logSum / flatBins) / flatMean) : 1;
		const avgVocal = vocalBinCount > 0 ? vocal / vocalBinCount : 0;
		const peakiness = avgVocal > 1e-15 ? maxVocal / avgVocal : 0;

		this.accEnergy += sumSq / FRAME_SIZE;
		if (total > 1e-10 && rms > 0.002) {
			this.accFlatness += flatness;
			this.accVocal += vocal / total;
			this.accHigh += high / total;
			this.accBass += bass / total;
			this.accPeakiness += peakiness;
			this.accActiveHops++;
		}
		if (rms > this.accRmsMax) this.accRmsMax = rms;
		if (rms < this.accRmsMin) this.accRmsMin = rms;
		this.accCount++;

		if (this.accCount >= STEP_HOPS) {
			this.flushBucket();
		}
	}

	private flushBucket(): void {
		if (this.accCount === 0) return;
		const count = this.accCount;
		const active = Math.max(1, this.accActiveHops);
		const meanEnergy = this.accEnergy / count;
		this.buckets.push({
			db: 10 * Math.log10(meanEnergy + 1e-12),
			flatness: this.accActiveHops > 0 ? this.accFlatness / active : 1,
			vocalRatio: this.accActiveHops > 0 ? this.accVocal / active : 0,
			highRatio: this.accActiveHops > 0 ? this.accHigh / active : 0,
			bassRatio: this.accActiveHops > 0 ? this.accBass / active : 0,
			peakiness: this.accActiveHops > 0 ? this.accPeakiness / active : 0,
			rmsMax: this.accRmsMax,
			rmsMin: Number.isFinite(this.accRmsMin) ? this.accRmsMin : 0
		});
		this.accCount = 0;
		this.accActiveHops = 0;
		this.accEnergy = 0;
		this.accFlatness = 0;
		this.accVocal = 0;
		this.accHigh = 0;
		this.accBass = 0;
		this.accPeakiness = 0;
		this.accRmsMax = 0;
		this.accRmsMin = Number.POSITIVE_INFINITY;
	}

	finish(offsetSeconds: number, endSeconds: number, tempoConfidence = 0): DetectedAudioEvents {
		this.flushBucket();
		const count = this.buckets.length;
		if (count === 0) return { music: [], applause: [], laughter: [] };

		const applauseFloor = -42;

		const applauseFlags = new Array<boolean>(count).fill(false);
		const laughterFlags = new Array<boolean>(count).fill(false);
		const musicFlags = new Array<boolean>(count).fill(false);

		// 1. Applause: sustained broadband noisy high-mid energy without tonal peaks.
		for (let index = 0; index < count; index++) {
			const bucket = this.buckets[index]!;
			const steady = bucket.rmsMax <= bucket.rmsMin * 4.5 + 1e-4;
			if (
				bucket.db > applauseFloor &&
				bucket.flatness >= 0.3 &&
				bucket.highRatio >= 0.42 &&
				bucket.peakiness < 10 &&
				steady
			) {
				applauseFlags[index] = true;
			}
		}

		// 2. Laughter: pulsed vocal-band bursts at 3 to 7.5 Hz syllable cadence.
		const windowHops = HOPS_PER_SECOND; // 1.0 s window for pulse counting
		for (let index = 0; index < count; index++) {
			const bucket = this.buckets[index]!;
			if (applauseFlags[index]) continue;
			if (bucket.db <= ACTIVE_DB || bucket.vocalRatio < 0.52 || bucket.flatness > 0.34) continue;
			const centerHop = index * STEP_HOPS + Math.floor(STEP_HOPS / 2);
			const from = Math.max(0, centerHop - Math.floor(windowHops / 2));
			const to = Math.min(this.hopRms.length, from + windowHops);
			if (to - from < 25) continue;
			const pulses = countSyllablePulses(this.hopRms, from, to);
			// 3 to 8 distinct vocal bursts per second with clear valleys between them.
			if (pulses >= 3 && pulses <= 8) {
				laughterFlags[index] = true;
			}
		}

		// 3. Music: sustained tonal or rhythmic multi-band energy (not applause, not lone pure tones).
		for (let index = 0; index < count; index++) {
			const bucket = this.buckets[index]!;
			if (applauseFlags[index] || laughterFlags[index]) continue;
			if (bucket.db <= ACTIVE_DB) continue;
			const tonal = bucket.flatness < 0.24 && bucket.peakiness >= 4.5;
			const hasBass = bucket.bassRatio >= 0.14;
			const broadTonal =
				tonal &&
				(hasBass ||
					(bucket.vocalRatio >= 0.25 && bucket.highRatio >= 0.08) ||
					tempoConfidence >= 0.35);
			// Exclude single-frequency pure tones (peakiness > 55 and almost no bass or high spread).
			const pureTone = bucket.peakiness > 55 && bucket.bassRatio < 0.02 && bucket.flatness < 0.015;
			if (broadTonal && !pureTone) {
				musicFlags[index] = true;
			}
		}

		return {
			music: mergeRanges(musicFlags, STEP_SECONDS, 2.0, 0.8, offsetSeconds, endSeconds),
			applause: mergeRanges(applauseFlags, STEP_SECONDS, 1.0, 0.4, offsetSeconds, endSeconds),
			laughter: mergeRanges(laughterFlags, STEP_SECONDS, 0.8, 0.4, offsetSeconds, endSeconds)
		};
	}
}

/** Counts clear amplitude peaks separated by 120 to 360 ms inside a 50 Hz RMS slice. */
function countSyllablePulses(rms: readonly number[], from: number, to: number): number {
	let max = 0;
	let sum = 0;
	for (let index = from; index < to; index++) {
		const value = rms[index]!;
		if (value > max) max = value;
		sum += value;
	}
	if (max < 0.01) return 0;
	const mean = sum / (to - from);
	const threshold = Math.max(mean * 1.15, max * 0.45);
	const valley = threshold * 0.6;

	let pulses = 0;
	let lastPeak = from - 10;
	let sawValley = true;
	for (let index = from + 1; index < to - 1; index++) {
		const current = rms[index]!;
		if (current <= valley) sawValley = true;
		if (
			sawValley &&
			current >= threshold &&
			current >= rms[index - 1]! &&
			current >= rms[index + 1]! &&
			index - lastPeak >= 6
		) {
			pulses++;
			lastPeak = index;
			sawValley = false;
		}
	}
	return pulses;
}
