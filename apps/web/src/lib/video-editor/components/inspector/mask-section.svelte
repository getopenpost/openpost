<!-- Use a shape as a mask for the layers below it on its track. -->
<script lang="ts">
	import {
		EditorSwitch,
		NumberControl,
		Section,
		SegmentedRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		numberFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sharedNumber, sharedValue } from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		applyShapeMask,
		isOpenAnimatedMaskPath,
		type MaskAppliesTo,
		type ShapeMaskPatchOptions
	} from '#lib/video-editor/shapes/mask-actions.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked(items));
	const isMask = $derived(sharedValue(items, (item) => item.isMask === true));
	const maskScope = $derived(
		sharedValue(items, (item): MaskAppliesTo =>
			item.maskScope === 'layer' ? 'next_layer' : 'everything_below'
		)
	);
	const maskType = $derived(sharedValue(items, (item) => item.maskType ?? 'clip'));
	// An open path with animated vertices cannot be closed into a mask.
	const cannotMask = $derived(items.some(isOpenAnimatedMaskPath));

	function apply(options: ShapeMaskPatchOptions): void {
		if (locked) return;
		const result = applyShapeMask(
			items.map((item) => item.id),
			options
		);
		if (result.ok && result.changed) onedit();
	}

	function setMask(enabled: boolean): void {
		if (enabled && cannotMask) return;
		apply({ enabled });
	}

	function setScope(next: MaskAppliesTo): void {
		apply({ appliesTo: next });
	}

	function setType(next: 'clip' | 'alpha'): void {
		apply({ edge: next });
	}

	const targets = { items: () => items, onedit: () => onedit() };
	const featherGesture = numberFieldGesture(targets, 'UPDATE_SHAPE_MASK', 'maskFeather', (value) =>
		Math.max(0, Math.min(100, value))
	);
	const opacityGesture = numberFieldGesture(targets, 'UPDATE_SHAPE_MASK', 'maskOpacity', (value) =>
		Math.max(0, Math.min(100, value))
	);
</script>

<Section
	id="inspector.mask"
	label={m.video_editor_shape_use_as_mask()}
	summary={isMask ? m.video_editor_shape_mask_on() : undefined}
	{defaultOpen}
>
	{#snippet actions()}
		<EditorSwitch
			label={m.video_editor_shape_use_as_mask()}
			checked={isMask}
			disabled={locked || cannotMask}
			onchange={setMask}
		/>
	{/snippet}
	<div class="flex flex-col px-2.5">
		{#if isMask !== false}
			<SegmentedRow
				label={m.video_editor_shape_mask_scope()}
				value={maskScope}
				disabled={locked}
				options={[
					{ value: 'everything_below', label: m.video_editor_shape_mask_scope_below() },
					{ value: 'next_layer', label: m.video_editor_shape_mask_scope_layer() }
				]}
				onchange={setScope}
			/>
			<SegmentedRow
				label={m.video_editor_shape_mask_type()}
				value={maskType}
				disabled={locked}
				options={[
					{ value: 'clip', label: m.video_editor_shape_mask_clip() },
					{ value: 'alpha', label: m.video_editor_shape_mask_alpha() }
				]}
				onchange={setType}
			/>
			{#if maskType === 'alpha'}
				<NumberControl
					label={m.video_editor_shape_mask_feather()}
					disabled={locked}
					value={sharedNumber(items, (item) => item.maskFeather ?? 10)}
					defaultValue={10}
					min={0}
					max={100}
					step={1}
					unit="px"
					{...featherGesture}
				/>
			{/if}
			<NumberControl
				label={m.video_editor_shape_mask_opacity()}
				disabled={locked}
				value={sharedNumber(items, (item) => item.maskOpacity ?? 100)}
				defaultValue={100}
				min={0}
				max={100}
				step={1}
				unit="%"
				{...opacityGesture}
			/>
			<SwitchRow
				label={m.video_editor_shape_mask_invert()}
				checked={sharedValue(items, (item) => item.maskInvert === true)}
				disabled={locked}
				onchange={(next) => apply({ invert: next })}
			/>
		{/if}
	</div>
</Section>
