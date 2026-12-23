import { describe, expect, it } from 'vitest';
import { KernelMemory } from './kernel-memory.ts';

describe('memory for planes', () => {
	it('stays small while a part that is read grows with every frame of a zoom', () => {
		const memory = new KernelMemory();
		const picture = memory.take(1_000_000);
		let part = 0;
		let filter = 0;
		for (let frame = 0; frame < 180; frame++) {
			memory.give(part);
			part = memory.take(1_000_000 + frame * 10_000);
			memory.give(filter);
			filter = memory.take(4000);
		}
		expect(picture).toBeGreaterThan(0);
		// The picture and at most a few of the largest part, 2.8 MB.
		expect(memory.bytes.length).toBeLessThan(12_000_000);
	});

	it('never gives the same memory twice', () => {
		const memory = new KernelMemory();
		const held = new Map<number, { size: number; mark: number }>();
		let seed = 1;
		const random = (limit: number): number => {
			seed = (seed * 48271) % 2147483647;
			return seed % limit;
		};
		for (let turn = 0; turn < 3000; turn++) {
			if (held.size > 12) {
				const [address, { size, mark }] = [...held][random(held.size)]!;
				expect(memory.bytes.subarray(address, address + size).every((b) => b === mark)).toBe(true);
				memory.give(address);
				held.delete(address);
			}
			const size = 1 + random(5000);
			const address = memory.take(size);
			const mark = turn % 251;
			memory.bytes.fill(mark, address, address + size);
			held.set(address, { size, mark });
		}
	});
});
