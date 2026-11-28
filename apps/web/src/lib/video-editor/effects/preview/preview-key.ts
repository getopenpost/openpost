import type { EffectTemplate } from '../../timeline/effect-drop';

export function previewKey(effects: readonly EffectTemplate[]): string {
	return JSON.stringify(
		effects.map((effect) => [effect.effectId, effect.enabled !== false, effect.params ?? null])
	);
}
