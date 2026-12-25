import { describe, expect, it } from 'vitest';
import { HOP_SECONDS, measureFeatures } from './features';
import { matchRecordings, type MatchedSource, type Recording } from './match-recordings';

const RATE = 16_000;

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let value = Math.imul(state ^ (state >>> 15), 1 | state);
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
}

/** Talk-like sound: short voiced bursts at changing pitch with pauses, never repeating. */
function room(seconds: number, seed: number): Float32Array {
	const next = random(seed);
	const samples = new Float32Array(seconds * RATE);
	let time = 0;
	while (time < seconds) {
		const length = 0.06 + next() * 0.25;
		const pitch = 90 + next() * 160;
		const formant = 400 + next() * 3500;
		const level = 0.05 + next() * 0.25;
		const from = Math.floor(time * RATE);
		const count = Math.min(Math.floor(length * RATE), samples.length - from);
		const step = (2 * Math.PI) / RATE;
		for (let index = 0; index < count; index++) {
			const shape = Math.sin((Math.PI * index) / count);
			const voice = Math.sin(step * pitch * index) > 0.6 ? 1 : -0.2;
			samples[from + index] = level * shape * voice * Math.sin(step * formant * index);
		}
		time += length + (next() < 0.15 ? 0.3 + next() * 0.9 : next() * 0.08);
	}
	return samples;
}

/** What a recorder starting at `start` hears of the room, on its own slightly wrong clock. */
function hear(
	sound: Float32Array,
	start: number,
	seconds: number,
	options: { gain?: number; noise?: number; muffled?: number; ppm?: number; seed?: number } = {}
): Float32Array {
	const { gain = 1, noise = 0, muffled = 0, ppm = 0, seed = 99 } = options;
	const next = random(seed);
	const result = new Float32Array(Math.round(seconds * RATE));
	let low = 0;
	for (let index = 0; index < result.length; index++) {
		const position = (start + (index / RATE) * (1 + ppm / 1e6)) * RATE;
		const whole = Math.floor(position);
		const part = position - whole;
		const value = (sound[whole] ?? 0) * (1 - part) + (sound[whole + 1] ?? 0) * part;
		low += (value - low) * (1 - muffled);
		result[index] = low * gain + (next() - 0.5) * 2 * noise;
	}
	return result;
}

function recording(mediaId: string, samples: Float32Array, recordedAt?: string): Recording {
	return {
		mediaId,
		recordedAt,
		features: measureFeatures(samples, RATE, HOP_SECONDS),
		read: async (start, seconds) => {
			const window = new Float32Array(Math.round(seconds * RATE));
			const from = Math.round(start * RATE);
			for (let index = 0; index < window.length; index++)
				window[index] = samples[from + index] ?? 0;
			return { samples: window, sampleRate: RATE };
		}
	};
}

const byId = (sources: MatchedSource[]) =>
	new Map(sources.map((source) => [source.mediaId, source]));

// Minutes of sound are generated and compared here, which a busy machine does slowly.
describe('matchRecordings', { timeout: 30_000 }, () => {
	it('lines up a quiet, noisy and muffled second recorder to a millisecond', async () => {
		const sound = room(130, 1);
		const { referenceMediaId, sources } = await matchRecordings([
			recording('camera', hear(sound, 0, 120, { noise: 0.002 })),
			recording('phone', hear(sound, 17.3456, 60, { gain: 0.1, noise: 0.002, muffled: 0.7 }))
		]);
		expect(referenceMediaId).toBe('camera');
		const phone = byId(sources).get('phone')!;
		expect(phone.status).toBe('matched');
		expect(phone.confidence).toBeGreaterThan(0.5);
		expect(Math.abs(phone.offsetSeconds - 17.3456)).toBeLessThan(0.0015);
	});

	it('finds a short overlap at the ends of two recordings', async () => {
		const sound = room(200, 2);
		const { sources } = await matchRecordings([
			recording('first', hear(sound, 0, 110, { noise: 0.001 })),
			recording('second', hear(sound, 95.5, 100, { gain: 0.4, noise: 0.001, seed: 5 }))
		]);
		const second = byId(sources).get('second')!;
		expect(second.status).toBe('matched');
		expect(Math.abs(second.offsetSeconds - 95.5)).toBeLessThan(0.0015);
	});

	it('measures a recorder whose clock runs 50 ppm off', async () => {
		const sound = room(620, 3);
		const { sources } = await matchRecordings([
			recording('camera', hear(sound, 0, 610, { noise: 0.001 })),
			recording('recorder', hear(sound, 4, 600, { gain: 0.5, noise: 0.001, ppm: 50, seed: 6 }))
		]);
		const recorder = byId(sources).get('recorder')!;
		expect(recorder.status).toBe('matched');
		expect(Math.abs(recorder.driftPpm - 50)).toBeLessThan(5);
		expect(Math.abs(recorder.offsetSeconds - 4)).toBeLessThan(0.002);
	});

	it('connects files that only overlap a third and reports the one that matches nothing', async () => {
		const sound = room(170, 4);
		const result = await matchRecordings([
			recording('early', hear(sound, 0, 60, { noise: 0.001 })),
			recording('stranger', hear(room(70, 77), 0, 65, { noise: 0.001, seed: 8 })),
			recording('late', hear(sound, 105, 60, { noise: 0.001, seed: 9 })),
			recording('middle', hear(sound, 35, 90, { gain: 0.3, noise: 0.001, seed: 10 }))
		]);
		expect(result.referenceMediaId).toBe('middle');
		const sources = byId(result.sources);
		expect(sources.get('early')).toMatchObject({ status: 'matched' });
		expect(sources.get('late')).toMatchObject({ status: 'matched' });
		expect(sources.get('early')!.offsetSeconds).toBeCloseTo(-35, 2);
		expect(sources.get('late')!.offsetSeconds).toBeCloseTo(70, 2);
		expect(sources.get('stranger')).toMatchObject({ status: 'unmatched', confidence: 0 });
	});

	it('keeps separate takes on separate clocks', async () => {
		const one = room(60, 11);
		const two = room(50, 12);
		const result = await matchRecordings([
			recording('camera 1', hear(one, 0, 60, { noise: 0.001 })),
			recording('camera 2', hear(two, 0, 50, { noise: 0.001, seed: 13 })),
			recording('mic 1', hear(one, 5, 40, { noise: 0.001, seed: 14 })),
			recording('mic 2', hear(two, 8, 40, { noise: 0.001, seed: 15 }))
		]);
		expect(byId(result.sources).get('mic 1')!.offsetSeconds).toBeCloseTo(5, 2);
		expect(byId(result.sources).get('mic 2')!.status).toBe('unmatched');
		expect(result.otherGroups).toHaveLength(1);
		expect(result.otherGroups[0]!.referenceMediaId).toBe('camera 2');
		expect(byId(result.otherGroups[0]!.sources).get('mic 2')!.offsetSeconds).toBeCloseTo(8, 2);
	});

	it('never claims a match between unrelated recordings, however short the overlap', async () => {
		for (const seed of [1, 2, 3, 4]) {
			const { sources } = await matchRecordings([
				recording('one', hear(room(60, 40 + seed), 0, 60, { noise: 0.001, seed })),
				recording('two', hear(room(35, 60 + seed), 0, 35, { noise: 0.001, seed: 80 + seed }))
			]);
			expect(byId(sources).get('two')).toMatchObject({ status: 'unmatched', confidence: 0 });
		}
	});

	it('stays unsure about a repeating 120 bpm loop and offers the places that fit', async () => {
		const bar = room(2, 20);
		const loop = new Float32Array(RATE * 90);
		for (let index = 0; index < loop.length; index++) loop[index] = bar[index % bar.length]!;
		const files = (recordedAt?: [string, string]) => [
			recording('song', hear(loop, 0, 80, { noise: 0.001 }), recordedAt?.[0]),
			recording('phone', hear(loop, 14, 30, { gain: 0.3, noise: 0.001, seed: 21 }), recordedAt?.[1])
		];
		const phone = byId((await matchRecordings(files())).sources).get('phone')!;
		expect(phone.status).toBe('unsure');
		expect(phone.confidence).toBeLessThan(0.5);
		expect(phone.candidates!.length).toBeGreaterThan(1);
		for (const offset of phone.candidates!)
			expect(Math.abs(offset / 2 - Math.round(offset / 2))).toBeLessThan(0.02);

		// Recording times choose between equal answers without making them certain.
		const timed = await matchRecordings(files(['2026-03-01T10:00:00Z', '2026-03-01T10:00:14Z']));
		expect(byId(timed.sources).get('phone')!.status).toBe('unsure');
	});

	it('does not match silence, or files without sound, to anything', async () => {
		const silent = recording('silent', new Float32Array(RATE * 40));
		const { sources } = await matchRecordings([
			recording('camera', hear(room(60, 30), 0, 60)),
			silent,
			{ ...silent, mediaId: 'video only', features: null }
		]);
		expect(sources.map(({ mediaId, status }) => [mediaId, status])).toEqual([
			['camera', 'matched'],
			['silent', 'unmatched'],
			['video only', 'unmatched']
		]);
	});
});
