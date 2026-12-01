<!--
	Text box and text spacing, two sections from one component: `box` (padding
	and the one text corner radius, under More) and `layout` (line height and
	tracking, under Advanced).
-->
<script lang="ts">
	import { NumberControl, Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		animatedPropertyGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type { KeyframeProperty, TimelineItem } from '#lib/video-editor/project/types.ts';
	import PropertyKeyframeButton from '../property-keyframe-button.svelte';

	let {
		items,
		variant,
		defaultOpen,
		onedit
	}: {
		items: TimelineItem[];
		variant: 'box' | 'layout';
		defaultOpen: boolean;
		onedit: () => void;
	} = $props();

	type Field = 'paddingX' | 'paddingY' | 'borderRadius' | 'lineHeight' | 'letterSpacing';
	interface Spec {
		property: Field;
		label: string;
		min: number;
		max: number;
		step: number;
		fallback: number;
		unit: string;
	}

	const SPECS = {
		box: [
			{
				property: 'paddingX',
				label: m.video_editor_property_padding_x(),
				min: 0,
				max: 500,
				step: 1,
				fallback: 0,
				unit: 'px'
			},
			{
				property: 'paddingY',
				label: m.video_editor_property_padding_y(),
				min: 0,
				max: 500,
				step: 1,
				fallback: 0,
				unit: 'px'
			},
			{
				property: 'borderRadius',
				label: m.video_editor_property_radius(),
				min: 0,
				max: 500,
				step: 1,
				fallback: 0,
				unit: 'px'
			}
		],
		layout: [
			{
				property: 'lineHeight',
				label: m.video_editor_property_line_height(),
				min: 0.5,
				max: 4,
				step: 0.05,
				fallback: 1.2,
				unit: '×'
			},
			{
				property: 'letterSpacing',
				label: m.video_editor_property_tracking(),
				min: -10,
				max: 50,
				step: 0.1,
				fallback: 0,
				unit: 'px'
			}
		]
	} satisfies Record<'box' | 'layout', Spec[]>;

	const specs = $derived(SPECS[variant]);
	const locked = $derived(targetsLocked(items));
	const resolved = $derived(resolveInActiveSequence(items));
	const targets = { items: () => items, onedit: () => onedit() };
	// SAFETY: the entries below cover every Field.
	const gestures = Object.fromEntries(
		(['paddingX', 'paddingY', 'borderRadius', 'lineHeight', 'letterSpacing'] as const).map(
			(property) => [property, animatedPropertyGesture(targets, (value) => ({ [property]: value }))]
		)
	) as Record<Field, ReturnType<typeof animatedPropertyGesture>>;

	function valueOf(spec: Spec): number | null {
		return sharedNumber(
			items,
			(item) => (resolved.get(item.id) ?? item)[spec.property] ?? spec.fallback,
			0.001
		);
	}

	const summary = $derived(
		specs.some((spec) => {
			const value = valueOf(spec);
			return value === null || Math.abs(value - spec.fallback) > 0.001;
		})
			? m.video_editor_modified()
			: undefined
	);
</script>

<Section
	id={variant === 'box' ? 'inspector.text-box' : 'inspector.text-layout'}
	label={variant === 'box' ? m.video_editor_text_box() : m.video_editor_text_spacing()}
	{summary}
	{defaultOpen}
>
	<div class="flex flex-col px-2.5">
		{#each specs as spec (spec.property)}
			<NumberControl
				label={spec.label}
				disabled={locked}
				value={valueOf(spec)}
				defaultValue={spec.fallback}
				min={spec.min}
				max={spec.max}
				step={spec.step}
				unit={spec.unit}
				{...gestures[spec.property]}
			>
				{#snippet keyframe()}
					<PropertyKeyframeButton
						{items}
						property={spec.property as KeyframeProperty}
						label={spec.label}
						{onedit}
					/>
				{/snippet}
			</NumberControl>
		{/each}
	</div>
</Section>
