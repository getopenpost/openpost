import { describe, expect, it } from 'vitest';
import {
	kWeightingCoefficients,
	LoudnessMeter,
	LoudnessNormalizer,
	loudnessNormalizationGainDb,
	TruePeakLimiter
} from './loudness';

const RATE = 48_000;

/** Sine with peak amplitude at `dbfs`, as EBU Tech 3341 specifies its test signals. */
function sine(seconds: number, dbfs: number, frequency = 1000, phase = 0, rate = RATE) {
	const amplitude = Math.pow(10, dbfs / 20);
	const samples = new Float32Array(Math.round(seconds * rate));
	for (let i = 0; i < samples.length; i++) {
		samples[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / rate + phase);
	}
	return samples;
}

function concat(...parts: Float32Array[]): Float32Array {
	const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function measure(channels: Float32Array[], rate = RATE): LoudnessMeter {
	const meter = new LoudnessMeter(rate, channels.length);
	// Irregular chunks: results must not depend on how the stream is cut.
	const frames = channels[0]!.length;
	for (let start = 0, size = 1000; start < frames; start += size, size = (size * 7) % 9001 || 1) {
		meter.push(channels.map((channel) => channel.subarray(start, Math.min(frames, start + size))));
	}
	return meter;
}

describe('BS.1770 loudness', () => {
	it('derives the K-weighting coefficients published for 48 kHz', () => {
		const [shelf, highPass] = kWeightingCoefficients(48_000);
		expect(shelf.b0).toBeCloseTo(1.53512485958697, 10);
		expect(shelf.b1).toBeCloseTo(-2.69169618940638, 10);
		expect(shelf.b2).toBeCloseTo(1.19839281085285, 10);
		expect(shelf.a1).toBeCloseTo(-1.69065929318241, 10);
		expect(shelf.a2).toBeCloseTo(0.73248077421585, 10);
		expect(highPass.a1).toBeCloseTo(-1.99004745483398, 10);
		expect(highPass.a2).toBeCloseTo(0.99007225036621, 10);
	});

	it('reads a -23 dBFS stereo 1 kHz sine as -23 LUFS (EBU Tech 3341 case 1)', () => {
		const tone = sine(20, -23);
		expect(measure([tone, tone]).integratedLoudness()).toBeCloseTo(-23, 1);
	});

	it('reads a full-scale mono 1 kHz sine as -3.01 LUFS', () => {
		expect(measure([sine(5, 0)]).integratedLoudness()).toBeCloseTo(-3.01, 1);
	});

	it('gates quiet passages relative to the programme (EBU Tech 3341 cases 3 and 4)', () => {
		const case3 = concat(sine(10, -36), sine(60, -23), sine(10, -36));
		expect(measure([case3, case3]).integratedLoudness()).toBeCloseTo(-23, 1);
		const case4 = concat(sine(10, -72), sine(10, -36), sine(60, -23), sine(10, -36), sine(10, -72));
		expect(measure([case4, case4]).integratedLoudness()).toBeCloseTo(-23, 1);
	});

	it('measures at 44.1 kHz with the same result', () => {
		const tone = sine(10, -20, 1000, 0, 44_100);
		expect(measure([tone, tone], 44_100).integratedLoudness()).toBeCloseTo(-20, 1);
	});

	it('reports silence as -Infinity, which normalization leaves alone', () => {
		const silence = new Float32Array(RATE * 3);
		const loudness = measure([silence, silence]).integratedLoudness();
		expect(loudness).toBe(Number.NEGATIVE_INFINITY);
		expect(loudnessNormalizationGainDb(loudness)).toBe(0);
	});

	it('finds the inter-sample peak that sample peaks miss', () => {
		// A quarter-rate sine at 45 degrees never lands a sample on its crest:
		// sample peak is -3.01 dBFS while the reconstructed peak is 0 dBTP.
		const tone = sine(1, 0, RATE / 4, Math.PI / 4);
		const samplePeak = tone.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
		expect(20 * Math.log10(samplePeak)).toBeCloseTo(-3.01, 1);
		expect(measure([tone]).truePeakDb()).toBeGreaterThan(-0.3);
		expect(measure([tone]).truePeakDb()).toBeLessThan(0.3);
	});
});

describe('loudness normalization gain', () => {
	it('brings a measurement to the -14 LUFS target and caps boosts at 20 dB', () => {
		expect(loudnessNormalizationGainDb(-20)).toBeCloseTo(6, 6);
		expect(loudnessNormalizationGainDb(-8)).toBeCloseTo(-6, 6);
		expect(loudnessNormalizationGainDb(-60)).toBe(20);
	});
});

describe('true-peak limiter', () => {
	it('holds a +6 dBFS sine at the -1 dBTP ceiling between samples too', () => {
		const loud = sine(1, 6, 997);
		const left = loud.slice();
		const right = loud.slice();
		new TruePeakLimiter(RATE, 2).processInPlace([left, right]);
		expect(measure([left, right]).truePeakDb()).toBeLessThanOrEqual(-0.9);
		// Steady state sits at the ceiling, not far below it.
		const settled = left.subarray(RATE / 2);
		const peak = settled.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
		expect(20 * Math.log10(peak)).toBeGreaterThan(-1.6);
	});

	it('passes quiet audio through unchanged and keeps it aligned', () => {
		const quiet = sine(0.5, -20, 440);
		const normalizer = new LoudnessNormalizer(RATE, 1, 0);
		const parts: Float32Array[] = [];
		for (let start = 0; start < quiet.length; start += 1234) {
			const end = Math.min(quiet.length, start + 1234);
			parts.push(normalizer.process([quiet.subarray(start, end)], end === quiet.length)[0]!);
		}
		const output = concat(...parts);
		expect(output.length).toBe(quiet.length);
		let maxError = 0;
		for (let i = 0; i < quiet.length; i++)
			maxError = Math.max(maxError, Math.abs(output[i]! - quiet[i]!));
		expect(maxError).toBeLessThan(1e-6);
	});

	it('normalizes a quiet voice-level tone to -14 LUFS', () => {
		const tone = sine(10, -30, 1000);
		const gain = loudnessNormalizationGainDb(measure([tone, tone]).integratedLoudness());
		const normalizer = new LoudnessNormalizer(RATE, 2, gain);
		const [left, right] = normalizer.process([tone, tone], true);
		const result = measure([left!, right!]);
		expect(result.integratedLoudness()).toBeCloseTo(-14, 1);
		expect(result.truePeakDb()).toBeLessThanOrEqual(-0.9);
	});
});
