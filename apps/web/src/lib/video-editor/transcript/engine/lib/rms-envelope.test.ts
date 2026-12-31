import { describe, expect, it } from 'vitest';
import { RmsEnvelopeCollector } from './rms-envelope';

const RATE = 48_000;

function makeTone(seconds: number, amplitude: number): Float32Array {
	const count = Math.round(seconds * RATE);
	const buf = new Float32Array(count);
	for (let i = 0; i < count; i += 1) {
		buf[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / RATE);
	}
	return buf;
}

describe('RmsEnvelopeCollector', () => {
	it('detects quiet pauses across streaming packets matching signal-mode silence rules', () => {
		const collector = new RmsEnvelopeCollector();
		const parts = [
			makeTone(1.5, 0.3), // 0.0 - 1.5 speech
			makeTone(1.2, 0.0002), // 1.5 - 2.7 quiet (>= 0.4s)
			makeTone(1.5, 0.3), // 2.7 - 4.2 speech
			makeTone(0.2, 0.0002), // 4.2 - 4.4 too short (< 0.4s)
			makeTone(1.2, 0.3) // 4.4 - 5.6 speech
		];
		// Feed in arbitrary non-window-aligned packets (1024 frames).
		for (const part of parts) {
			for (let offset = 0; offset < part.length; offset += 1024) {
				const slice = part.subarray(offset, Math.min(part.length, offset + 1024));
				collector.pushChannels([slice, slice], RATE, slice.length);
			}
		}

		const quiet = collector.quietRanges(0, 5.6);
		expect(quiet).toHaveLength(1);
		expect(quiet[0]!.start).toBeGreaterThanOrEqual(1.4);
		expect(quiet[0]!.start).toBeLessThanOrEqual(1.65);
		expect(quiet[0]!.end).toBeGreaterThanOrEqual(2.55);
		expect(quiet[0]!.end).toBeLessThanOrEqual(2.8);
	});

	it('handles pushSilence holes and preserves source start offset', () => {
		const collector = new RmsEnvelopeCollector();
		const speech = makeTone(1.0, 0.25);
		collector.pushChannels([speech], RATE, speech.length);
		collector.pushSilence(Math.round(1.5 * RATE), RATE);
		collector.pushChannels([speech], RATE, speech.length);

		const quiet = collector.quietRanges(10, 3.5);
		expect(quiet).toHaveLength(1);
		expect(quiet[0]!.start).toBeGreaterThanOrEqual(10.9);
		expect(quiet[0]!.start).toBeLessThanOrEqual(11.15);
		expect(quiet[0]!.end).toBeGreaterThanOrEqual(12.35);
		expect(quiet[0]!.end).toBeLessThanOrEqual(12.6);
	});
});
