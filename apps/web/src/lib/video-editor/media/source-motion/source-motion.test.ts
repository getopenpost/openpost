import { describe, expect, it } from 'vitest';
import { MotionMeter, describeMotion, type MotionStep } from './source-motion';

/** Repeatable values between 0 and 1, so a threshold change cannot pass or fail by luck. */
function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
}

interface Part {
	seconds: number;
	/** Lowest and highest percent of changed pixels. */
	motion: [number, number];
	/** Changed pixels away from the subject; a fixed camera has none. */
	background?: number;
}

/** One sample per second, starting at `start`. */
function recording(parts: Part[], start = 0) {
	const next = random(11);
	const steps: MotionStep[] = [];
	for (const { seconds, motion, background = 0 } of parts)
		for (let second = 0; second < seconds; second++) {
			const at = start + steps.length;
			steps.push({
				start: at,
				end: at + 1,
				motion: motion[0] + (motion[1] - motion[0]) * next(),
				background
			});
		}
	return { steps, end: start + steps.length };
}

function describeParts(parts: Part[], start = 0) {
	const { steps, end } = recording(parts, start);
	return describeMotion(steps, { start, end });
}

function summary(parts: Part[], start = 0) {
	return describeParts(parts, start).ranges.map((range) => [range.kind, range.start, range.end]);
}

const EMPTY: [number, number] = [0, 0.3];
const EXERCISE: [number, number] = [2.5, 8];
const WALK_PAST: [number, number] = [26, 60];

describe('describing the motion of a source', () => {
	it('separates an empty room, exercise and someone walking past the camera', () => {
		const parts: Part[] = [
			{ seconds: 40, motion: EMPTY },
			{ seconds: 50, motion: EXERCISE },
			{ seconds: 20, motion: EMPTY },
			{ seconds: 6, motion: WALK_PAST },
			{ seconds: 30, motion: EXERCISE }
		];
		expect(summary(parts, 100)).toEqual([
			['still', 100, 140],
			['steady', 140, 190],
			['still', 190, 210],
			['large', 210, 216],
			['steady', 216, 246]
		]);
		const exercise = describeParts(parts, 100).ranges[1]!;
		expect(exercise.motionPercent).toBeGreaterThan(4);
		expect(exercise.motionPercent).toBeLessThan(6.5);
	});

	it('ignores blips and short gaps but keeps a hard cut', () => {
		expect(
			summary([
				{ seconds: 20, motion: EMPTY },
				{ seconds: 1, motion: [6, 6] },
				{ seconds: 20, motion: EMPTY },
				{ seconds: 15, motion: EXERCISE },
				{ seconds: 2, motion: EMPTY },
				{ seconds: 15, motion: EXERCISE },
				{ seconds: 20, motion: EMPTY },
				{ seconds: 1, motion: [80, 80] },
				{ seconds: 20, motion: EMPTY }
			])
		).toEqual([
			['still', 0, 41],
			['steady', 41, 73],
			['still', 73, 93],
			['large', 93, 94],
			['still', 94, 114]
		]);
	});

	it('does not join lone spikes or an edge sample into a range of their own', () => {
		expect(
			summary([
				{ seconds: 20, motion: EXERCISE },
				{ seconds: 20, motion: EMPTY },
				{ seconds: 1, motion: [16, 16] },
				{ seconds: 2, motion: EMPTY },
				{ seconds: 1, motion: [16, 16] },
				{ seconds: 20, motion: EMPTY },
				{ seconds: 4, motion: WALK_PAST },
				{ seconds: 1, motion: [2, 2] },
				{ seconds: 2, motion: EMPTY },
				{ seconds: 1, motion: [2, 2] }
			])
		).toEqual([
			['steady', 0, 20],
			['still', 20, 64],
			['large', 64, 68],
			['still', 68, 72]
		]);
	});

	it('reports how large a change is, not the short calm inside it', () => {
		const { ranges } = describeParts([
			{ seconds: 20, motion: EMPTY },
			{ seconds: 1, motion: [40, 40] },
			{ seconds: 2, motion: EMPTY },
			{ seconds: 1, motion: [40, 40] },
			{ seconds: 20, motion: EMPTY }
		]);
		expect(ranges[1]).toEqual({ kind: 'large', start: 20, end: 24, motionPercent: 40 });
	});

	it('reads a talking head as steady, also when the range holds nothing else', () => {
		expect(summary([{ seconds: 60, motion: [0.6, 3] }])).toEqual([['steady', 0, 60]]);
		expect(
			summary([
				{ seconds: 10, motion: EMPTY },
				{ seconds: 60, motion: [0.6, 3] },
				{ seconds: 10, motion: EMPTY }
			])
		).toEqual([
			['still', 0, 10],
			['steady', 10, 70],
			['still', 70, 80]
		]);
	});

	it('raises the still limit for noise across the picture, not for constant movement', () => {
		const noise: Part = { seconds: 40, motion: [3.6, 4.4], background: 3.2 };
		expect(summary([noise, { seconds: 30, motion: [9, 14], background: 3.2 }, noise])).toEqual([
			['still', 0, 40],
			['steady', 40, 70],
			['still', 70, 110]
		]);
		// The same numbers under a quiet background come from the subject.
		expect(summary([{ seconds: 40, motion: [3.6, 4.4] }])).toEqual([['steady', 0, 40]]);
	});

	it('does not call close-up exercise large when most of it changes that much', () => {
		expect(
			summary([
				{ seconds: 20, motion: EMPTY },
				{ seconds: 40, motion: [11, 19] },
				{ seconds: 20, motion: EMPTY },
				{ seconds: 5, motion: [60, 90] },
				{ seconds: 20, motion: EMPTY }
			]).map(([kind]) => kind)
		).toEqual(['still', 'steady', 'still', 'large', 'still']);
	});

	it('finds calm moments inside exercise', () => {
		const { ranges, pauses } = describeParts([
			{ seconds: 30, motion: [4, 8] },
			{ seconds: 3, motion: [0.8, 1.2] },
			{ seconds: 30, motion: [4, 8] },
			{ seconds: 1, motion: [0.8, 1.2] },
			{ seconds: 30, motion: [4, 8] }
		]);
		expect(ranges).toHaveLength(1);
		expect(pauses).toEqual([{ start: 30, end: 33 }]);
	});

	it('bounds the levels, and a narrower range gives finer ones', () => {
		const hour = describeParts([
			{ seconds: 1800, motion: [0, 0] },
			{ seconds: 1800, motion: [5, 5] }
		]);
		expect(hour.levels.windowSeconds).toBe(30);
		expect(hour.levels.percent).toEqual([
			...Array.from({ length: 60 }, () => 0),
			...Array.from({ length: 60 }, () => 5)
		]);
		const minute = describeParts([{ seconds: 60, motion: [5, 5] }], 1800);
		expect(minute.levels.windowSeconds).toBe(1);
		expect(minute.levels.percent).toHaveLength(60);
	});
});

describe('comparing frames', () => {
	const WIDTH = 96;
	const HEIGHT = 54;

	function frame(grey: (x: number, y: number) => number): Uint8ClampedArray {
		const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
		for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++)
			data.fill(grey(pixel % WIDTH, Math.floor(pixel / WIDTH)), pixel * 4, pixel * 4 + 4);
		return data;
	}

	it('counts the pixels that change clearly and extends the last sample to the end', () => {
		const meter = new MotionMeter(WIDTH, HEIGHT, { start: 0, end: 12 });
		// Changes of 10 are noise; a quarter of the picture then changes by 60.
		for (let second = 0; second < 5; second++)
			meter.push(
				second,
				frame(() => 100 + (second % 2) * 10)
			);
		for (let second = 5; second < 10; second++)
			meter.push(
				second,
				frame((x) => (x < WIDTH / 4 ? 100 + (second % 2) * 60 : 100))
			);
		expect(meter.finish()).toMatchObject({
			sampleSeconds: 1,
			ranges: [
				{ kind: 'still', start: 0, end: 4, motionPercent: 0 },
				{ kind: 'large', start: 4, end: 12, motionPercent: 25 }
			]
		});
	});

	it('needs two frames', () => {
		const meter = new MotionMeter(WIDTH, HEIGHT, { start: 0, end: 1 });
		meter.push(
			0,
			frame(() => 100)
		);
		expect(() => meter.finish()).toThrow('too few video frames');
	});
});
