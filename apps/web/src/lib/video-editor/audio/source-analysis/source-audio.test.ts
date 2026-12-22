import { describe, expect, it } from 'vitest';
import { beepIntervals } from './intervals';
import { SourceAudioAnalyzer, quietRanges, type SourceAudioAnalysis } from './source-audio';

const RATE = 16_000;

/** Repeatable noise, so a threshold change cannot pass or fail by luck. */
function noise(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 1_073_741_824 - 1;
	};
}

function silence(seconds: number): Float32Array {
	return new Float32Array(Math.round(seconds * RATE));
}

function addTone(
	target: Float32Array,
	at: number,
	seconds: number,
	hertz: number,
	level: number,
	decay = 0
): void {
	const start = Math.round(at * RATE);
	const length = Math.min(Math.round(seconds * RATE), target.length - start);
	for (let index = 0; index < length; index++) {
		const time = index / RATE;
		const edge = Math.min(1, index / 80, (length - index) / 80);
		target[start + index]! +=
			level * edge * Math.exp(-decay * time) * Math.sin(2 * Math.PI * hertz * time);
	}
}

/** Four-on-the-floor with an accented bar start, a bass line, plucked notes and hiss. */
function addMusic(target: Float32Array, bpm: number, firstBeat: number, level = 1): void {
	const random = noise(7);
	const beat = 60 / bpm;
	const seconds = target.length / RATE;
	const melody = [880, 1174.7, 1318.5, 987.8, 1568, 1174.7, 880, 1760];
	for (let index = 0; firstBeat + index * beat < seconds; index++) {
		const at = firstBeat + index * beat;
		addTone(target, at, 0.18, 62, level * (index % 4 === 0 ? 0.8 : 0.5), 14);
		addTone(target, at + beat / 2, 0.15, 110, level * 0.12, 8);
		addTone(target, at + beat / 2, 0.25, melody[index % melody.length]!, level * 0.12, 9);
	}
	for (let index = 0; index < target.length; index++) target[index]! += level * 0.004 * random();
}

async function analyze(samples: Float32Array, start = 0): Promise<SourceAudioAnalysis> {
	const range = { start, end: start + samples.length / RATE };
	const analyzer = new SourceAudioAnalyzer(RATE, 1, range);
	for (let offset = 0; offset < samples.length; offset += RATE)
		analyzer.push([samples.subarray(offset, offset + RATE)]);
	return analyzer.finish();
}

describe('measuring source audio', () => {
	it('finds a pure timer beep and the tempo under loud music', async () => {
		const audio = silence(100);
		addMusic(audio, 140, 0.3);
		const expected = [20, 21, 22, 65, 66, 67];
		for (const at of expected) addTone(audio, at, 0.2, 1335, 0.35);

		const result = await analyze(audio);

		expect(result.beeps).toHaveLength(expected.length);
		for (const [index, beep] of result.beeps.entries()) {
			expect(Math.abs(beep.timeSeconds - expected[index]!)).toBeLessThan(0.07);
			expect(Math.abs(beep.frequencyHz - 1335)).toBeLessThan(15);
		}
		expect(result.intervals).toHaveLength(2);
		expect(result.intervals[1]).toMatchObject({ count: 3, missing: [] });
		expect(result.intervals[1]!.periodSeconds).toBeCloseTo(1, 1);

		expect(result.tempo!.bpm).toBeCloseTo(140, 0);
		const bar = (4 * 60) / 140;
		const offBar = (result.tempo!.firstDownbeatSeconds - 0.3 + bar / 2) % bar;
		expect(Math.abs(offBar - bar / 2)).toBeLessThan(0.05);
	});

	it('finds a buzzing timer of unknown pitch in a room and offsets times to the source', async () => {
		const audio = silence(150);
		addMusic(audio, 96, 0.1, 0.02);
		const expected = [10, 40, 70, 130];
		const random = noise(3);
		for (const at of expected) {
			const start = at * RATE;
			let phase = 0;
			for (let index = 0; index < 0.8 * RATE; index++) {
				phase += (2 * Math.PI * (2890 + 90 * random())) / RATE;
				audio[start + index]! += 0.3 * Math.sin(phase);
			}
		}

		const result = await analyze(audio, 600);

		expect(result.beeps.map((beep) => Math.round(beep.timeSeconds))).toEqual(
			expected.map((at) => 600 + at)
		);
		expect(result.intervals).toHaveLength(1);
		const [run] = result.intervals;
		expect(run!.count).toBe(4);
		expect(run!.periodSeconds).toBeCloseTo(30, 1);
		expect(run!.missing.map(Math.round)).toEqual([700]);
	});

	it('reports no beeps for repeating notes in music', async () => {
		const audio = silence(60);
		addMusic(audio, 150, 0.2);

		const result = await analyze(audio);

		expect(result.beeps).toEqual([]);
		expect(result.intervals).toEqual([]);
		expect(result.tempo!.bpm).toBeCloseTo(150, 0);
	});

	it('measures loudness in at most 120 windows and separates quiet from activity', async () => {
		const audio = silence(150);
		// A 997 Hz sine at amplitude 0.1 is -23 LUFS in mono (BS.1770).
		for (const [from, to] of [
			[0, 50],
			[60, 150]
		])
			addTone(audio, from!, to! - from!, 997, 0.1);

		const result = await analyze(audio);

		expect(result.integratedLufs).toBeCloseTo(-23, 0);
		expect(result.levels.lufs.length).toBeLessThanOrEqual(120);
		expect(result.silences).toHaveLength(1);
		expect(result.silences[0]!.start).toBeCloseTo(50, 0);
		expect(result.silences[0]!.end).toBeCloseTo(60, 0);
		expect(result.sounds).toHaveLength(2);
	});

	it('has no tempo, loudness or sounds in silence', async () => {
		const result = await analyze(silence(5));
		expect(result).toMatchObject({ tempo: null, integratedLufs: null, beeps: [], sounds: [] });
		expect(result.silences).toEqual([{ start: 0, end: 5 }]);
	});
});

describe('quiet ranges', () => {
	it('joins clicks and short pauses to their surroundings', () => {
		const levels = [
			...Array<number>(10).fill(-80),
			-10,
			...Array<number>(10).fill(-80),
			...Array<number>(10).fill(-10),
			...Array<number>(3).fill(-80),
			...Array<number>(10).fill(-10)
		];
		const { silences, sounds } = quietRanges(levels, -60, { start: 100, end: 104.4 });
		expect(silences).toEqual([{ start: 100, end: expect.closeTo(102.1) }]);
		expect(sounds).toEqual([{ start: expect.closeTo(102.1), end: 104.4 }]);
	});
});

describe('evenly spaced beeps', () => {
	it('reads work intervals as runs, with the beep that was not heard', () => {
		const warmup = [60.9, 105.9, 150.9, 240.8, 285.8];
		const pairs = [1785.5, 1845.5];
		const work = [1960.2, 2020.2, 2080.2, 2140.1];
		const runs = beepIntervals([...work, ...warmup, 1500, ...pairs]);

		expect(runs.map((run) => [Math.round(run.periodSeconds), run.count])).toEqual([
			[45, 5],
			[60, 2],
			[60, 4]
		]);
		expect(runs[0]!.missing).toEqual([expect.closeTo(195.9, 0)]);
		expect(runs[0]).toMatchObject({ startSeconds: 60.9, endSeconds: 285.8 });
	});

	it('does not call two beeps a rhythm on their own', () => {
		expect(beepIntervals([10, 70])).toEqual([]);
	});
});
