/**
 * Tempo, beat phase and bar phase of a steady rhythm.
 *
 * Counting the gaps between onsets confuses a song with its half and double
 * tempo and rounds to whole numbers. This compares the onset envelope with
 * itself instead: at the right tempo it repeats after every beat and does not
 * repeat halfway between beats, and lags many beats long give the fraction.
 */
import { PowerSpectrum } from '../source-analysis/spectrum';

export interface TempoEstimate {
	bpm: number;
	/** 0 to 1: how strongly the onsets repeat at this tempo. */
	confidence: number;
	/** Half, double or triplet-related tempos that fit almost as well. */
	alternatives: number[];
	/** Time of the first beat, and of the first beat that starts a bar of four. */
	firstBeat: number;
	firstDownbeat: number;
}

const FRAME_SIZE = 1024;
const FRAMES_PER_SECOND = 100;
const COMB_BEATS = 8;
/** Most workout, pop and dance music sits near here; only separates near ties. */
const USUAL_BPM = 130;
const USUAL_SPREAD_OCTAVES = 0.7;
/** Small, because songs with strong off-beats also repeat halfway between beats. */
const HALFWAY_PENALTY = 0.2;
const ALTERNATIVE_RATIO = 0.7;

interface OnsetEnvelope {
	full: Float32Array;
	bass: Float32Array;
	rate: number;
}

function onsetEnvelope(samples: Float32Array, sampleRate: number): OnsetEnvelope {
	const hop = Math.round(sampleRate / FRAMES_PER_SECOND);
	const count = Math.max(0, Math.floor((samples.length - FRAME_SIZE) / hop) + 1);
	const full = new Float32Array(count);
	const bass = new Float32Array(count);
	const spectrum = new PowerSpectrum(FRAME_SIZE);
	const bassBins = Math.max(2, Math.ceil((160 * FRAME_SIZE) / sampleRate));
	const top = Math.min(FRAME_SIZE / 2, Math.floor((8000 * FRAME_SIZE) / sampleRate));
	let previous = new Float64Array(top + 1);
	let current = new Float64Array(top + 1);
	for (let frame = 0; frame < count; frame++) {
		const power = spectrum.measure(samples, frame * hop);
		let rise = 0;
		let bassRise = 0;
		for (let bin = 1; bin <= top; bin++) {
			const level = Math.log1p(power[bin]!);
			current[bin] = level;
			const change = level - previous[bin]!;
			if (change <= 0) continue;
			rise += change;
			if (bin <= bassBins) bassRise += change;
		}
		if (frame > 0) {
			full[frame] = rise;
			bass[frame] = bassRise;
		}
		[previous, current] = [current, previous];
	}
	return { full: withoutTrend(full), bass: withoutTrend(bass), rate: sampleRate / hop };
}

/** Removes the slow level so quiet and loud passages count alike. */
function withoutTrend(values: Float32Array): Float32Array {
	const radius = FRAMES_PER_SECOND / 2;
	const sums = new Float64Array(values.length + 1);
	for (let index = 0; index < values.length; index++)
		sums[index + 1] = sums[index]! + values[index]!;
	return values.map((value, index) => {
		const start = Math.max(0, index - radius);
		const end = Math.min(values.length, index + radius + 1);
		return Math.max(0, value - (sums[end]! - sums[start]!) / (end - start));
	});
}

function autocorrelation(values: Float32Array, maxLag: number): Float64Array {
	const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
	const centered = values.map((value) => value - mean);
	const result = new Float64Array(maxLag + 2);
	for (let lag = 0; lag < result.length; lag++) {
		let sum = 0;
		for (let index = lag; index < centered.length; index++)
			sum += centered[index]! * centered[index - lag]!;
		result[lag] = sum / Math.max(1, centered.length - lag);
	}
	return result;
}

function at(values: Float64Array, position: number): number {
	const index = Math.floor(position);
	const mix = position - index;
	return (values[index] ?? 0) * (1 - mix) + (values[index + 1] ?? 0) * mix;
}

/** Repetition on the beats minus repetition halfway between them, up to `beats` beats apart. */
function combScore(correlation: Float64Array, lag: number, beats: number): number {
	let score = 0;
	let count = 0;
	for (let beat = 1; beat <= beats && beat * lag < correlation.length - 2; beat++) {
		score += at(correlation, beat * lag) - HALFWAY_PENALTY * at(correlation, (beat - 0.5) * lag);
		count++;
	}
	return count > 0 ? score / count : 0;
}

/**
 * Refines a beat period by following its repeats out to the longest lag: each
 * peak is searched near where the ones before it predict, so the error of one
 * frame shrinks with every beat.
 */
function beatPeriod(correlation: Float64Array, estimate: number): number {
	let period = estimate;
	let weighted = 0;
	let weights = 0;
	for (let beat = 1; beat * period < correlation.length - 4; beat++) {
		const center = Math.round(beat * period);
		let peak = center;
		for (let lag = center - 3; lag <= center + 3; lag++)
			if (correlation[lag]! > correlation[peak]!) peak = lag;
		const [left, top, right] = [correlation[peak - 1]!, correlation[peak]!, correlation[peak + 1]!];
		if (top <= 0 || top < left || top < right) continue;
		const curve = left - 2 * top + right;
		const lag = peak + (curve < 0 ? (0.5 * (left - right)) / curve : 0);
		weighted += top * beat * lag;
		weights += top * beat * beat;
		period = weighted / weights;
	}
	return period;
}

function bestPhase(envelope: Float32Array, period: number, step: number): number {
	let best = 0;
	let bestSum = -1;
	for (let phase = 0; phase < period; phase += step) {
		let sum = 0;
		for (let position = phase; position < envelope.length - 1; position += period) {
			const index = Math.round(position);
			sum += envelope[index]! + 0.5 * ((envelope[index - 1] ?? 0) + (envelope[index + 1] ?? 0));
		}
		if (sum > bestSum) {
			bestSum = sum;
			best = phase;
		}
	}
	return best;
}

export function estimateTempo(
	samples: Float32Array,
	sampleRate: number,
	{ minBpm, maxBpm }: { minBpm: number; maxBpm: number }
): TempoEstimate | null {
	const { full, bass, rate } = onsetEnvelope(samples, sampleRate);
	const beatFrames = (bpm: number) => (60 * rate) / bpm;
	const maxLag = Math.min(Math.floor(full.length / 2), Math.ceil(beatFrames(minBpm) * 20));
	if (maxLag < beatFrames(minBpm)) return null;
	const correlation = autocorrelation(full, maxLag);
	const energy = correlation[0]!;
	if (energy <= 1e-9) return null;
	const score = (bpm: number) => combScore(correlation, beatFrames(bpm), COMB_BEATS) / energy;
	const usual = (bpm: number) =>
		Math.exp(-0.5 * (Math.log2(bpm / USUAL_BPM) / USUAL_SPREAD_OCTAVES) ** 2);
	const strongest = (low: number, high: number, step: number, rank: (bpm: number) => number) => {
		let best = low;
		let bestRank = Number.NEGATIVE_INFINITY;
		for (let bpm = low; bpm <= high + 1e-9; bpm += step) {
			const value = rank(bpm);
			if (value > bestRank) {
				bestRank = value;
				best = bpm;
			}
		}
		return best;
	};
	const coarse = strongest(minBpm, maxBpm, 0.25, (bpm) => score(bpm) * usual(bpm));
	const refined = (60 * rate) / beatPeriod(correlation, beatFrames(coarse));
	const bpm = Math.round(refined * 10) / 10;
	const strength = score(refined);
	if (strength <= 0) return null;
	const alternatives = [0.5, 2 / 3, 0.75, 4 / 3, 1.5, 2]
		.map((ratio) => refined * ratio)
		.filter((candidate) => candidate >= minBpm && candidate <= maxBpm)
		.map((candidate) => strongest(candidate - 1, candidate + 1, 0.1, score))
		.filter((candidate) => score(candidate) > strength * ALTERNATIVE_RATIO)
		.map((candidate) => Math.round(candidate * 10) / 10);
	const period = beatFrames(refined);
	const phase = bestPhase(full, period, 0.5);
	let downbeat = 0;
	let loudest = -1;
	for (let beat = 0; beat < 4; beat++) {
		let sum = 0;
		for (let position = phase + beat * period; position < full.length - 1; position += 4 * period) {
			const index = Math.round(position);
			for (let near = index - 1; near <= index + 1; near++)
				sum += (full[near] ?? 0) + 4 * (bass[near] ?? 0);
		}
		if (sum > loudest) {
			loudest = sum;
			downbeat = beat;
		}
	}
	// An onset shows in the frame whose window first reaches it: near that window's end.
	const seconds = (frame: number) => Math.max(0, frame / rate + (FRAME_SIZE * 0.6) / sampleRate);
	return {
		bpm,
		confidence: Math.round(Math.min(1, strength * 1.5) * 100) / 100,
		alternatives,
		firstBeat: seconds(phase),
		firstDownbeat: seconds(phase + downbeat * period)
	};
}
