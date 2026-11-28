/**
 * Property rows for the keyframe editor. Hosts build their rows here, so
 * every surface shows the same sentence-case labels and groups.
 */
import { m } from '$lib/paraglide/messages';
import type {
	BuiltInKeyframeProperty,
	KeyframeProperty,
	TimelineItem
} from '$lib/video-editor/project/types';
import {
	isColorEffectKeyframeProperty,
	parseEffectKeyframeProperty
} from '$lib/video-editor/effects/effect-keyframes';
import { getGpuEffect } from '$lib/video-editor/effects/gpu/registry';
import { gpuEffectLabel, gpuParamLabel } from '$lib/video-editor/effects/gpu/i18n';
import { EDITOR_COLOR_WHEELS } from '$lib/editor-color-grade/controls';
import { editorPropertyValueRange } from '$lib/video-editor/timeline/keyframe-editor';
import { pathVertexPropertyLabel } from '$lib/video-editor/timeline/path-vertex-keyframes';

export interface KeyframeRow {
	property: KeyframeProperty;
	/** Sentence-case label shown in the property column. */
	label: string;
	/** Rows of one group are contiguous; the header shows `groupLabel`. */
	group: string;
	groupLabel: string;
	min: number;
	max: number;
	unit: string;
	decimals: number;
	/** Packed color values show a swatch instead of a scrub field. */
	color: boolean;
}

const BUILT_IN_LABELS = {
	x: m.video_editor_keyframe_prop_position_x,
	y: m.video_editor_keyframe_prop_position_y,
	width: m.video_editor_keyframe_prop_width,
	height: m.video_editor_keyframe_prop_height,
	scaleX: m.video_editor_keyframe_prop_scale_x,
	scaleY: m.video_editor_keyframe_prop_scale_y,
	anchorX: m.video_editor_keyframe_prop_anchor_x,
	anchorY: m.video_editor_keyframe_prop_anchor_y,
	rotation: m.video_editor_keyframe_prop_rotation,
	opacity: m.video_editor_keyframe_prop_opacity,
	cornerRadius: m.video_editor_keyframe_prop_corner_radius,
	backgroundRotation: m.video_editor_keyframe_prop_background_rotation,
	backgroundScale: m.video_editor_keyframe_prop_background_scale,
	backgroundOffsetX: m.video_editor_keyframe_prop_background_x,
	backgroundOffsetY: m.video_editor_keyframe_prop_background_y,
	backgroundSmoothness: m.video_editor_keyframe_prop_smoothness,
	backgroundDensity: m.video_editor_keyframe_prop_density,
	backgroundForegroundOpacity: m.video_editor_keyframe_prop_foreground_opacity,
	cropLeft: m.video_editor_keyframe_prop_crop_left,
	cropRight: m.video_editor_keyframe_prop_crop_right,
	cropTop: m.video_editor_keyframe_prop_crop_top,
	cropBottom: m.video_editor_keyframe_prop_crop_bottom,
	cropSoftness: m.video_editor_keyframe_prop_crop_softness,
	volume: m.video_editor_keyframe_prop_volume,
	textStyleScale: m.video_editor_keyframe_prop_style_scale,
	fontSize: m.video_editor_keyframe_prop_font_size,
	fontWeight: m.video_editor_keyframe_prop_font_weight,
	lineHeight: m.video_editor_keyframe_prop_line_height,
	letterSpacing: m.video_editor_keyframe_prop_letter_spacing,
	paddingX: m.video_editor_keyframe_prop_padding_x,
	paddingY: m.video_editor_keyframe_prop_padding_y,
	borderRadius: m.video_editor_keyframe_prop_background_radius,
	textShadowOffsetX: m.video_editor_keyframe_prop_shadow_x,
	textShadowOffsetY: m.video_editor_keyframe_prop_shadow_y,
	textShadowBlur: m.video_editor_keyframe_prop_shadow_blur,
	strokeWidth: m.video_editor_keyframe_prop_stroke_width,
	trimPathStart: m.video_editor_keyframe_prop_trim_start,
	trimPathEnd: m.video_editor_keyframe_prop_trim_end,
	trimPathOffset: m.video_editor_keyframe_prop_trim_offset,
	taperStartWidth: m.video_editor_keyframe_prop_taper_start_width,
	taperEndWidth: m.video_editor_keyframe_prop_taper_end_width,
	taperStartLength: m.video_editor_keyframe_prop_taper_start_length,
	taperEndLength: m.video_editor_keyframe_prop_taper_end_length
} satisfies Record<BuiltInKeyframeProperty, () => string>;

const TRANSFORM = new Set<string>([
	'x',
	'y',
	'width',
	'height',
	'scaleX',
	'scaleY',
	'anchorX',
	'anchorY',
	'rotation',
	'opacity',
	'cornerRadius'
]);
const TYPOGRAPHY = new Set<string>([
	'textStyleScale',
	'fontSize',
	'fontWeight',
	'lineHeight',
	'letterSpacing',
	'paddingX',
	'paddingY',
	'borderRadius',
	'textShadowOffsetX',
	'textShadowOffsetY',
	'textShadowBlur'
]);

function isBuiltIn(property: KeyframeProperty): property is BuiltInKeyframeProperty {
	return property in BUILT_IN_LABELS;
}

interface RowNaming {
	group: string;
	groupLabel: string;
	label: string;
}

function effectNaming(item: TimelineItem, property: KeyframeProperty): RowNaming | null {
	const parsed = parseEffectKeyframeProperty(property);
	if (!parsed) return null;
	const effect = item.effects?.find(
		(entry) => entry.type === 'gpu' && entry.id === parsed.effectId
	);
	const definition = getGpuEffect(parsed.effectType);
	const param = definition?.schema.find((entry) => entry.name === parsed.paramName);
	return {
		group: `effect:${effect?.id ?? parsed.effectId}`,
		groupLabel: definition ? gpuEffectLabel(definition) : parsed.effectType,
		label: param ? gpuParamLabel(param) : parsed.paramName
	};
}

function builtInNaming(property: KeyframeProperty): RowNaming {
	const label = isBuiltIn(property)
		? BUILT_IN_LABELS[property]()
		: (pathVertexPropertyLabel(property) ?? property);
	if (property.startsWith('pathVertex:'))
		return { group: 'path', groupLabel: m.video_editor_keyframe_sheet_group_path(), label };
	if (property.startsWith('crop'))
		return { group: 'crop', groupLabel: m.video_editor_keyframe_sheet_group_crop(), label };
	if (property === 'volume')
		return { group: 'audio', groupLabel: m.video_editor_keyframe_sheet_group_audio(), label };
	if (TRANSFORM.has(property))
		return {
			group: 'transform',
			groupLabel: m.video_editor_keyframe_sheet_group_transform(),
			label
		};
	if (TYPOGRAPHY.has(property))
		return {
			group: 'typography',
			groupLabel: m.video_editor_keyframe_sheet_group_typography(),
			label
		};
	return { group: 'other', groupLabel: m.video_editor_keyframe_sheet_group_other(), label };
}

function row(item: TimelineItem, property: KeyframeProperty, naming: RowNaming): KeyframeRow {
	const range = editorPropertyValueRange(item, property);
	return {
		property,
		...naming,
		min: range.min,
		max: range.max,
		unit: range.unit,
		decimals: range.decimals,
		color: isColorEffectKeyframeProperty(property)
	};
}

/** Label of one animatable property, as the keyframe editor shows it. */
export function keyframePropertyLabel(item: TimelineItem, property: KeyframeProperty): string {
	return (effectNaming(item, property) ?? builtInNaming(property)).label;
}

/** Rows for a clip's animatable properties, grouped Transform, Crop, Text, Audio, effects. */
export function itemKeyframeRows(
	item: TimelineItem,
	properties: readonly KeyframeProperty[]
): KeyframeRow[] {
	const rows = properties.map((property) =>
		row(item, property, effectNaming(item, property) ?? builtInNaming(property))
	);
	const order = new Map<string, number>();
	for (const entry of rows) if (!order.has(entry.group)) order.set(entry.group, order.size);
	return rows.toSorted(
		(left, right) => (order.get(left.group) ?? 0) - (order.get(right.group) ?? 0)
	);
}

const WHEEL_PARAMS = new Map<string, { group: string; part: 'level' | 'hue' | 'amount' }>(
	EDITOR_COLOR_WHEELS.flatMap((wheel) => [
		[wheel.level, { group: wheel.level, part: 'level' as const }],
		[wheel.hue, { group: wheel.level, part: 'hue' as const }],
		[wheel.amount, { group: wheel.level, part: 'amount' as const }]
	])
);

function colorWheelNaming(property: KeyframeProperty): RowNaming | null {
	const parsed = parseEffectKeyframeProperty(property);
	if (parsed?.effectType !== 'gpu-color-wheels') return null;
	const wheel = WHEEL_PARAMS.get(parsed.paramName);
	const definition = getGpuEffect(parsed.effectType);
	if (!wheel) {
		const param = definition?.schema.find((entry) => entry.name === parsed.paramName);
		return {
			group: 'balance',
			groupLabel: m.video_editor_color_primaries(),
			label: param ? gpuParamLabel(param) : parsed.paramName
		};
	}
	const level = definition?.schema.find((entry) => entry.name === wheel.group);
	const groupLabel = level ? gpuParamLabel(level) : wheel.group;
	const label =
		wheel.part === 'level'
			? m.video_editor_keyframe_prop_master()
			: wheel.part === 'hue'
				? m.video_editor_keyframe_prop_hue()
				: m.video_editor_keyframe_prop_amount();
	return { group: `wheel:${wheel.group}`, groupLabel, label };
}

/**
 * Rows for a clip's grade: one group per wheel (Lift, Gamma, Gain, Offset),
 * then Primaries, then one group per other color effect.
 */
export function colorGradeKeyframeRows(
	item: TimelineItem,
	properties: readonly KeyframeProperty[]
): KeyframeRow[] {
	return properties
		.map((property) =>
			row(
				item,
				property,
				colorWheelNaming(property) ?? effectNaming(item, property) ?? builtInNaming(property)
			)
		)
		.toSorted(
			(left, right) =>
				colorGroupRank(left.group) - colorGroupRank(right.group) ||
				wheelPartRank(left.property) - wheelPartRank(right.property)
		);
}

const COLOR_GROUP_ORDER = ['wheel:lift', 'wheel:gamma', 'wheel:gain', 'wheel:offset', 'balance'];

const WHEEL_PART_ORDER = ['level', 'hue', 'amount'];

/** Inside a wheel group the master level comes first, then hue and amount. */
function wheelPartRank(property: KeyframeProperty): number {
	const parsed = parseEffectKeyframeProperty(property);
	const part = parsed ? WHEEL_PARAMS.get(parsed.paramName)?.part : undefined;
	return part ? WHEEL_PART_ORDER.indexOf(part) : 0;
}

function colorGroupRank(group: string): number {
	const index = COLOR_GROUP_ORDER.indexOf(group);
	return index < 0 ? COLOR_GROUP_ORDER.length : index;
}
