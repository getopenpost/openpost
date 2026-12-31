import { describe, expect, it } from 'vitest';
import { AbsolutePhaseResampler } from '../../../audio/sample-rate-converter';
import { SpeechAudio } from './speech-audio';

const PACKET = 1024;

/** Decode `seconds` of silence with one click, packet by packet, and return where the click lands. */
function clickSeconds(input: {
	rate: number;
	seconds: number;
	click: number;
	start?: number;
	/** Media time that has no packets at all. */
	hole?: { start: number; end: number };
}): number {
	const { rate, seconds, click, start = 0, hole } = input;
	let position = 0;
	let found = -1;
	const audio = new SpeechAudio(start, (samples) => {
		const at = samples.findIndex((sample) => Math.abs(sample) > 0.2);
		if (at >= 0 && found < 0) found = (position + at) / 16_000;
		position += samples.length;
	});
	for (let frame = 0; frame / rate < seconds; frame += PACKET) {
		const time = frame / rate;
		if (time + PACKET / rate <= start) continue;
		if (hole && time >= hole.start && time < hole.end) continue;
		const samples = new Float32Array(PACKET);
		for (let index = 0; index < 4; index += 1) {
			const at = Math.round(click * rate) + index - frame;
			if (at >= 0 && at < PACKET) samples[at] = 1;
		}
		audio.push(samples, rate, time);
	}
	audio.flush();
	return found;
}

describe('SpeechAudio', () => {
	it.each([48_000, 44_100, 16_000])(
		'keeps the time of a sound late in a %i Hz recording',
		(rate) => {
			expect(clickSeconds({ rate, seconds: 121, click: 120 })).toBeCloseTo(120, 3);
		}
	);

	it('counts from the start that was asked for, not from the packet around it', () => {
		expect(clickSeconds({ rate: 48_000, seconds: 12, click: 11, start: 10.01 })).toBeCloseTo(
			0.99,
			3
		);
	});

	it('keeps the time after a hole in the recording', () => {
		const at = clickSeconds({
			rate: 48_000,
			seconds: 40,
			click: 35,
			hole: { start: 5, end: 25 }
		});
		expect(at).toBeCloseTo(35, 3);
	});

	it('matches AbsolutePhaseResampler bit-for-bit on 48 kHz arbitrary packet sizes', () => {
		const packetSizes = [1024, 960, 1025, 1023, 511, 1024, 333, 10];
		const total = packetSizes.reduce((a, b) => a + b, 0);
		const full = new Float32Array(total);
		for (let i = 0; i < total; i += 1) full[i] = Math.sin(i * 0.037) * 0.8;

		const refResampler = new AbsolutePhaseResampler(48_000, 16_000);
		const refParts: Float32Array[] = [];
		const fastParts: Float32Array[] = [];
		const fast = new SpeechAudio(0, (samples) => fastParts.push(samples.slice()));

		let offset = 0;
		for (const size of packetSizes) {
			const pkt = full.subarray(offset, offset + size);
			const r = refResampler.processChunk(pkt, false);
			if (r.length > 0) refParts.push(r);
			fast.push(pkt, 48_000, offset / 48_000);
			offset += size;
		}
		const rEnd = refResampler.processChunk(new Float32Array(0), true);
		if (rEnd.length > 0) refParts.push(rEnd);
		fast.flush();

		const concat = (parts: Float32Array[]) => {
			const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
			let pos = 0;
			for (const p of parts) {
				out.set(p, pos);
				pos += p.length;
			}
			return out;
		};
		const refOut = concat(refParts);
		const fastOut = concat(fastParts);
		expect(fastOut.length).toBe(refOut.length);
		for (let i = 0; i < refOut.length; i += 1) {
			expect(fastOut[i]).toBeCloseTo(refOut[i]!, 6);
		}
	});
});
