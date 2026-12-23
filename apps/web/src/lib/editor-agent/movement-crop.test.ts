import { describe, expect, it } from 'vitest';
import { FULL_PICTURE, movementCrop, widenToAspect } from './movement-crop';

const WIDTH = 96;
const HEIGHT = 54;

interface Block {
	x: number;
	y: number;
	width: number;
	height: number;
	grey: number;
}

/** A grey room with a light window on the right half, drawn at one exposure. */
function room(blocks: Block[], { exposure = 1, daylight = 0 } = {}): Uint8Array {
	return Uint8Array.from({ length: WIDTH * HEIGHT }, (_, pixel) => {
		const x = pixel % WIDTH;
		const y = Math.floor(pixel / WIDTH);
		const inside = blocks.findLast(
			(block) =>
				x >= block.x && x < block.x + block.width && y >= block.y && y < block.y + block.height
		);
		const wall = x >= 60 && y < 25 ? 150 + daylight : 120;
		return Math.min(254, (inside?.grey ?? wall) * exposure);
	});
}

/** Someone 12 pixels wide who reaches from column 26 to 47 and row 10 to 49. */
const person = (x: number): Block => ({ x, y: 10, width: 12, height: 40, grey: 20 });

function edges({ x, y, width, height }: typeof FULL_PICTURE) {
	return {
		left: x * WIDTH,
		right: (x + width) * WIDTH,
		top: y * HEIGHT,
		bottom: (y + height) * HEIGHT
	};
}

describe('movement crop', () => {
	it('holds everything someone does and leaves the rest of the room out', () => {
		const { left, right, top, bottom } = edges(
			movementCrop([room([person(26)]), room([person(36)]), room([person(30)])], WIDTH, HEIGHT)
		);
		expect(left).toBeLessThanOrEqual(26);
		expect(left).toBeGreaterThan(18);
		expect(right).toBeGreaterThanOrEqual(48);
		expect(right).toBeLessThan(56);
		expect(top).toBeLessThanOrEqual(10);
		expect(bottom).toBeGreaterThanOrEqual(50);
	});

	it('ignores the camera exposure and daylight on a wall', () => {
		const calm = movementCrop([room([person(26)]), room([person(36)])], WIDTH, HEIGHT);
		const cloudy = movementCrop(
			[room([person(26)]), room([person(36)], { exposure: 1.2, daylight: 35 })],
			WIDTH,
			HEIGHT
		);
		expect(cloudy).toEqual(calm);
	});

	it('shows the whole picture when nothing moves or everything does', () => {
		const still = room([person(26)]);
		expect(movementCrop([still, still], WIDTH, HEIGHT)).toEqual(FULL_PICTURE);
		expect(movementCrop([still], WIDTH, HEIGHT)).toEqual(FULL_PICTURE);
		const stripes = (offset: number) =>
			Uint8Array.from({ length: WIDTH * HEIGHT }, (_, pixel) =>
				((pixel % WIDTH) + offset) % 16 < 8 ? 40 : 200
			);
		const everything = movementCrop([stripes(0), stripes(8)], WIDTH, HEIGHT);
		expect(everything.width * everything.height).toBeGreaterThan(0.98);
	});

	it('widens a narrow crop inside the picture', () => {
		const narrow = { x: 0.05, y: 0, width: 0.2, height: 1 };
		const wide = widenToAspect(narrow, 0.8, 16 / 9);
		expect(wide.x).toBe(0);
		expect((wide.width / wide.height) * (16 / 9)).toBeCloseTo(0.8);
		expect(widenToAspect(FULL_PICTURE, 0.8, 9 / 16)).toEqual(FULL_PICTURE);
	});
});
