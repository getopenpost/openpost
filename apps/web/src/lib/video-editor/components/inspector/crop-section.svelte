<!-- Crop: edges in source pixels plus softness, animatable. -->
<script lang="ts">
	import { NumberControl, Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		cropPropertyValuePixels,
		cropSoftnessReferenceDimension,
		cropSourceDimensions,
		type CropKeyframeProperty,
		type CropSourceDimensions
	} from '#lib/video-editor/media/crop-properties.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import {
		animatedPropertyGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import PropertyKeyframeButton from '../property-keyframe-button.svelte';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked(items));
	const resolved = $derived(resolveInActiveSequence(items));

	function dimensionsFor(item: TimelineItem): CropSourceDimensions {
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		return cropSourceDimensions(
			{
				...item,
				sourceWidth: item.sourceWidth ?? media?.width,
				sourceHeight: item.sourceHeight ?? media?.height
			},
			sequenceStore.activeWidth,
			sequenceStore.activeHeight
		);
	}

	const dimensions = $derived(items.map(dimensionsFor));
	const maxWidth = $derived(Math.min(...dimensions.map((value) => value.width)));
	const maxHeight = $derived(Math.min(...dimensions.map((value) => value.height)));
	const maxSoftness = $derived(Math.max(...dimensions.map(cropSoftnessReferenceDimension)));

	const targets = { items: () => items, onedit: () => onedit() };
	const controls = (
		[
			{ property: 'cropLeft', label: m.video_editor_align_left() },
			{ property: 'cropRight', label: m.video_editor_align_right() },
			{ property: 'cropTop', label: m.video_editor_property_top() },
			{ property: 'cropBottom', label: m.video_editor_property_bottom() },
			{ property: 'cropSoftness', label: m.video_editor_property_softness() }
		] satisfies Array<{ property: CropKeyframeProperty; label: string }>
	).map((control) => ({
		...control,
		gesture: animatedPropertyGesture(targets, (value) => ({
			[control.property]: Math.round(value)
		}))
	}));

	function valueOf(item: TimelineItem, property: CropKeyframeProperty): number {
		return cropPropertyValuePixels(
			(resolved.get(item.id) ?? item).crop,
			property,
			dimensionsFor(item)
		);
	}

	function bounds(property: CropKeyframeProperty) {
		if (property === 'cropSoftness') return { min: -maxSoftness, max: maxSoftness };
		return {
			min: 0,
			max: property === 'cropLeft' || property === 'cropRight' ? maxWidth : maxHeight
		};
	}

	const cropped = $derived(
		items.some((item) =>
			controls.some((control) => Math.abs(valueOf(item, control.property)) >= 0.5)
		)
	);
</script>

<Section
	id="inspector.crop"
	label={m.video_editor_crop()}
	summary={cropped ? m.video_editor_modified() : undefined}
	{defaultOpen}
>
	<div class="flex flex-col px-2.5" data-testid="clip-crop-section">
		{#each controls as control (control.property)}
			{@const range = bounds(control.property)}
			<NumberControl
				label={control.label}
				disabled={locked}
				value={sharedNumber(items, (item) => valueOf(item, control.property), 0.5)}
				defaultValue={0}
				min={range.min}
				max={range.max}
				step={1}
				unit="px"
				{...control.gesture}
			>
				{#snippet keyframe()}
					<PropertyKeyframeButton
						{items}
						property={control.property}
						label={control.label}
						{onedit}
					/>
				{/snippet}
			</NumberControl>
		{/each}
	</div>
</Section>
