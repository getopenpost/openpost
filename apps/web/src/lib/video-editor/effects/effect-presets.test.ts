import { describe, expect, it } from 'vitest';
import { resolveColorGradeThumbnailTreatment } from './color-grade-thumbnail';
import { BUILT_IN_EFFECT_PRESETS } from './effect-presets';
import type { ItemEffect } from './types';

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
