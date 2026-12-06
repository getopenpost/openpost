import { describe, expect, it } from 'vitest';
import type { ItemEffect } from './types';
import {
	applyColorGradePresetToStack,
	autoBalanceFromFrame,
	lookWhiteBalanceInPrimaries,
	replaceColorGradeInStack,
	snapshotColorGrade,
	whiteBalanceFromPick,
	withoutColorGradeEffects
} from './color-grade';
import { resolveColorGradeThumbnailTreatment } from './color-grade-thumbnail';
import { BUILT_IN_EFFECT_PRESETS } from './effect-presets';

function grade(id: string, effectId = 'gpu-color-wheels'): ItemEffect {
	return { id, type: 'gpu', effectId, enabled: true, params: { lift: 0.2 } };
}

describe('color grade stacks', () => {
	it('replaces color effects in place and preserves non-grade effects', () => {
		const current: ItemEffect[] = [
			grade('keep', 'gpu-vignette'),
			grade('old-wheels'),
			{
				id: 'blur',
				type: 'gpu',
				effectId: 'gpu-gaussian-blur',
				params: {},
				enabled: true
			},
			grade('old-curves', 'gpu-curves')
		];
		let id = 0;
		const next = replaceColorGradeInStack(
			current,
			[
				{ effectId: 'gpu-color-wheels', params: { gain: 1.4 }, enabled: true },
				{
					effectId: 'gpu-curves',
					params: { masterShadowY: 0.1 },
					enabled: false
				}
			],
			() => `new-${++id}`
		);

		expect(next.map((effect) => effect.id)).toEqual(['keep', 'new-1', 'new-2', 'blur']);
		expect(snapshotColorGrade(next)).toEqual([
			{ effectId: 'gpu-color-wheels', params: { gain: 1.4 }, enabled: true },
			{
				effectId: 'gpu-curves',
				params: { masterShadowY: 0.1 },
				enabled: false
			}
		]);
		expect(withoutColorGradeEffects(next).map((effect) => effect.id)).toEqual(['keep', 'blur']);
	});

	it('applies a saved grade preset FreeCut-style: strips grade, appends fresh enabled entries', () => {
		const current: ItemEffect[] = [
			grade('keep', 'gpu-vignette'),
			grade('old-wheels'),
			{
				id: 'blur',
				type: 'gpu',
				effectId: 'gpu-gaussian-blur',
				params: {},
				enabled: true
			},
			grade('old-curves', 'gpu-curves')
		];
		let id = 0;
		const next = applyColorGradePresetToStack(
			current,
			[
				{ effectId: 'gpu-color-wheels', params: { gain: 1.4 }, enabled: false },
				{ effectId: 'gpu-gaussian-blur', params: {}, enabled: true },
				{ effectId: 'gpu-no-such-effect', params: {}, enabled: true }
			],
			() => `preset-${++id}`
		);

		// Non-grade effects keep their order; old grade entries are gone; the
		// preset grade is appended with fresh ids and forced enabled.
		expect(next.map((effect) => effect.id)).toEqual(['keep', 'blur', 'preset-1']);
		const applied = next[2];
		expect(applied?.type).toBe('gpu');
		if (applied?.type !== 'gpu') throw new Error('expected applied gpu effect');
		expect(applied.effectId).toBe('gpu-color-wheels');
		expect(applied.params).toEqual({ gain: 1.4 });
		expect(applied.enabled).toBe(true);
	});
});

describe('color grade pickers', () => {
	it('corrects warm and green samples in the opposite direction', () => {
		expect(whiteBalanceFromPick({ r: 0.6, g: 0.5, b: 0.4 }, 0, 0)).toEqual({
			temperature: -100,
			tint: 0
		});
		expect(whiteBalanceFromPick({ r: 0.5, g: 0.6, b: 0.5 }, 0, 0)).toEqual({
			temperature: 0,
			tint: 66.6667
		});
	});

	it('uses frame percentiles for levels and the mean for white balance', () => {
		const data = new Uint8ClampedArray([
			3, 3, 3, 255, 128, 128, 128, 255, 250, 250, 250, 255, 0, 0, 0, 0
		]);
		const result = autoBalanceFromFrame(
			{ data, width: 3, height: 1 },
			{
				lift: 0,
				gain: 1,
				temperature: 0,
				tint: 0
			}
		);
		expect(result.lift).toBeCloseTo(-3 / 255, 4);
		expect(result.gain).toBeCloseTo(1 / ((250 - 3) / 255), 4);
		expect(result.temperature).toBe(0);
		expect(result.tint).toBe(0);
	});
});

it('puts a look white balance on the Primaries wheels instead of a second Temperature effect', () => {
	const effects = lookWhiteBalanceInPrimaries(
		[
			{ effectId: 'gpu-vibrance', params: { amount: 0.08 }, enabled: true },
			{ effectId: 'gpu-temperature', params: { temperature: 0.18, tint: 0.04 }, enabled: true }
		],
		{ lift: 0, gamma: 1, gain: 1, temperature: 0, tint: 0 }
	);
	expect(effects.map((effect) => effect.effectId)).toEqual(['gpu-vibrance', 'gpu-color-wheels']);
	expect(effects[1]?.params).toMatchObject({ temperature: 18, tint: 4, gain: 1 });
});

describe('color presets', () => {
	function presetTreatment(id: string) {
		const preset = BUILT_IN_EFFECT_PRESETS.find((entry) => entry.id === id);
		if (!preset) throw new Error(`missing preset ${id}`);
		const effects: ItemEffect[] = preset.effects.map((template, index) => ({
			type: 'gpu',
			id: `${id}-${index}`,
			enabled: true,
			effectId: template.effectId,
			params: { ...template.params }
		}));
		return resolveColorGradeThumbnailTreatment(effects);
	}

	describe('built-in temperature looks', () => {
		it('cools with a blue cast and keeps every hue in place', () => {
			const cold = presetTreatment('cold');
			expect(cold.filter).not.toMatch(/hue-rotate|sepia/);
			expect(cold.overlayBackground).toMatch(/hsla\(210,/);
		});

		it('warms with an orange cast and keeps every hue in place', () => {
			const warm = presetTreatment('warm');
			expect(warm.filter).not.toMatch(/hue-rotate|sepia/);
			expect(warm.overlayBackground).toMatch(/hsla\(34,/);
		});
	});
});
