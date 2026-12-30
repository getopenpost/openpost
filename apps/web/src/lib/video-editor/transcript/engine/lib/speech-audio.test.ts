import { describe, expect, it } from 'vitest';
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
});
