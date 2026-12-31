import { describe, expect, it } from 'vitest';
import type { PCMChunk } from '@openpost/editor-shared/transcript';
import { SpeechChunker } from './speech-chunker';
import { RmsEnvelopeCollector } from './rms-envelope';

const SAMPLE_RATE = 16_000;

/** Synthesize a deterministic 16 kHz signal from amplitude segments `{ seconds, level }`. */
function synth(segments: readonly { seconds: number; level: number }[]): Float32Array {
	const total = segments.reduce((sum, s) => sum + Math.round(s.seconds * SAMPLE_RATE), 0);
	const out = new Float32Array(total);
	let pos = 0;
	for (const seg of segments) {
		const count = Math.round(seg.seconds * SAMPLE_RATE);
		for (let i = 0; i < count; i += 1) {
			// 400 Hz tone gives exact RMS = level / sqrt(2)
			out[pos + i] = seg.level * Math.SQRT2 * Math.sin((2 * Math.PI * 400 * i) / SAMPLE_RATE);
		}
		pos += count;
	}
	return out;
}

describe('SpeechChunker', () => {
	it('skips long silences while keeping generous padding and exact timestamps', () => {
		// Noise floor ~ -64 dB (0.00063), speech ~ -24 dB (0.063).
		const quiet = 0.0006;
		const loud = 0.06;
		const signal = synth([
			{ seconds: 10, level: quiet }, // 0..10s silent intro
			{ seconds: 6, level: loud }, // 10..16s speech 1
			{ seconds: 8, level: quiet }, // 16..24s long silence (should skip!)
			{ seconds: 6, level: loud }, // 24..30s speech 2
			{ seconds: 10, level: quiet } // 30..40s silent outro
		]);

		const chunks: PCMChunk[] = [];
		const chunker = new SpeechChunker((chunk) => chunks.push(chunk), signal.length / SAMPLE_RATE);
		// Stream in small arbitrary packet sizes (e.g., 341 samples) to test framing alignment.
		for (let i = 0; i < signal.length; i += 341) {
			chunker.push(signal.subarray(i, Math.min(signal.length, i + 341)));
		}
		chunker.flush();

		const spokenChunks = chunks.filter((c) => c.samples.length > 0);
		expect(spokenChunks.length).toBe(2);
		expect(chunks.at(-1)?.final).toBe(true);

		// Chunk 1 covers 10..16s with >= 0.4s padding on both sides.
		const c1 = spokenChunks[0]!;
		const c1End = c1.timestamp + c1.samples.length / SAMPLE_RATE;
		expect(c1.timestamp).toBeLessThanOrEqual(9.6);
		expect(c1.timestamp).toBeGreaterThanOrEqual(9.0);
		expect(c1End).toBeGreaterThanOrEqual(16.4);
		expect(c1End).toBeLessThanOrEqual(17.0);

		// Chunk 2 covers 24..30s with exact media timestamp (no drift from skipped silence!).
		const c2 = spokenChunks[1]!;
		const c2End = c2.timestamp + c2.samples.length / SAMPLE_RATE;
		expect(c2.timestamp).toBeLessThanOrEqual(23.6);
		expect(c2.timestamp).toBeGreaterThanOrEqual(23.0);
		expect(c2End).toBeGreaterThanOrEqual(30.4);
		expect(c2End).toBeLessThanOrEqual(31.0);
	});

	it('splits continuous speech at quiet valleys without overlap and uses overlap when forced mid-speech', () => {
		const loud = 0.06;
		const pause = 0.0005;
		// 65 seconds of continuous speech with a brief 0.5 s pause at 24 s (not long enough to skip,
		// ideal to split on) and no pause from 24.5 s to 65 s (must force-split with 2 s overlap).
		const signal = synth([
			{ seconds: 24, level: loud },
			{ seconds: 0.5, level: pause },
			{ seconds: 40.5, level: loud }
		]);

		const chunks: PCMChunk[] = [];
		const chunker = new SpeechChunker((chunk) => chunks.push(chunk), signal.length / SAMPLE_RATE, {
			targetChunkSeconds: 20,
			maxChunkSeconds: 28,
			forcedOverlapSeconds: 2
		});
		chunker.push(signal);
		chunker.flush();

		const spoken = chunks.filter((c) => c.samples.length > 0);
		expect(spoken.length).toBeGreaterThanOrEqual(3);
		for (const c of spoken) {
			expect(c.samples.length / SAMPLE_RATE).toBeLessThanOrEqual(28.05);
		}
		// Every second of speech is covered by at least one chunk.
		for (let t = 0.5; t < 64.5; t += 0.5) {
			expect(
				spoken.some((c) => t >= c.timestamp && t <= c.timestamp + c.samples.length / SAMPLE_RATE)
			).toBe(true);
		}
		// First split should land right inside the 24..24.5s pause!
		const firstEnd = spoken[0]!.timestamp + spoken[0]!.samples.length / SAMPLE_RATE;
		expect(firstEnd).toBeGreaterThanOrEqual(23.9);
		expect(firstEnd).toBeLessThanOrEqual(24.6);
	});

	it('keeps exact timestamps late in a recording after minutes of silence', () => {
		const quiet = 0.0005;
		const loud = 0.08;
		const chunks: PCMChunk[] = [];
		const chunker = new SpeechChunker((chunk) => chunks.push(chunk), 180);
		// 20 s speech, 140 s silence, 20 s speech at 160..180 s.
		chunker.push(synth([{ seconds: 20, level: loud }]));
		const silentBlock = synth([{ seconds: 10, level: quiet }]);
		for (let i = 0; i < 14; i += 1) chunker.push(silentBlock);
		chunker.push(synth([{ seconds: 20, level: loud }]));
		chunker.flush();

		const lastSpoken = chunks.filter((c) => c.samples.length > 0).at(-1)!;
		expect(lastSpoken.timestamp).toBeGreaterThanOrEqual(159.0);
		expect(lastSpoken.timestamp).toBeLessThanOrEqual(159.65);
		const lastEnd = lastSpoken.timestamp + lastSpoken.samples.length / SAMPLE_RATE;
		expect(lastEnd).toBeCloseTo(180, 1);
	});
});

describe('RmsEnvelopeCollector', () => {
	it('detects the same quiet stretches from streaming multi-channel packets and holes', () => {
		const rate = 48_000;
		const loud = new Float32Array(rate * 2).fill(0.1);
		const quiet = new Float32Array(rate * 2).fill(0.0005);
		const collector = new RmsEnvelopeCollector();
		collector.pushChannels([loud, quiet], rate); // 0..2s loud in ch0
		collector.pushChannels([quiet, quiet], rate); // 2..4s quiet in both
		collector.pushSilence(Math.round(rate * 0.5), rate); // 4..4.5s silent hole (<20% of total)
		collector.pushChannels([quiet, loud], rate); // 4.5..6.5s loud in ch1
		collector.pushChannels([loud, loud], rate); // 6.5..8.5s loud

		const ranges = collector.quietRanges(10);
		expect(ranges).toHaveLength(1);
		expect(ranges[0]!.start).toBeCloseTo(12, 1);
		expect(ranges[0]!.end).toBeCloseTo(14.5, 1);
	});
});
