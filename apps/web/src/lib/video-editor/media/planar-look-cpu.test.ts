import { describe, expect, it } from 'vitest';
import { serializeCurveChannelPoints } from '#lib/editor-color-grade/curves.ts';
import { encodeLutData } from '../effects/gpu/lut';
import { evaluateCpuLookCube } from './planar-look-cpu';

describe('planar-look-cpu', () => {
	it('preserves identity on an empty chain and rejects unknown or time-varying effects', () => {
		const cube = evaluateCpuLookCube([], 4);
		expect(cube).not.toBeNull();
		expect(cube!.length).toBe(4 * 4 * 4 * 4);
		// Corner (r=0,g=0,b=0) -> (0,0,0,255); corner (r=3,g=3,b=3) -> (255,255,255,255).
		expect([...cube!.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
		expect([...cube!.subarray(cube!.length - 4)]).toEqual([255, 255, 255, 255]);

		expect(evaluateCpuLookCube([{ effectId: 'gpu-vignette', params: {} }], 4)).toBeNull();
		expect(
			evaluateCpuLookCube([{ effectId: 'gpu-hue-shift', params: { shift: 0.2, flow: 1 } }], 4)
		).toBeNull();
	});

	it('evaluates stacked per-pixel grading chains (wheels, exposure, curves, lut) accurately', () => {
		const size = 2;
		const lutBytes = new Uint8Array([
			0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255,
			255, 0, 255, 255, 255, 255, 255, 255, 255
		]);
		const curves = {
			masterPoints: serializeCurveChannelPoints([
				{ x: 0, y: 0.05 },
				{ x: 0.5, y: 0.55 },
				{ x: 1, y: 0.95 }
			])
		};
		const cube = evaluateCpuLookCube(
			[
				{ effectId: 'gpu-brightness', params: { amount: 0.1 } },
				{ effectId: 'gpu-contrast', params: { amount: 1.2 } },
				{ effectId: 'gpu-exposure', params: { exposure: 0.2, offset: 0, gamma: 1.05 } },
				{ effectId: 'gpu-saturation', params: { amount: 1.3 } },
				{ effectId: 'gpu-temperature', params: { temperature: 0.2, tint: -0.1 } },
				{ effectId: 'gpu-vibrance', params: { amount: 0.25 } },
				{ effectId: 'gpu-color-wheels', params: { contrast: 1.1, shadows: 10, hue: 52 } },
				{ effectId: 'gpu-curves', params: curves },
				{
					effectId: 'gpu-lut',
					params: { lutSize: size, lutData: encodeLutData(lutBytes), intensity: 0.5 }
				}
			],
			10
		);
		expect(cube).not.toBeNull();
		// Black corner lifted by brightness + curves + shadows.
		expect(cube![0]!).toBeGreaterThan(25);
		expect(cube![3]).toBe(255);
		// White corner compressed slightly by curves endpoint y=0.95.
		const last = cube!.length - 4;
		expect(cube![last]!).toBeLessThan(255);
		expect(cube![last]!).toBeGreaterThan(220);
	});

	it('matches exact inversion and hue rotation math', () => {
		const inv = evaluateCpuLookCube([{ effectId: 'gpu-invert', params: {} }], 2)!;
		expect([...inv.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
		expect([...inv.subarray(inv.length - 4)]).toEqual([0, 0, 0, 255]);

		// Shifting pure red (index 1 in 2x2x2 cube) by +1/3 turns it to pure green.
		const shifted = evaluateCpuLookCube(
			[{ effectId: 'gpu-hue-shift', params: { shift: 1 / 3, span: 1, flow: 0 } }],
			2
		)!;
		expect([...shifted.subarray(4, 8)]).toEqual([0, 255, 0, 255]);
	});
});
