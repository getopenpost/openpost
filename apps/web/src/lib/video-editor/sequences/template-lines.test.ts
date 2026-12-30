import { describe, expect, it } from 'vitest';
import { templateLine, type TemplateLine } from './template-lines';

const base: TemplateLine = {
	from: { x: 100, y: 200, width: 100, height: 80 },
	to: { x: 500, y: 200, width: 100, height: 80 },
	via: [],
	bend: 0,
	curved: false,
	strokeWidth: 4,
	gap: 10
};

/** Points of a path in pixels of the block. */
function pixels(shape: ReturnType<typeof templateLine>, vertices = shape.line) {
	return vertices.map(({ position }) => [
		Math.round(shape.x - shape.width / 2 + position[0] * shape.width),
		Math.round(shape.y - shape.height / 2 + position[1] * shape.height)
	]);
}

describe('templateLine', () => {
	it('runs from edge to edge of the layers it connects, with room on both sides', () => {
		expect(pixels(templateLine(base))).toEqual([
			[160, 200],
			[440, 200]
		]);
	});

	it('leaves a box through the side that faces the other one, and a circle at its rim', () => {
		const below = { x: 100, y: 600, width: 100, height: 100, round: true };
		expect(pixels(templateLine({ ...base, to: below }))).toEqual([
			[100, 250],
			[100, 540]
		]);
		const diagonal = templateLine({
			...base,
			from: { x: 0, y: 0, width: 100, height: 100, round: true },
			to: { x: 400, y: 300 },
			gap: 0
		});
		expect(pixels(diagonal)[0]).toEqual([40, 30]);
	});

	it('puts the arrow tip where the line would end and tucks the line under it', () => {
		const shape = templateLine({ ...base, arrow: 'end' });
		const [head] = shape.heads;
		expect(pixels(shape, head!.vertices)[0]).toEqual([440, 200]);
		const [, [end]] = pixels(shape) as [number[], [number, number]];
		expect(end).toBeLessThan(440);
		expect(end).toBeGreaterThan(pixels(shape, head!.vertices)[1]![0]!);
		expect(templateLine({ ...base, arrow: 'both' }).heads.map((each) => each.at)).toEqual([
			'start',
			'end'
		]);
	});

	it('bows a line by a share of its length and turns the arrow with it', () => {
		const shape = templateLine({
			...base,
			from: { x: 0, y: 100 },
			to: { x: 300, y: 100 },
			bend: 0.2,
			arrow: 'end'
		});
		const [start, end] = shape.line;
		// The middle of a cubic curve weighs its points 1, 3, 3 and 1.
		const y =
			(start!.position[1] +
				3 * (start!.position[1] + start!.outHandle[1]) +
				3 * (end!.position[1] + end!.inHandle[1]) +
				end!.position[1]) /
			8;
		const apex = shape.y - shape.height / 2 + y * shape.height;
		expect(apex).toBeGreaterThan(100 - 0.2 * 300 - 6);
		expect(apex).toBeLessThan(100 - 0.2 * 300 + 12);
		const [tip, left, right] = pixels(shape, shape.heads[0]!.vertices);
		// Coming down from above, the head points down to the right.
		expect((left![1]! + right![1]!) / 2).toBeLessThan(tip![1]!);
		expect((left![0]! + right![0]!) / 2).toBeLessThan(tip![0]!);
	});

	it('keeps everything it draws inside its box', () => {
		const shape = templateLine({
			...base,
			via: [
				{ x: 250, y: 50 },
				{ x: 350, y: 350 }
			],
			curved: true,
			arrow: 'both'
		});
		for (const { position } of [...shape.line, ...shape.heads.flatMap((head) => head.vertices)])
			for (const share of position) {
				expect(share).toBeGreaterThan(0);
				expect(share).toBeLessThan(1);
			}
	});
});
