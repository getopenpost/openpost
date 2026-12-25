/** Color-grade stack and Resolve-style picker math shared by the editor UI and preview. */

import type { GpuEffect, ItemEffect } from './types';
import { getGpuEffect } from './gpu/registry';
import { autoColorFromFrames, whiteBalanceFromLinearPick } from './color-match';

export interface GradeEffectSnapshot {
	effectId: string;
	params: Record<string, number | string | boolean>;
	enabled: boolean;
}

export interface PickedColor {
	r: number;
	g: number;
	b: number;
}

export interface AutoBalanceCurrent {
	lift: number;
	gain: number;
	temperature: number;
	tint: number;
}

export interface WhiteBalanceCorrection {
	temperature: number;
	tint: number;
}

const LIFT_MIN = -2;
const LIFT_MAX = 2;
const GAIN_MIN = 0;
const GAIN_MAX = 16;
const WHITE_BALANCE_LIMIT = 100;

function isColorGradeEffect(effect: ItemEffect): effect is GpuEffect {
	return effect.type === 'gpu' && getGpuEffect(effect.effectId)?.category === 'color';
}

export function hasColorGrade(effects: readonly ItemEffect[] | undefined): boolean {
	return effects?.some(isColorGradeEffect) ?? false;
}

export function hasEnabledColorGrade(effects: readonly ItemEffect[] | undefined): boolean {
	return effects?.some((effect) => isColorGradeEffect(effect) && effect.enabled) ?? false;
}

/** Remove color-category GPU effects without touching blur, keying, stylize, or CSS effects. */
export function withoutColorGradeEffects(effects: readonly ItemEffect[] | undefined): ItemEffect[] {
	return (effects ?? []).filter((effect) => !isColorGradeEffect(effect));
}

/**
 * Apply a saved grade preset to an effect stack, ported from FreeCut (MIT)
 * `applyGradePresetToEffectStack` in features/effects/utils/grade-presets.ts.
 *
 * Existing grade-category effects are stripped, non-grade effects keep their order,
 * and the preset's grade entries are appended with fresh ids and forced enabled so
 * applying a grade is always visible. Entries that fail the grade-category gate
 * (`category === 'color'` in the GPU registry) are dropped.
 */
export function applyColorGradePresetToStack(
	currentEffects: readonly ItemEffect[] | undefined,
	presetGrade: readonly GradeEffectSnapshot[],
	createId: () => string = () => crypto.randomUUID()
): ItemEffect[] {
	const preserved = (currentEffects ?? []).filter((effect) => !isColorGradeEffect(effect));
	const applied: ItemEffect[] = [];
	for (const entry of presetGrade) {
		if (getGpuEffect(entry.effectId)?.category !== 'color') continue;
		applied.push({
			id: createId(),
			type: 'gpu',
			effectId: entry.effectId,
			params: { ...entry.params },
			enabled: true
		});
	}
	return [...preserved, ...applied];
}

export function snapshotColorGrade(
	effects: readonly ItemEffect[] | undefined
): GradeEffectSnapshot[] {
	return (effects ?? []).filter(isColorGradeEffect).map((effect) => ({
		effectId: effect.effectId,
		params: { ...effect.params },
		enabled: effect.enabled
	}));
}

/** Replace only the grade portion of a stack, preserving the first grade slot and all other effects. */
export function replaceColorGradeInStack(
	effects: readonly ItemEffect[] | undefined,
	grade: readonly GradeEffectSnapshot[],
	createId: () => string = () => crypto.randomUUID()
): ItemEffect[] {
	const replacements: GpuEffect[] = grade.map((entry) => ({
		id: createId(),
		type: 'gpu',
		effectId: entry.effectId,
		params: { ...entry.params },
		enabled: entry.enabled
	}));
	let inserted = false;
	const next: ItemEffect[] = [];
	for (const effect of effects ?? []) {
		if (!isColorGradeEffect(effect)) {
			next.push(effect);
			continue;
		}
		if (!inserted) {
			next.push(...replacements);
			inserted = true;
		}
	}
	if (!inserted) next.push(...replacements);
	return next;
}

export function luma601({ r, g, b }: PickedColor): number {
	return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Temp and tint changes that make the picked sample neutral under the color-wheels shader. */
export function whiteBalanceFromPick(
	picked: PickedColor,
	currentTemperature: number,
	currentTint: number
): WhiteBalanceCorrection {
	return whiteBalanceFromLinearPick(picked, currentTemperature, currentTint);
}

export function blackPointFromPick(pickedLuma: number, currentLift: number): number {
	return clamp(round4(currentLift - pickedLuma), LIFT_MIN, LIFT_MAX);
}

export function whitePointFromPick(pickedLuma: number, currentGain: number): number {
	return clamp(round4(currentGain / Math.max(pickedLuma, 0.05)), GAIN_MIN, GAIN_MAX);
}

export interface AutoExposureWhiteBalance {
	exposure: number;
	temperature: number;
	tint: number;
}

/** Auto exposure and white balance from one frame in linear working space. */
export function autoExposureAndWhiteBalanceFromFrame(
	imageData: Pick<ImageData, 'data' | 'width' | 'height'>
): AutoExposureWhiteBalance {
	const adjustment = autoColorFromFrames([imageData], { exposure: true, whiteBalance: true });
	return {
		exposure: adjustment.exposure ?? 0,
		temperature: adjustment.temperature ?? 0,
		tint: adjustment.tint ?? 0
	};
}

/** Stretch the 1st and 99th luma percentiles and neutralize the average frame color. */
export function autoBalanceFromFrame(
	imageData: Pick<ImageData, 'data' | 'width' | 'height'>,
	current: AutoBalanceCurrent
): AutoBalanceCurrent {
	const { data } = imageData;
	const lumas: number[] = [];
	let sumR = 0;
	let sumG = 0;
	let sumB = 0;
	for (let offset = 0; offset < data.length; offset += 4) {
		if ((data[offset + 3] ?? 0) === 0) continue;
		const r = (data[offset] ?? 0) / 255;
		const g = (data[offset + 1] ?? 0) / 255;
		const b = (data[offset + 2] ?? 0) / 255;
		lumas.push(0.299 * r + 0.587 * g + 0.114 * b);
		sumR += r;
		sumG += g;
		sumB += b;
	}
	if (lumas.length === 0) return { ...current };
	lumas.sort((left, right) => left - right);
	const percentile = (amount: number) =>
		lumas[clamp(Math.round(amount * (lumas.length - 1)), 0, lumas.length - 1)] ?? 0;
	const black = percentile(0.01);
	const white = percentile(0.99);
	const count = lumas.length;
	const balance = whiteBalanceFromPick(
		{ r: sumR / count, g: sumG / count, b: sumB / count },
		current.temperature,
		current.tint
	);
	return {
		lift: clamp(round4(current.lift - black), LIFT_MIN, LIFT_MAX),
		gain: clamp(round4(current.gain / Math.max(white - black, 0.05)), GAIN_MIN, GAIN_MAX),
		temperature: balance.temperature,
		tint: balance.tint
	};
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

/**
 * A look's white balance as Primaries Temperature and Tint, so a look adds no second, hidden
 * Temperature control. Both shift colour by the same amount per unit; Primaries counts x100.
 */
export function lookWhiteBalanceInPrimaries(
	effects: readonly GradeEffectSnapshot[],
	wheelDefaults: Record<string, number | string | boolean>
): GradeEffectSnapshot[] {
	const balance = effects.find((effect) => effect.effectId === 'gpu-temperature' && effect.enabled);
	if (!balance) return [...effects];
	const temperature = Math.round(Number(balance.params.temperature ?? 0) * 100);
	const tint = Math.round(Number(balance.params.tint ?? 0) * 100);
	const others = effects.filter((effect) => effect !== balance);
	const wheels = others.find((effect) => effect.effectId === 'gpu-color-wheels');
	if (wheels)
		return others.map((effect) =>
			effect === wheels
				? { ...effect, params: { ...effect.params, temperature, tint }, enabled: true }
				: effect
		);
	return [
		...others,
		{
			effectId: 'gpu-color-wheels',
			params: { ...wheelDefaults, temperature, tint },
			enabled: true
		}
	];
}
