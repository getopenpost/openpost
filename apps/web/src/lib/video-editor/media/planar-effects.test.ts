import { describe, expect, it } from 'vitest';
import { serializeCurveChannelPoints } from '#lib/editor-color-grade/curves.ts';
import { encodeLutData } from '../effects/gpu/lut.ts';
import { GPU_EFFECT_CATALOG } from '../effects/gpu/registry.ts';
import type { GpuParamValues } from '../effects/gpu/types.ts';
import type { ItemEffect } from '../effects/types.ts';
import { planarEffects } from './planar-effects.ts';

const effect = (effectId: string, params: GpuParamValues = {}, enabled = true): ItemEffect => ({
	id: effectId,
	type: 'gpu',
	effectId,
	enabled,
	params
});
const named = (effects: ItemEffect[]): object | null => {
	const planned = planarEffects(effects);
	return (
		planned && {
			first: planned.first?.effects.map(({ effectId }) => effectId),
			blur: planned.blur !== null,
			look: planned.look?.effects.map(({ effectId }) => effectId)
		}
	);
};

/** A LUT that turns every colour black or white. */
function thresholdLut(): GpuParamValues {
	const size = 9;
	const values = Uint8Array.from({ length: size ** 3 * 4 }, (_, at) =>
		at % 4 === 3 || Math.floor(at / 4) % size >= 4 ? 255 : 0
	);
	return { lutSize: size, lutData: encodeLutData(values), intensity: 1 };
}

describe('planarEffects', () => {
	it('takes the colour effects as one look and leaves disabled ones out', () => {
		const colours = [effect('gpu-exposure', { exposure: 0.2 }), effect('gpu-saturation')];
		expect(named([...colours, effect('gpu-glow', {}, false)])).toEqual({
			blur: false,
			look: ['gpu-exposure', 'gpu-saturation']
		});
		expect(named([effect('gpu-glow', {}, false)])).toEqual({ blur: false });
	});

	it('keeps the order of colour effects around a blur', () => {
		const blur = effect('gpu-gaussian-blur', { radius: 28, samples: 16 });
		expect(named([effect('gpu-invert'), blur, effect('gpu-contrast')])).toEqual({
			first: ['gpu-invert'],
			blur: true,
			look: ['gpu-contrast']
		});
		expect(named([blur, blur])).toBeNull();
	});

	it('has the measures of the blur in pixels', () => {
		// The shader weighs sample n of 16 with a deviation of 28 / 3 samples, 28 / 16 pixels apart.
		const { blur } = planarEffects([effect('gpu-gaussian-blur', { radius: 28, samples: 16 })])!;
		expect(blur!.deviation).toBeCloseTo((28 / 3) * (28 / 16));
		expect(blur!.reach).toBe(28);
		expect(named([effect('gpu-gaussian-blur', { radius: 0.4 })])).toEqual({ blur: false });
		expect(named([effect('gpu-gaussian-blur', { radius: 50, samples: 5 })])).toBeNull();
	});

	it('leaves everything to the GPU that depends on the place, the time or other pixels', () => {
		const others = GPU_EFFECT_CATALOG.filter(
			({ id, perPixel }) => !perPixel && id !== 'gpu-gaussian-blur'
		);
		expect(others.length).toBeGreaterThan(20);
		for (const { id } of others) expect(planarEffects([effect(id)]), id).toBeNull();
	});

	it.each<[string, ItemEffect[]]>([
		['hard edges', [effect('gpu-threshold')]],
		['a mask by colour', [effect('gpu-secondary-qualifier')]],
		['a hue that moves', [effect('gpu-hue-shift', { flow: 0.5, span: 1 })]],
		['a hue with a seam', [effect('gpu-hue-shift', { flow: 0, span: 0.5 })]],
		['strong contrast', [effect('gpu-contrast', { amount: 3 })]],
		[
			'contrast on contrast',
			[effect('gpu-contrast', { amount: 2 }), effect('gpu-contrast', { amount: 2 })]
		],
		['much exposure', [effect('gpu-exposure', { exposure: 3 })]],
		['close levels', [effect('gpu-levels', { inputBlack: 0.45, inputWhite: 0.55 })]],
		['a wheel turned far', [effect('gpu-color-wheels', { gain: 16, gamma: 0.1 })]],
		['a LUT with a step', [effect('gpu-lut', thresholdLut())]],
		[
			'a curve with a step',
			[
				effect('gpu-curves', {
					masterPoints: serializeCurveChannelPoints([
						{ x: 0, y: 0 },
						{ x: 0.48, y: 0 },
						{ x: 0.52, y: 1 },
						{ x: 1, y: 1 }
					])
				})
			]
		]
	])('leaves %s to the GPU', (_, effects) => {
		expect(planarEffects(effects)).toBeNull();
	});
});
