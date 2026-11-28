/**
 * Frozen conversion of the retired CSS-filter effects to GPU effects.
 *
 * Project migration 12 and the editor agent's legacy effect names both go
 * through here. The stored shape was `{ id, enabled, type, amount }` with CSS
 * filter semantics; the GPU model is `{ type: 'gpu', effectId, params }`.
 *
 * Mapping (GPU param definitions in effects/gpu/shaders/color.ts and blur.ts):
 * - brightness a (multiplicative, 0..2) -> gpu-brightness amount = (a - 1) / 2.
 *   The GPU effect is additive (rgb + amount), so this matches the CSS result
 *   at mid-gray, the best single point for an additive approximation.
 * - contrast a -> gpu-contrast amount = a (same (c - 0.5) * a + 0.5 formula).
 * - saturation a -> gpu-saturation amount = a (mix from luma by a).
 * - hue-rotate deg -> gpu-hue-shift shift = (deg mod 360) / 360 (hue turns).
 * - sepia a -> gpu-sepia amount = a. grayscale a -> gpu-grayscale amount = a.
 * - invert a -> gpu-invert (no params, full invert). A partial CSS invert
 *   cannot be expressed, so amounts below 0.5 convert to a disabled effect.
 * - blur px (CSS standard deviation) -> gpu-gaussian-blur radius = 3 * px,
 *   because the shader uses sigma = radius / 3. Clamped to the 0..50 range.
 */

export const LEGACY_CSS_EFFECT_TYPES = [
	'brightness',
	'contrast',
	'saturation',
	'hue-rotate',
	'sepia',
	'grayscale',
	'invert',
	'blur'
] as const;

export type LegacyCssEffectType = (typeof LEGACY_CSS_EFFECT_TYPES)[number];

export interface LegacyGpuTarget {
	effectId: string;
	params: Record<string, number>;
	/** False when the converted effect cannot represent the CSS amount. */
	enabled: boolean;
}

/** Amount the retired Add-effect action started from, kept for the agent's legacy names. */
export const LEGACY_CSS_DEFAULT_AMOUNTS = {
	brightness: 1.2,
	contrast: 1.2,
	saturation: 1.4,
	'hue-rotate': 45,
	sepia: 0.5,
	grayscale: 1,
	invert: 1,
	blur: 4
} satisfies Record<LegacyCssEffectType, number>;

export function isLegacyCssEffectType(type: unknown): type is LegacyCssEffectType {
	return LEGACY_CSS_EFFECT_TYPES.some((candidate) => candidate === type);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

export function legacyCssEffectToGpu(type: LegacyCssEffectType, amount: number): LegacyGpuTarget {
	const value = Number.isFinite(amount) ? amount : 0;
	switch (type) {
		case 'brightness':
			return {
				effectId: 'gpu-brightness',
				params: { amount: round(clamp((value - 1) / 2, -1, 1)) },
				enabled: true
			};
		case 'contrast':
			return {
				effectId: 'gpu-contrast',
				params: { amount: round(clamp(value, 0, 3)) },
				enabled: true
			};
		case 'saturation':
			return {
				effectId: 'gpu-saturation',
				params: { amount: round(clamp(value, 0, 3)) },
				enabled: true
			};
		case 'hue-rotate':
			return {
				effectId: 'gpu-hue-shift',
				params: { shift: round((((value % 360) + 360) % 360) / 360) },
				enabled: true
			};
		case 'sepia':
			return {
				effectId: 'gpu-sepia',
				params: { amount: round(clamp(value, 0, 1)) },
				enabled: true
			};
		case 'grayscale':
			return {
				effectId: 'gpu-grayscale',
				params: { amount: round(clamp(value, 0, 1)) },
				enabled: true
			};
		case 'invert':
			return { effectId: 'gpu-invert', params: {}, enabled: value >= 0.5 };
		case 'blur':
			return {
				effectId: 'gpu-gaussian-blur',
				params: { radius: round(clamp(value * 3, 0, 50)) },
				enabled: true
			};
	}
}
