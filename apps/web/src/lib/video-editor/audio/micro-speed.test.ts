import { describe, expect, it } from 'vitest';
import { MicroSpeed } from './micro-speed';

const RATE = 48_000;

describe('MicroSpeed', () => {
	it('plays a high tone 100 ppm faster without wavering, whatever the chunk size', () => {
		const speed = 1 + 100e-6;
		const input = Float32Array.from({ length: RATE * 3 }, (_, index) =>
			Math.sin((2 * Math.PI * 10_000 * index) / RATE)
		);
		const player = new MicroSpeed(speed);
		const output: number[] = [];
		for (let from = 0; from < input.length; from += 7001)
			output.push(...player.process(input.slice(from, from + 7001), from + 7001 >= input.length));
		expect(output.length).toBe(Math.ceil(input.length / speed));
		let worst = 0;
		for (let index = 100; index < output.length - 100; index++)
			worst = Math.max(
				worst,
				Math.abs(output[index]! - Math.sin((2 * Math.PI * 10_000 * speed * index) / RATE))
			);
		expect(worst).toBeLessThan(0.003);
	});
});
