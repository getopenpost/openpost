/**
 * The one effect catalogue: built-in presets first, then the GPU effects by
 * category. The inspector's add-effect picker and the left rail Effects
 * browser both read it, so labels, grouping and ordering cannot drift.
 */

import { m } from '#lib/paraglide/messages.js';
import type { EffectTemplate } from '../timeline/effect-drop';
import { BUILT_IN_EFFECT_PRESETS } from './effect-presets';
import { gpuEffectLabel } from './gpu/i18n';
import { getGpuCategoriesWithEffects } from './gpu/registry';
import type { GpuEffectCategory } from './gpu/types';

export interface EffectCatalogItem {
	/** `preset:<presetId>` for presets, the GPU effect id for effects. */
	id: string;
	label: string;
	categoryId: string;
	effects: EffectTemplate[];
	/** The GPU effect id when the item is a single effect, absent for presets. */
	effectId?: string;
	/** Novelty effects hidden until "Show all". */
	extra: boolean;
}

export interface EffectCatalogGroup {
	id: string;
	label: string;
	items: EffectCatalogItem[];
}

/** Effects that suit a look more than everyday correction; hidden until "Show all". */
const EXTRA_EFFECT_IDS: ReadonlySet<string> = new Set([
	'gpu-ascii',
	'gpu-droste',
	'gpu-kaleidoscope',
	'gpu-pixel-sort',
	'gpu-pixel-sort-hq',
	'gpu-fluted-glass',
	'gpu-ripple-glass',
	'gpu-glass-mosaic',
	'gpu-ink',
	'gpu-color-glitch',
	'gpu-block-glitch',
	'gpu-trigger-wave',
	'gpu-twirl',
	'gpu-bulge',
	'gpu-blocks'
]);

function categoryLabel(category: GpuEffectCategory): string {
	switch (category) {
		case 'color':
			return m.video_editor_gpu_category_color();
		case 'blur':
			return m.video_editor_gpu_category_blur();
		case 'distort':
			return m.video_editor_gpu_category_distort();
		case 'stylize':
			return m.video_editor_gpu_category_stylize();
		case 'keying':
			return m.video_editor_gpu_category_keying();
		case 'shader':
			return m.video_editor_shader_title();
	}
}

function presetLabel(presetId: string, fallback: string): string {
	switch (presetId) {
		case 'trigger-wave-layer':
			return m.video_editor_effect_preset_trigger_wave_layer();
		case 'crt':
			return m.video_editor_effect_preset_crt();
		case 'retro-tv':
			return m.video_editor_effect_preset_retro_tv();
		case 'vintage':
			return m.video_editor_effect_preset_vintage();
		case 'noir':
			return m.video_editor_effect_preset_noir();
		case 'cold':
			return m.video_editor_effect_preset_cold();
		case 'warm':
			return m.video_editor_effect_preset_warm();
		case 'dramatic':
			return m.video_editor_effect_preset_dramatic();
		case 'faded':
			return m.video_editor_effect_preset_faded();
		default:
			return fallback;
	}
}

function cloneTemplate(template: EffectTemplate): EffectTemplate {
	return {
		...template,
		params: template.params ? { ...template.params } : undefined
	};
}

export function effectCatalog(): EffectCatalogGroup[] {
	return [
		{
			id: 'presets',
			label: m.video_editor_effects_presets(),
			items: BUILT_IN_EFFECT_PRESETS.map((preset) => ({
				id: `preset:${preset.id}`,
				label: presetLabel(preset.id, preset.name),
				categoryId: 'presets',
				effects: preset.effects.map(cloneTemplate),
				extra: false
			}))
		},
		...getGpuCategoriesWithEffects().map(({ category, effects }) => ({
			id: category,
			label: categoryLabel(category),
			items: effects.map((effect) => ({
				id: effect.id,
				label: gpuEffectLabel(effect),
				categoryId: category,
				effects: [{ kind: 'gpu' as const, effectId: effect.id }],
				effectId: effect.id,
				extra: EXTRA_EFFECT_IDS.has(effect.id)
			}))
		}))
	];
}
