/**
 * Lightweight streaming heuristic detector for possible music and possible
 * applause in ~16 kHz mono audio. Uses only spectral and envelope features from
 * PowerSpectrum (no ML models). Laughter is intentionally omitted because
 * spectral + envelope bursts cannot reliably separate laughter from normal
 * voiced speech.
 */
import { PowerSpectrum } from './spectrum';

export interface EventRange {
	start: number;
	end: number;
}

export interface DetectedAudioEvents {
	possibleMusic: EventRange[];
	possibleApplause: EventRange[];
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
	rmsMax: number;
	rmsMin: number;
	activeHopRatio: number;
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
			rmsMin: Number.isFinite(this.accRmsMin) ? this.accRmsMin : 0,
			activeHopRatio: this.accActiveHops / count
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

	private isSustainedNoiseWindow(bucketIndex: number): boolean {
		// Crowd applause stays dense across a 0.6 s window; drums or claps on a beat leave deep valleys.
		const centerHop = bucketIndex * STEP_HOPS + Math.floor(STEP_HOPS / 2);
		const from = Math.max(0, centerHop - 15);
		const to = Math.min(this.hopRms.length, centerHop + 15);
		const len = to - from;
		if (len < 10) return false;
		let max = 0;
		let sum = 0;
		for (let i = from; i < to; i++) {
			const v = this.hopRms[i]!;
			if (v > max) max = v;
			sum += v;
		}
		if (max < 0.005) return false;
		const mean = sum / len;
		let denseCount = 0;
		const floor = max * 0.35;
		for (let i = from; i < to; i++) {
			if (this.hopRms[i]! >= floor) denseCount++;
		}
		// Sustained applause keeps >= 80% of hops above 35% of local peak and crest factor <= 2.2.
		return denseCount / len >= 0.8 && max / Math.max(1e-6, mean) <= 2.2;
	}

	finish(offsetSeconds: number, endSeconds: number, tempoConfidence = 0): DetectedAudioEvents {
		this.flushBucket();
		const count = this.buckets.length;
		if (count === 0) return { possibleMusic: [], possibleApplause: [] };

		const applauseFloor = -42;
		const applauseFlags = new Array<boolean>(count).fill(false);
		const musicFlags = new Array<boolean>(count).fill(false);

		// 1. Possible applause: sustained, dense broadband noise without rhythmic valleys or tonal peaks.
		for (let index = 0; index < count; index++) {
			const bucket = this.buckets[index]!;
			const steadyInBucket = bucket.rmsMin > 0.003 && bucket.rmsMax <= bucket.rmsMin * 3.0;
			if (
				bucket.db > applauseFloor &&
				bucket.activeHopRatio >= 0.9 &&
				bucket.flatness >= 0.3 &&
				bucket.highRatio >= 0.42 &&
				bucket.peakiness < 10 &&
				steadyInBucket &&
				this.isSustainedNoiseWindow(index)
			) {
				applauseFlags[index] = true;
			}
		}

		// 2. Possible music: sustained tonal/rhythmic multi-band energy (excluding lone pure tones and pulsed speech).
		for (let index = 0; index < count; index++) {
			const bucket = this.buckets[index]!;
			if (applauseFlags[index]) continue;
			if (bucket.db <= ACTIVE_DB) continue;
			const tonal = bucket.flatness < 0.24 && bucket.peakiness >= 4.5;
			const hasBass = bucket.bassRatio >= 0.14;
			const steadySustain =
				bucket.activeHopRatio >= 0.8 && bucket.rmsMax <= bucket.rmsMin * 4.5 + 0.02;
			const broadTonal =
				tonal &&
				((hasBass && steadySustain) ||
					(tempoConfidence >= 0.35 && (hasBass || bucket.highRatio >= 0.12)) ||
					(steadySustain &&
						bucket.vocalRatio >= 0.25 &&
						bucket.highRatio >= 0.12 &&
						bucket.bassRatio >= 0.06));
			const pureTone = bucket.peakiness > 55 && bucket.bassRatio < 0.02 && bucket.flatness < 0.015;
			if (broadTonal && !pureTone) {
				musicFlags[index] = true;
			}
		}

		return {
			possibleMusic: mergeRanges(musicFlags, STEP_SECONDS, 2.0, 0.8, offsetSeconds, endSeconds),
			possibleApplause: mergeRanges(
				applauseFlags,
				STEP_SECONDS,
				1.0,
				0.4,
				offsetSeconds,
				endSeconds
			)
		};
	}
}
