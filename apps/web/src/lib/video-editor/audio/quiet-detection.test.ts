import { detectSilentRanges } from '@openpost/editor-shared/audio';
import { describe, expect, it } from 'vitest';

const RATE = 8_000;

/** Noise at a level, one part after the other: [seconds, dB]. */
function sound(parts: readonly (readonly [seconds: number, db: number])[]) {
	const samples: number[] = [];
	let seed = 7;
	for (const [seconds, db] of parts) {
		const peak = 10 ** (db / 20) * Math.sqrt(3);
		for (let index = 0; index < seconds * RATE; index += 1) {
			seed = (seed * 16_807) % 2_147_483_647;
			samples.push(((seed / 2_147_483_647) * 2 - 1) * peak);
		}
	}
	const channel = Float32Array.from(samples);
	return {
		length: channel.length,
		duration: channel.length / RATE,
		sampleRate: RATE,
		numberOfChannels: 1,
		getChannelData: () => channel
	};
}

const quietIn = (parts: Parameters<typeof sound>[0]) =>
	detectSilentRanges(sound(parts), {
		autoThresholds: true,
		minSilenceMs: 400,
		minAudioMs: 80,
		smoothingMs: 50,
		windowMs: 20
	}).map(({ start, end }) => [Math.round(start), Math.round(end)]);

const SPEECH = -30;
const ROOM = -62;
const MUTED = -92;

describe('quiet detection with automatic levels', () => {
	it('finds the pauses between sentences', () => {
		expect(
			quietIn([
				[4, SPEECH],
				[2, ROOM],
				[4, SPEECH],
				[3, ROOM],
				[2, SPEECH]
			])
		).toEqual([
			[4, 6],
			[10, 13]
		]);
	});

	it('still finds them when the microphone was off for part of the recording', () => {
		const talk = [
			[4, SPEECH],
			[2, ROOM],
			[4, SPEECH],
			[3, ROOM],
			[2, SPEECH]
		] as const;
		expect(quietIn([...talk, [12, MUTED], [3, SPEECH]])).toEqual([
			[4, 6],
			[10, 13],
			[15, 27]
		]);
	});

	it('keeps soft speech when a noise gate mutes everything else', () => {
		expect(
			quietIn([
				[4, SPEECH],
				[5, MUTED],
				[4, SPEECH],
				[3, SPEECH - 18],
				[2, SPEECH]
			])
		).toEqual([[4, 9]]);
	});
});
