import { describe, expect, it } from 'vitest';
import { blendPicturePatch, createPicturePatch, type PlanarPicture } from './planar-picture';

const WIDTH = 8;
const HEIGHT = 6;

function rgba(paint: (x: number, y: number) => [number, number, number, number]) {
	const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) pixels.set(paint(x, y), (y * WIDTH + x) * 4);
	return pixels;
}

function picture(format: PlanarPicture['format'], luma: number, u: number, v: number) {
	const data = new Uint8Array((WIDTH * HEIGHT * 3) / 2).fill(luma, 0, WIDTH * HEIGHT);
	for (let index = 0; index < (WIDTH * HEIGHT) / 4; index++) {
		if (format === 'NV12') data.set([u, v], WIDTH * HEIGHT + index * 2);
		else {
			data[WIDTH * HEIGHT + index] = u;
			data[(WIDTH * HEIGHT * 5) / 4 + index] = v;
		}
	}
	return { format, width: WIDTH, height: HEIGHT, data };
}

function valueAt({ format, data }: PlanarPicture, x: number, y: number): number[] {
	const chroma = (y >> 1) * (WIDTH / 2) + (x >> 1);
	const start = WIDTH * HEIGHT;
	return format === 'NV12'
		? [data[y * WIDTH + x]!, data[start + chroma * 2]!, data[start + chroma * 2 + 1]!]
		: [data[y * WIDTH + x]!, data[start + chroma]!, data[start * 1.25 + chroma]!];
}

const area = { x: 0, y: 0, width: WIDTH, height: HEIGHT };

describe('planar pictures', () => {
	// The 8-bit studio values that BT.709 assigns to these colours.
	it.each([
		['white', [255, 255, 255], [235, 128, 128]],
		['black', [0, 0, 0], [16, 128, 128]],
		['red', [255, 0, 0], [63, 102, 240]],
		['green', [0, 255, 0], [173, 42, 26]],
		['blue', [0, 0, 255], [32, 240, 118]]
	] as const)('stores %s with the BT.709 values of ordinary video', (_name, color, expected) => {
		for (const format of ['I420', 'NV12'] as const) {
			const target = picture(format, 90, 100, 150);
			blendPicturePatch(
				target,
				createPicturePatch(
					rgba(() => [...color, 255]),
					area
				)!
			);
			const actual = valueAt(target, 5, 3);
			actual.forEach((value, index) =>
				expect(Math.abs(value - expected[index]!)).toBeLessThanOrEqual(1)
			);
		}
	});

	it('mixes a half-transparent cover and leaves everything beside it alone', () => {
		const target = picture('I420', 100, 110, 140);
		const before = target.data.slice();
		const pixels = rgba((x, y) =>
			x >= 3 && x < 6 && y === 3 ? [255, 255, 255, 128] : [0, 0, 0, 0]
		);
		const patch = createPicturePatch(pixels, area)!;
		expect(patch).toMatchObject({ x: 2, y: 2, width: 4, height: 2 });
		blendPicturePatch(target, patch);

		// Halfway from 100 to white's 235.
		expect(valueAt(target, 3, 3)[0]).toBe(168);
		expect(valueAt(target, 5, 3)[0]).toBe(168);
		expect(valueAt(target, 2, 3)[0]).toBe(100);
		// Two of the four pixels under this chroma sample are half covered, so a quarter of the way.
		expect(valueAt(target, 4, 3).slice(1)).toEqual([115, 137]);
		const changed = [...target.data].flatMap((value, index) =>
			value === before[index] ? [] : [index]
		);
		expect(changed).toEqual([
			3 * WIDTH + 3,
			3 * WIDTH + 4,
			3 * WIDTH + 5,
			WIDTH * HEIGHT + 5,
			WIDTH * HEIGHT + 6,
			WIDTH * HEIGHT * 1.25 + 5,
			WIDTH * HEIGHT * 1.25 + 6
		]);
	});

	it('has no patch for a cover that does not show', () => {
		expect(
			createPicturePatch(
				rgba(() => [255, 0, 0, 0]),
				area
			)
		).toBeNull();
	});
});
