import { describe, expect, it } from 'vitest';
import { axisFilter, blurFilter } from './resample-filters';

describe('resample-filters', () => {
	it('keeps exact sum of weights equal to unit across upscaling, downscaling, mirroring, and edge clamping', () => {
		const cases = [
			{ mapping: { size: 1920, origin: 0, step: 1, count: 64 }, unit: 16384, soft: false },
			{ mapping: { size: 4032, origin: 120.3, step: 1.55, count: 96 }, unit: 16384, soft: false },
			{ mapping: { size: 4032, origin: 120.3, step: 2.3, count: 96 }, unit: 32767, soft: false },
			{ mapping: { size: 2016, origin: -5.25, step: 1.8, count: 64 }, unit: 32767, soft: true },
			{ mapping: { size: 64, origin: 63.5, step: -1.1, count: 64 }, unit: 16384, soft: false },
			{ mapping: { size: 32, origin: -20, step: 2.5, count: 40 }, unit: 16384, soft: false }
		];
		for (const { mapping, unit, soft } of cases) {
			const { taps, starts, weights } = axisFilter(mapping, unit, soft);
			expect(starts.length).toBe(mapping.count);
			expect(weights.length).toBe(mapping.count * taps);
			for (let i = 0; i < mapping.count; i++) {
				expect(starts[i]!).toBeGreaterThanOrEqual(0);
				expect(starts[i]! + taps).toBeLessThanOrEqual(Math.max(mapping.size, taps));
				let sum = 0;
				for (let t = 0; t < taps; t++) sum += weights[i * taps + t]!;
				expect(sum).toBe(unit);
			}
		}
	});

	it('produces normalized symmetric blur weights within 16 taps', () => {
		const unit = 32767;
		const { taps, starts, weights } = blurFilter(
			{ size: 480, origin: 0, step: 0.5, count: 48 },
			unit,
			{ deviation: 3.2, reach: 10 },
			2
		);
		expect(taps).toBe(16);
		for (let i = 0; i < 48; i++) {
			expect(starts[i]!).toBeGreaterThanOrEqual(0);
			let sum = 0;
			for (let t = 0; t < taps; t++) sum += weights[i * taps + t]!;
			expect(sum).toBe(unit);
		}
	});
});
