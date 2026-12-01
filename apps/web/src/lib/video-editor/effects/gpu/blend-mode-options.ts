import type { AppSelectOption } from '#lib/components/app-select.svelte';
import { m } from '#lib/paraglide/messages.js';
import { BLEND_MODE_GROUPS, type BlendMode } from './blend-modes';

/** The modes a solo creator reaches for; other modes stay listed only while in use. */
const COMMON_BLEND_MODES: ReadonlySet<BlendMode> = new Set([
	'normal',
	'multiply',
	'screen',
	'overlay',
	'soft-light',
	'darken',
	'lighten',
	'difference',
	'color',
	'luminosity'
]);

/**
 * Localized options shared by every compositor blend picker, grouped under
 * headings. `inUse` keeps uncommon modes that the selection already uses.
 */
export function getBlendModeOptions(inUse: readonly BlendMode[] = []): AppSelectOption[] {
	const modeLabels = {
		normal: m.video_editor_blend_normal(),
		dissolve: m.video_editor_blend_dissolve(),
		darken: m.video_editor_blend_darken(),
		multiply: m.video_editor_blend_multiply(),
		'color-burn': m.video_editor_blend_color_burn(),
		'linear-burn': m.video_editor_blend_linear_burn(),
		lighten: m.video_editor_blend_lighten(),
		screen: m.video_editor_blend_screen(),
		'color-dodge': m.video_editor_blend_color_dodge(),
		'linear-dodge': m.video_editor_blend_linear_dodge(),
		overlay: m.video_editor_blend_overlay(),
		'soft-light': m.video_editor_blend_soft_light(),
		'hard-light': m.video_editor_blend_hard_light(),
		'vivid-light': m.video_editor_blend_vivid_light(),
		'linear-light': m.video_editor_blend_linear_light(),
		'pin-light': m.video_editor_blend_pin_light(),
		'hard-mix': m.video_editor_blend_hard_mix(),
		difference: m.video_editor_blend_difference(),
		exclusion: m.video_editor_blend_exclusion(),
		subtract: m.video_editor_blend_subtract(),
		divide: m.video_editor_blend_divide(),
		hue: m.video_editor_blend_hue(),
		saturation: m.video_editor_blend_saturation(),
		color: m.video_editor_blend_color(),
		luminosity: m.video_editor_blend_luminosity()
	} satisfies Record<BlendMode, string>;
	const modeHints = {
		normal: m.video_editor_blend_normal_hint(),
		dissolve: m.video_editor_blend_dissolve_hint(),
		darken: m.video_editor_blend_darken_hint(),
		multiply: m.video_editor_blend_multiply_hint(),
		'color-burn': m.video_editor_blend_color_burn_hint(),
		'linear-burn': m.video_editor_blend_linear_burn_hint(),
		lighten: m.video_editor_blend_lighten_hint(),
		screen: m.video_editor_blend_screen_hint(),
		'color-dodge': m.video_editor_blend_color_dodge_hint(),
		'linear-dodge': m.video_editor_blend_linear_dodge_hint(),
		overlay: m.video_editor_blend_overlay_hint(),
		'soft-light': m.video_editor_blend_soft_light_hint(),
		'hard-light': m.video_editor_blend_hard_light_hint(),
		'vivid-light': m.video_editor_blend_vivid_light_hint(),
		'linear-light': m.video_editor_blend_linear_light_hint(),
		'pin-light': m.video_editor_blend_pin_light_hint(),
		'hard-mix': m.video_editor_blend_hard_mix_hint(),
		difference: m.video_editor_blend_difference_hint(),
		exclusion: m.video_editor_blend_exclusion_hint(),
		subtract: m.video_editor_blend_subtract_hint(),
		divide: m.video_editor_blend_divide_hint(),
		hue: m.video_editor_blend_hue_hint(),
		saturation: m.video_editor_blend_saturation_hint(),
		color: m.video_editor_blend_color_hint(),
		luminosity: m.video_editor_blend_luminosity_hint()
	} satisfies Record<BlendMode, string>;
	const groupLabels = {
		normal: m.video_editor_blend_group_normal(),
		darken: m.video_editor_blend_group_darken(),
		lighten: m.video_editor_blend_group_lighten(),
		contrast: m.video_editor_blend_group_contrast(),
		inversion: m.video_editor_blend_group_inversion(),
		component: m.video_editor_blend_group_component()
	} satisfies Record<(typeof BLEND_MODE_GROUPS)[number]['label'], string>;
	return BLEND_MODE_GROUPS.flatMap((group) =>
		group.modes
			.filter((mode) => COMMON_BLEND_MODES.has(mode) || inUse.includes(mode))
			.map((mode) => ({
				value: mode,
				label: modeLabels[mode],
				hint: modeHints[mode],
				group: group.label === 'normal' ? undefined : groupLabels[group.label]
			}))
	);
}
