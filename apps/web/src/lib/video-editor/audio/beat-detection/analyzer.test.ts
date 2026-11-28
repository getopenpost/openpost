import { describe, expect, it } from 'vitest';
import { BeatAnalyzer } from './analyzer';

const SAMPLE_RATE = 48_000;

/**
 * A kick pulse: a decaying 60 Hz burst every `interval` seconds, starting at
 * `firstKick`, over a steady tone.
 */
function kickPulse(durationSeconds: number, interval: number, firstKick: number): Float32Array {
	const samples = new Float32Array(Math.round(durationSeconds * SAMPLE_RATE));
	for (let i = 0; i < samples.length; i++) {
		const time = i / SAMPLE_RATE;
		const sinceKick = (time - firstKick) % interval;
		const kick =
			time < firstKick ? 0 : Math.exp(-sinceKick * 18) * Math.sin(2 * Math.PI * 60 * sinceKick);
		const tone = 0.15 * Math.sin(2 * Math.PI * 440 * time);
		samples[i] = 0.5 * kick + tone;
	}
	return samples;
}

describe('BeatAnalyzer', () => {
	it('finds every kick of a 120 BPM pulse', async () => {
		const duration = 10;
		const result = await new BeatAnalyzer().analyzeChannelData(
			kickPulse(duration, 0.5, 0.25),
			SAMPLE_RATE,
			duration
		);

		expect(result.bpm).toBe(120);
		expect(result.beats).toHaveLength(20);
		result.beats.forEach((beat, index) => {
			expect(beat.time).toBeCloseTo(0.25 + index * 0.5, 1);
			expect(beat.strength).toBe(1);
		});
	});

	it('finds no beats in a steady tone', async () => {
		const duration = 5;
		const tone = new Float32Array(duration * SAMPLE_RATE).map((_, i) =>
			Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE)
		);
		const result = await new BeatAnalyzer().analyzeChannelData(tone, SAMPLE_RATE, duration);

		expect(result.beats).toEqual([]);
	});
});
