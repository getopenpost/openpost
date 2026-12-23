import { describe, expect, it } from 'vitest';
import { MotionMeter, describeMotion, type MotionStep } from './source-motion';
import {
	LOOK_COLUMNS,
	LOOK_ROWS,
	clipIn,
	joinShortParts,
	splitLongParts,
	stillStretches,
	type SourcePart
} from './source-parts';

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
	/** Rows of the picture that move, from the top; the whole picture without it. */
	moves?: [number, number];
}

/** Movement in some rows of an even grey picture. */
function look([from, to]: [number, number] = [0, LOOK_ROWS]) {
	const cells = Array.from({ length: LOOK_COLUMNS * LOOK_ROWS }, (_, cell) =>
		Math.floor(cell / LOOK_COLUMNS)
	);
	return {
		activity: Float32Array.from(cells, (row) => (row >= from && row < to ? 0.3 : 0)),
		picture: new Float32Array(cells.length).fill(0.5)
	};
}

/** One sample per second, starting at `start`. */
function recording(parts: Part[], start = 0) {
	const next = random(11);
	const steps: MotionStep[] = [];
	for (const { seconds, motion, background = 0, moves } of parts)
		for (let second = 0; second < seconds; second++) {
			const at = start + steps.length;
			steps.push({
				start: at,
				end: at + 1,
				motion: motion[0] + (motion[1] - motion[0]) * next(),
				background,
				...look(moves)
			});
		}
	return { steps, end: start + steps.length };
}

function describeParts(parts: Part[], start = 0) {
	const { steps, end } = recording(parts, start);
	return describeMotion(steps, { start, end });
}

function summary(parts: Part[], start = 0) {
	return describeParts(parts, start).parts.map((part) => [part.kind, part.start, part.end]);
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
		const { parts } = describeParts([
			{ seconds: 30, motion: [4, 8] },
			{ seconds: 3, motion: [0.8, 1.2] },
			{ seconds: 30, motion: [4, 8] },
			{ seconds: 1, motion: [0.8, 1.2] },
			{ seconds: 30, motion: [4, 8] }
		]);
		expect(parts).toHaveLength(1);
		expect(parts[0]!.pauses).toEqual([{ start: 30, end: 33 }]);
	});

	it('splits exercise without a rest where another part of the body starts moving', () => {
		const arms: Part = { seconds: 50, motion: EXERCISE, moves: [1, 4] };
		const legs: Part = { seconds: 45, motion: EXERCISE, moves: [5, 9] };
		expect(summary([arms, legs, arms], 200)).toEqual([
			['steady', 200, 250],
			['steady', 250, 295],
			['steady', 295, 345]
		]);
	});

	it('leaves getting into position and walking off out of the usable seconds', () => {
		const reaching: Part = { seconds: 6, motion: EXERCISE, moves: [6, 9] };
		const { parts } = describeParts([
			{ seconds: 10, motion: EMPTY },
			reaching,
			{ seconds: 45, motion: EXERCISE, moves: [0, 5] },
			reaching,
			{ seconds: 10, motion: EMPTY }
		]);
		const takes = parts.filter((part) => part.kind === 'steady');
		const take = takes.find((part) => part.end - part.start >= 45)!;
		// Each look averages a few seconds, so the edges may be off by as much.
		expect(Math.abs(take.settled.start - 16)).toBeLessThanOrEqual(3);
		expect(Math.abs(take.settled.end - 61)).toBeLessThanOrEqual(3);
	});

	it('joins short pieces in a row, but not into a long part beside them', () => {
		const piece = (start: number, end: number, kind: 'steady' | 'still' = 'steady') => ({
			kind,
			start,
			end,
			settled: { start: start + 1, end: end - 1 },
			pauses: [],
			drift: []
		});
		expect(
			joinShortParts(
				[
					piece(0, 50),
					piece(50, 62),
					piece(62, 75),
					piece(75, 90),
					piece(90, 95, 'still'),
					piece(95, 107)
				],
				30
			).map((part) => [part.start, part.end, part.settled.start, part.settled.end])
		).toEqual([
			[0, 50, 1, 49],
			[50, 90, 51, 89],
			[90, 95, 91, 94],
			[95, 107, 96, 106]
		]);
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
			parts: [
				{ kind: 'still', start: 0, end: 4 },
				{ kind: 'large', start: 4, end: 12 }
			]
		});
	});

	it('does not take a change of exposure for someone passing the camera', () => {
		const meter = new MotionMeter(WIDTH, HEIGHT, { start: 0, end: 20 });
		for (let second = 0; second < 20; second++) {
			const light = second < 10 ? 1 : 1.4;
			// A bright window that clips to white, a wall, and someone moving in front of it.
			meter.push(
				second,
				frame((x, y) => {
					if (y < 15) return Math.min(255, 220 * light);
					const moves = x > 40 && x < 56 && y > 25 && y < 45 && second % 2 === 1;
					return (moves ? 40 : 80 + x / 2) * light;
				})
			);
		}
		expect(meter.finish().parts.map((part) => part.kind)).toEqual(['steady']);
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

describe('clips and empty stretches', () => {
	const part = (patch: Partial<SourcePart> = {}): SourcePart => ({
		kind: 'steady',
		start: 100,
		end: 160,
		settled: { start: 104, end: 155 },
		pauses: [],
		drift: driftIn(100, 160, () => 0.1),
		...patch
	});
	function driftIn(start: number, end: number, amount: (time: number) => number) {
		return Array.from({ length: end - start }, (_, offset) => ({
			time: start + offset,
			amount: amount(start + offset)
		}));
	}

	it('takes the clip where the activity is most the same', () => {
		expect(clipIn(part(), 40)).toEqual({ start: 104, end: 144 });
		// She stands ready until 108, and slows down again from 151.
		const drift = driftIn(100, 160, (time) => (time < 108 || time >= 151 ? 0.6 : 0.1));
		expect(clipIn(part({ drift }), 40)).toEqual({ start: 108, end: 148 });
		// Too long to avoid both: the one that takes the least of them.
		expect(clipIn(part({ drift }), 45)).toEqual({ start: 106, end: 151 });
	});

	it('uses the seconds before settling only when the clip needs them', () => {
		expect(clipIn(part(), 53)).toEqual({ start: 102, end: 155 });
		expect(clipIn(part(), 58)).toEqual({ start: 100, end: 158 });
		expect(clipIn(part(), 70)).toEqual({ start: 100, end: 160 });
	});

	it('shows a long part in pieces, so a clip never hides what comes after it', () => {
		const long = part({
			start: 100,
			end: 190,
			settled: { start: 106, end: 180 },
			drift: driftIn(100, 190, () => 0.1)
		});
		const pieces = splitLongParts([long, part({ start: 190, end: 250 })], 40);
		expect(pieces.map(({ start, end, continues }) => [start, end, continues])).toEqual([
			[100, 145, false],
			[145, 190, true],
			[190, 250, false]
		]);
		expect(clipIn(pieces[0]!, 38)).toEqual({ start: 106, end: 144 });
		expect(clipIn(pieces[1]!, 38)).toEqual({ start: 145, end: 183 });
		// Waiting around in an empty room needs no pieces.
		expect(splitLongParts([part({ kind: 'still', start: 0, end: 200 })], 40)).toHaveLength(1);
	});

	it('joins an empty room across a blip but not across someone moving', () => {
		const run = (kind: SourcePart['kind'], start: number, end: number) =>
			part({ kind, start, end, settled: { start, end } });
		expect(
			stillStretches(
				[
					run('still', 0, 10),
					run('large', 10, 11),
					run('still', 11, 20),
					run('steady', 20, 60),
					run('still', 60, 70),
					run('large', 70, 76),
					run('still', 76, 80),
					run('steady', 80, 90)
				],
				8
			)
		).toEqual([
			{ start: 0, end: 20 },
			{ start: 60, end: 70 }
		]);
	});
});
