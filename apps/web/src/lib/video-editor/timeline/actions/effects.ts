/**
 * Undoable clip effect actions.
 *
 * Effects live on the item (`item.effects`), so undo/redo captures them
 * through the regular snapshot clone, exactly like keyframes and other
 * item fields. Every mutation is one `execute()` step; actions return
 * false (and record nothing) when the target is absent or unchanged.
 *
 * Ported from FreeCut (MIT) — ItemEffect instance model (id + enabled),
 * with OpenPost's snapshot-undo action pattern from keyframes.ts.
 */

import type { GpuEffect, ItemEffect } from '#lib/video-editor/effects/types.ts';
import {
	defaultGpuParams,
	normalizeGpuParam,
	type GpuParamValue
} from '#lib/video-editor/effects/gpu/types.ts';
import { getGpuEffect } from '#lib/video-editor/effects/gpu/registry.ts';
import type { EffectTemplate } from '#lib/video-editor/timeline/effect-drop.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import {
	applyColorGradePresetToStack,
	type GradeEffectSnapshot
} from '#lib/video-editor/effects/color-grade.ts';
import { removeEffectKeyframes } from '#lib/video-editor/effects/effect-keyframes.ts';
import { timelineStore } from '../stores/timeline-store.svelte';
import { execute, executeAtomic } from '../commands/command-store.svelte';
import { addAdjustmentLayer, type AddAdjustmentLayerOptions } from './items';
import { isColorGradeTargetEditable } from '#lib/video-editor/effects/color-targets.ts';

function editableEffectItem(itemId: string): TimelineItem | undefined {
	const item = timelineStore.itemById.get(itemId);
	return item && isColorGradeTargetEditable(item, timelineStore.tracks) ? item : undefined;
}

/** Append one GPU effect (registry defaults merged with `params`) and return its id. One undoable step. */
export function addEffect(
	itemId: string,
	effectId: string,
	params?: Record<string, GpuParamValue>
): string | null {
	let added: string | null = null;
	execute('ADD_EFFECT', () => {
		const item = editableEffectItem(itemId);
		if (!item) return false;
		const next = createEffectFromTemplate({ kind: 'gpu', effectId, params });
		if (!next) return false;
		timelineStore._updateItems([
			{ id: itemId, patch: { effects: [...(item.effects ?? []), next] } }
		]);
		added = next.id;
		return true;
	});
	return added;
}

/** Patch one effect's params and/or enabled flag in place. One undoable step. */
export function updateEffect(
	itemId: string,
	effectId: string,
	patch: { params?: Record<string, GpuParamValue>; enabled?: boolean }
): boolean {
	return execute('UPDATE_EFFECT', () => {
		const effects = editableEffectItem(itemId)?.effects;
		const index = effects?.findIndex((effect) => effect.id === effectId) ?? -1;
		if (!effects || index === -1) return false;
		const current = effects[index];
		if (!current) return false;
		const nextEffect: ItemEffect = {
			...current,
			params: { ...current.params, ...patch.params },
			enabled: patch.enabled ?? current.enabled
		};
		const paramsChanged = Object.entries(patch.params ?? {}).some(
			([name, value]) => current.params[name] !== value
		);
		if (!paramsChanged && nextEffect.enabled === current.enabled) return false;
		timelineStore._updateItems([
			{
				id: itemId,
				patch: { effects: replaceAt(effects, index, nextEffect) }
			}
		]);
		return true;
	});
}

/** Apply one effect template stack to multiple visual clips as one undo step. */
export function addEffectTemplates(
	itemIds: readonly string[],
	templates: readonly EffectTemplate[]
): boolean {
	const uniqueItemIds = Array.from(new Set(itemIds));
	return execute(
		'ADD_EFFECTS',
		() => {
			const updates = uniqueItemIds.flatMap((itemId) => {
				const item = editableEffectItem(itemId);
				if (!item || item.type === 'audio') return [];
				const additions = templates.flatMap((template) => {
					const effect = createEffectFromTemplate(template);
					return effect ? [effect] : [];
				});
				if (additions.length === 0) return [];
				return [
					{
						id: itemId,
						patch: { effects: [...(item.effects ?? []), ...additions] }
					}
				];
			});
			if (updates.length === 0) return false;
			timelineStore._updateItems(updates);
			return true;
		},
		{ count: uniqueItemIds.length }
	);
}

/** Create an adjustment layer with its initial stack as one undoable action. */
export function addAdjustmentLayerWithEffects(
	label: string,
	templates: readonly EffectTemplate[],
	options: AddAdjustmentLayerOptions = {}
): string {
	return executeAtomic('ADD_ADJUSTMENT_LAYER_WITH_EFFECTS', () => {
		const itemId = addAdjustmentLayer(label, options);
		if (templates.length > 0 && !addEffectTemplates([itemId], templates)) {
			throw new Error('The adjustment effect stack could not be created.');
		}
		return itemId;
	});
}

/** Set one GPU effect param, clamped to the registry schema. One undoable step. */
export function setGpuEffectParam(
	itemId: string,
	effectId: string,
	paramName: string,
	value: GpuParamValue
): boolean {
	return execute('SET_GPU_EFFECT_PARAM', () => {
		const effects = editableEffectItem(itemId)?.effects;
		const index = effects?.findIndex((effect) => effect.id === effectId) ?? -1;
		if (!effects || index === -1) return false;
		const current = effects[index];
		if (!current) return false;
		const definition = getGpuEffect(current.effectId);
		const schemaParam = definition?.schema.find((entry) => entry.name === paramName);
		if (!definition || !schemaParam) return false;
		const normalized = normalizeGpuParam(schemaParam, value);
		if (current.params[paramName] === normalized) return false;
		const next: GpuEffect = {
			...current,
			params: { ...current.params, [paramName]: normalized }
		};
		timelineStore._updateItems([
			{ id: itemId, patch: { effects: replaceAt(effects, index, next) } }
		]);
		return true;
	});
}

/** Replace color-category GPU effects on visual items and preserve every other effect. */
export function replaceColorGradeEffects(
	itemIds: readonly string[],
	grade: readonly GradeEffectSnapshot[]
): boolean {
	const uniqueItemIds = Array.from(new Set(itemIds));
	return execute('REPLACE_COLOR_GRADE', () => {
		if (
			grade.length === 0 ||
			grade.some(
				(entry) =>
					getGpuEffect(entry.effectId)?.category !== 'color' ||
					Object.values(entry.params).some(
						(value) =>
							value === Number.POSITIVE_INFINITY ||
							value === Number.NEGATIVE_INFINITY ||
							value !== value
					)
			)
		)
			return false;
		const updates = uniqueItemIds.flatMap((itemId) => {
			const item = editableEffectItem(itemId);
			if (!item || item.type === 'audio') return [];
			return [
				{
					id: itemId,
					patch: { effects: applyColorGradePresetToStack(item.effects, grade) }
				}
			];
		});
		if (updates.length === 0) return false;
		timelineStore._updateItems(updates);
		return true;
	});
}

/** Store a non-numeric GPU resource param such as an encoded LUT. */
export function setGpuEffectData(
	itemId: string,
	effectId: string,
	params: Record<string, GpuParamValue>
): boolean {
	return execute('SET_GPU_EFFECT_DATA', () => {
		const effects = editableEffectItem(itemId)?.effects;
		const index = effects?.findIndex((effect) => effect.id === effectId) ?? -1;
		if (!effects || index === -1) return false;
		const current = effects[index];
		if (!current) return false;
		const next: GpuEffect = {
			...current,
			params: { ...current.params, ...params }
		};
		timelineStore._updateItems([
			{ id: itemId, patch: { effects: replaceAt(effects, index, next) } }
		]);
		return true;
	});
}

/** Remove one effect by id. One undoable step. */
export function removeEffect(itemId: string, effectId: string): boolean {
	return execute('REMOVE_EFFECT', () => {
		const item = editableEffectItem(itemId);
		const effects = item?.effects;
		if (!effects || !effects.some((effect) => effect.id === effectId)) return false;
		const next = effects.filter((effect) => effect.id !== effectId);
		timelineStore._updateItems([
			{
				id: itemId,
				patch: {
					effects: next.length > 0 ? next : undefined,
					keyframes: removeEffectKeyframes(item?.keyframes, effectId)
				}
			}
		]);
		return true;
	});
}

interface MappedEffectTarget {
	itemId: string;
	effects: ItemEffect[];
	index: number;
	effect: ItemEffect;
}

function effectsAreCompatible(display: ItemEffect, target: ItemEffect): boolean {
	return display.effectId === target.effectId;
}

function isHiddenGpuEffect(effect: ItemEffect, hiddenGpuEffectIds: ReadonlySet<string>): boolean {
	return hiddenGpuEffectIds.has(effect.effectId);
}

function mappedEffectTargets(
	displayItemId: string,
	itemIds: readonly string[],
	displayEffectId: string,
	hiddenGpuEffectIds: readonly string[] = []
): MappedEffectTarget[] {
	const hidden = new Set(hiddenGpuEffectIds);
	const displayEffects = timelineStore.itemById.get(displayItemId)?.effects;
	const visibleDisplayEffects = displayEffects?.filter(
		(effect) => !isHiddenGpuEffect(effect, hidden)
	);
	const visibleDisplayIndex =
		visibleDisplayEffects?.findIndex((effect) => effect.id === displayEffectId) ?? -1;
	const displayEffect = visibleDisplayEffects?.[visibleDisplayIndex];
	if (!displayEffect || visibleDisplayIndex < 0) return [];

	return [...new Set([displayItemId, ...itemIds])].flatMap((itemId) => {
		const effects = editableEffectItem(itemId)?.effects;
		const effect = effects?.filter((candidate) => !isHiddenGpuEffect(candidate, hidden))[
			visibleDisplayIndex
		];
		const index = effect
			? (effects?.findIndex((candidate) => candidate.id === effect.id) ?? -1)
			: -1;
		return effects && effect && index >= 0 && effectsAreCompatible(displayEffect, effect)
			? [{ itemId, effects, index, effect }]
			: [];
	});
}

/** IDs of the compatible effect instances that selection-wide drafts and commits target. */
export function getCompatibleGpuEffectIds(
	displayItemId: string,
	itemIds: readonly string[],
	displayEffectId: string
): string[] {
	return mappedEffectTargets(displayItemId, itemIds, displayEffectId).map(
		(target) => target.effect.id
	);
}

/** Patch one compatible GPU effect across the current selection as one undo step. */
export function setGpuEffectDataOnItems(
	displayItemId: string,
	itemIds: readonly string[],
	effectId: string,
	params: Record<string, GpuParamValue>
): boolean {
	const targets = mappedEffectTargets(displayItemId, itemIds, effectId).filter((target) =>
		Object.entries(params).some(([name, value]) => target.effect.params[name] !== value)
	);
	if (targets.length === 0) return false;
	return execute(
		'SET_GPU_EFFECT_DATA_ON_ITEMS',
		() => {
			timelineStore._updateItems(
				targets.map((target) => ({
					id: target.itemId,
					patch: {
						effects: replaceAt(target.effects, target.index, {
							...target.effect,
							params: { ...target.effect.params, ...params }
						})
					}
				}))
			);
			return true;
		},
		{ count: targets.length }
	);
}

export function isEffectAtDefaults(effect: ItemEffect): boolean {
	const defaults = defaultGpuParams(getGpuEffect(effect.effectId)?.schema ?? []);
	const keys = new Set([...Object.keys(defaults), ...Object.keys(effect.params)]);
	return [...keys].every((key) => Object.is(effect.params[key], defaults[key]));
}

/** Move one displayed effect across every compatible selected stack as one undo step. */
export function moveEffectOnItems(
	displayItemId: string,
	itemIds: readonly string[],
	effectId: string,
	direction: -1 | 1,
	hiddenGpuEffectIds: readonly string[] = []
): boolean {
	const hidden = new Set(hiddenGpuEffectIds);
	const targets = mappedEffectTargets(displayItemId, itemIds, effectId, hiddenGpuEffectIds).flatMap(
		(target) => {
			const visibleEffects = target.effects.filter((effect) => !isHiddenGpuEffect(effect, hidden));
			const visibleIndex = visibleEffects.findIndex((effect) => effect.id === target.effect.id);
			const swapEffect = visibleEffects[visibleIndex + direction];
			const swapIndex = swapEffect
				? target.effects.findIndex((effect) => effect.id === swapEffect.id)
				: -1;
			return visibleIndex >= 0 && swapIndex >= 0 ? [{ ...target, swapIndex }] : [];
		}
	);
	if (targets.length === 0) return false;
	return execute('MOVE_EFFECT', () => {
		timelineStore._updateItems(
			targets.map((target) => {
				const effects = [...target.effects];
				[effects[target.index], effects[target.swapIndex]] = [
					effects[target.swapIndex]!,
					effects[target.index]!
				];
				return { id: target.itemId, patch: { effects } };
			})
		);
		return true;
	});
}

/** Enable or bypass one mapped effect across the current selection. */
export function setEffectEnabledOnItems(
	displayItemId: string,
	itemIds: readonly string[],
	effectId: string,
	enabled: boolean,
	hiddenGpuEffectIds: readonly string[] = []
): boolean {
	const targets = mappedEffectTargets(displayItemId, itemIds, effectId, hiddenGpuEffectIds).filter(
		(target) => target.effect.enabled !== enabled
	);
	if (targets.length === 0) return false;
	return execute('SET_EFFECT_ENABLED', () => {
		timelineStore._updateItems(
			targets.map((target) => ({
				id: target.itemId,
				patch: {
					effects: replaceAt(target.effects, target.index, {
						...target.effect,
						enabled
					})
				}
			}))
		);
		return true;
	});
}

/** Enable or bypass every effect on the selected visual items as one undo step. */
export function setAllEffectsEnabledOnItems(
	itemIds: readonly string[],
	enabled: boolean,
	hiddenGpuEffectIds: readonly string[] = []
): boolean {
	const uniqueItemIds = Array.from(new Set(itemIds));
	const hidden = new Set(hiddenGpuEffectIds);
	const updates = uniqueItemIds.flatMap((itemId) => {
		const item = editableEffectItem(itemId);
		const effects = item?.effects;
		if (
			!item ||
			item.type === 'audio' ||
			!effects?.some((effect) => !isHiddenGpuEffect(effect, hidden) && effect.enabled !== enabled)
		) {
			return [];
		}
		return [
			{
				id: itemId,
				patch: {
					effects: effects.map((effect) =>
						isHiddenGpuEffect(effect, hidden) ? effect : { ...effect, enabled }
					)
				}
			}
		];
	});
	if (updates.length === 0) return false;
	return execute('SET_ALL_EFFECTS_ENABLED', () => {
		timelineStore._updateItems(updates);
		return true;
	});
}

/** Reset one mapped effect to registry defaults without changing its bypass state. */
export function resetEffectOnItems(
	displayItemId: string,
	itemIds: readonly string[],
	effectId: string,
	hiddenGpuEffectIds: readonly string[] = []
): boolean {
	const targets = mappedEffectTargets(displayItemId, itemIds, effectId, hiddenGpuEffectIds).filter(
		(target) => !isEffectAtDefaults(target.effect)
	);
	if (targets.length === 0) return false;
	return execute('RESET_EFFECT', () => {
		timelineStore._updateItems(
			targets.map((target) => {
				const effect: ItemEffect = {
					...target.effect,
					params: defaultGpuParams(getGpuEffect(target.effect.effectId)?.schema ?? [])
				};
				return {
					id: target.itemId,
					patch: { effects: replaceAt(target.effects, target.index, effect) }
				};
			})
		);
		return true;
	});
}

/** Remove one mapped effect across every compatible selected stack. */
export function removeEffectOnItems(
	displayItemId: string,
	itemIds: readonly string[],
	effectId: string,
	hiddenGpuEffectIds: readonly string[] = []
): boolean {
	const targets = mappedEffectTargets(displayItemId, itemIds, effectId, hiddenGpuEffectIds);
	if (targets.length === 0) return false;
	return execute('REMOVE_EFFECTS', () => {
		timelineStore._updateItems(
			targets.map((target) => {
				const effects = target.effects.filter((_, index) => index !== target.index);
				const item = timelineStore.itemById.get(target.itemId);
				return {
					id: target.itemId,
					patch: {
						effects: effects.length > 0 ? effects : undefined,
						keyframes: removeEffectKeyframes(item?.keyframes, target.effect.id)
					}
				};
			})
		);
		return true;
	});
}

function replaceAt(effects: ItemEffect[], index: number, next: ItemEffect): ItemEffect[] {
	return [...effects.slice(0, index), next, ...effects.slice(index + 1)];
}

function createEffectFromTemplate(template: EffectTemplate): ItemEffect | null {
	const definition = getGpuEffect(template.effectId);
	if (!definition) return null;
	const params = {
		...defaultGpuParams(definition.schema),
		...(template.params ?? {})
	};
	for (const param of definition.schema) {
		params[param.name] = normalizeGpuParam(param, params[param.name] ?? param.default);
	}
	return {
		id: crypto.randomUUID(),
		type: 'gpu',
		effectId: definition.id,
		params,
		enabled: template.enabled ?? true
	};
}
