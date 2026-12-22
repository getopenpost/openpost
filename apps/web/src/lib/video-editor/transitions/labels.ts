import { m } from '#lib/paraglide/messages.js';

const transitionLabels: Record<string, () => string> = {
	fade: m.video_editor_transition_preset_fade,
	barnDoor: m.video_editor_transition_preset_barn_door,
	wipe: m.video_editor_transition_preset_wipe,
	slide: m.video_editor_transition_preset_slide,
	split: m.video_editor_transition_preset_split,
	flip: m.video_editor_transition_preset_flip,
	clockWipe: m.video_editor_transition_preset_clock_wipe,
	iris: m.video_editor_transition_category_iris,
	dissolve: m.video_editor_transition_cross_dissolve,
	additiveDissolve: m.video_editor_transition_preset_additive_dissolve,
	blurDissolve: m.video_editor_transition_preset_blur_dissolve,
	bokehBlur: m.video_editor_transition_preset_bokeh_blur,
	dipToColorDissolve: m.video_editor_transition_preset_dip_to_color,
	smoothCut: m.video_editor_transition_preset_smooth_cut,
	sparkles: m.video_editor_transition_preset_sparkles,
	glitch: m.video_editor_transition_preset_glitch,
	pixelate: m.video_editor_transition_preset_pixelate,
	chromatic: m.video_editor_transition_preset_chromatic,
	radialBlur: m.video_editor_transition_preset_radial_blur,
	liquidDistort: m.video_editor_transition_preset_liquid_distort,
	lensWarpZoom: m.video_editor_transition_preset_lens_warp_zoom,
	lightLeakBurn: m.video_editor_transition_preset_light_leak_burn,
	filmGateSlip: m.video_editor_transition_preset_film_gate_slip,
	shapeReveal: m.video_editor_transition_preset_shape_reveal,
	bandWipe: m.video_editor_transition_preset_band_wipe,
	centerWipe: m.video_editor_transition_preset_center_wipe,
	edgeWipe: m.video_editor_transition_preset_edge_wipe,
	radialWipe: m.video_editor_transition_preset_radial_wipe,
	spiralWipe: m.video_editor_transition_preset_spiral_wipe,
	venetianBlindWipe: m.video_editor_transition_preset_venetian_blind,
	xWipe: m.video_editor_transition_preset_x_wipe
};

const transitionOptionLabels: Record<string, () => string> = {
	circle: m.common_circle,
	oval: m.video_editor_transition_shape_oval,
	square: m.video_editor_gpu_option_square,
	diamond: m.common_diamond,
	triangle: m.video_editor_shape_primitive_triangle,
	pentagon: m.video_editor_transition_shape_pentagon,
	hexagon: m.video_editor_transition_shape_hexagon,
	cross: m.video_editor_transition_shape_cross,
	arrow: m.video_editor_transition_shape_arrow,
	eye: m.video_editor_transition_shape_eye,
	box: m.video_editor_transition_shape_box,
	heart: m.video_editor_shape_primitive_heart,
	star: m.video_editor_shape_primitive_star,
	triangleLeft: m.video_editor_transition_shape_triangle_left,
	triangleRight: m.video_editor_transition_shape_triangle_right
};

export function localizedTransitionOptionLabel(value: string, fallback = value): string {
	return transitionOptionLabels[value]?.() ?? fallback;
}

export function localizedTransitionLabel(id: string, fallback = id): string {
	return transitionLabels[id]?.() ?? fallback;
}
