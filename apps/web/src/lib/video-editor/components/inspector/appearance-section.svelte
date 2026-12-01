<!-- Appearance: opacity with blend, fades from black, and corner radius for media. -->
<script lang="ts">
	import { NumberControl, Section, SelectRow } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { ALL_BLEND_MODES } from '#lib/video-editor/effects/gpu/blend-modes.ts';
	import { getBlendModeOptions } from '#lib/video-editor/effects/gpu/blend-mode-options.ts';
	import {
		animatedPropertyGesture,
		numberFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber,
		sharedValue
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { executeAtomic } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import PropertyKeyframeButton from '../property-keyframe-button.svelte';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	/** Fades from black apply to video and nested sequences only. */
	const FADE_TYPES = new Set(['video', 'composition']);
	/** Shapes and text own their radius in their own sections. */
	const RADIUS_TYPES = new Set(['video', 'image', 'composition', 'lottie']);

	const locked = $derived(targetsLocked(items));
	const resolved = $derived(resolveInActiveSequence(items));
	const opacity = $derived(
		sharedNumber(items, (item) => (resolved.get(item.id) ?? item).transform?.opacity ?? 1, 0.001)
	);
	const radius = $derived(
		sharedNumber(items, (item) => (resolved.get(item.id) ?? item).transform?.cornerRadius ?? 0, 0.1)
	);
	const blendMode = $derived(sharedValue(items, (item) => item.blendMode ?? 'normal'));
	const isMask = $derived(items.some((item) => item.type === 'shape' && item.isMask === true));
	const blendOptions = $derived(
		getBlendModeOptions(items.map((item) => item.blendMode ?? 'normal'))
	);
	const showFades = $derived(items.every((item) => FADE_TYPES.has(item.type)));
	const showRadius = $derived(items.every((item) => RADIUS_TYPES.has(item.type)));
	const fadeLimit = $derived(
		Math.max(0, Math.min(5, ...items.map((item) => item.durationInFrames / timelineStore.fps / 2)))
	);
	const fadeIn = $derived(sharedNumber(items, (item) => item.fadeIn ?? 0, 0.001));
	const fadeOut = $derived(sharedNumber(items, (item) => item.fadeOut ?? 0, 0.001));

	const targets = { items: () => items, onedit: () => onedit() };
	const opacityGesture = animatedPropertyGesture(targets, (value) => ({ opacity: value }));
	const radiusGesture = animatedPropertyGesture(targets, (value) => ({ cornerRadius: value }));
	const clampFade = (value: number) => Math.max(0, Math.min(fadeLimit, value));
	const fadeInGesture = numberFieldGesture(targets, 'SET_VISUAL_FADES', 'fadeIn', clampFade);
	const fadeOutGesture = numberFieldGesture(targets, 'SET_VISUAL_FADES', 'fadeOut', clampFade);

	function setBlendMode(value: string): void {
		const mode = ALL_BLEND_MODES.find((candidate) => candidate === value);
		if (locked || !mode || isMask) return;
		const updates = items
			.filter((item) => (item.blendMode ?? 'normal') !== mode)
			.map((item) => ({
				id: item.id,
				patch: { blendMode: mode === 'normal' ? undefined : mode }
			}));
		if (updates.length === 0) return;
		executeAtomic('SET_ITEM_BLEND_MODE', () => timelineStore._updateItems(updates));
		onedit();
	}

	// The summary describes the clip, not the frame under the playhead: a fade-in would read 0%.
	const baseOpacity = $derived(sharedNumber(items, (item) => item.transform?.opacity ?? 1, 0.001));
	const summary = $derived(
		[
			baseOpacity !== null && baseOpacity < 1 ? `${Math.round(baseOpacity * 100)}%` : '',
			blendMode && blendMode !== 'normal'
				? (blendOptions.find((option) => option.value === blendMode)?.label ?? '')
				: '',
			(fadeIn ?? 0) > 0 || (fadeOut ?? 0) > 0 ? m.video_editor_fade_summary() : ''
		]
			.filter(Boolean)
			.join(', ') || undefined
	);
</script>

<Section
	id="inspector.appearance"
	label={m.video_editor_property_appearance()}
	{summary}
	{defaultOpen}
>
	<div class="flex flex-col px-2.5" data-testid="clip-appearance-section">
		<NumberControl
			label={m.video_editor_clip_opacity()}
			disabled={locked}
			value={opacity}
			defaultValue={1}
			min={0}
			max={1}
			step={0.01}
			displayScale={100}
			unit="%"
			resetLabel={m.video_editor_property_reset_opacity()}
			{...opacityGesture}
		>
			{#snippet keyframe()}
				<PropertyKeyframeButton
					{items}
					property="opacity"
					label={m.video_editor_clip_opacity()}
					{onedit}
				/>
			{/snippet}
		</NumberControl>
		<SelectRow
			label={m.video_editor_blend_mode()}
			tooltip={isMask ? m.video_editor_blend_mode_mask_hint() : undefined}
			value={isMask ? 'normal' : blendMode}
			options={blendOptions}
			defaultValue="normal"
			disabled={locked || isMask}
			onchange={setBlendMode}
		/>
		{#if showFades}
			<NumberControl
				label={m.video_editor_fade_in()}
				tooltip={m.video_editor_fade_in_from_black()}
				disabled={locked}
				value={fadeIn}
				defaultValue={0}
				min={0}
				max={fadeLimit}
				step={0.05}
				unit="s"
				{...fadeInGesture}
			/>
			<NumberControl
				label={m.video_editor_fade_out()}
				tooltip={m.video_editor_fade_out_to_black()}
				disabled={locked}
				value={fadeOut}
				defaultValue={0}
				min={0}
				max={fadeLimit}
				step={0.05}
				unit="s"
				{...fadeOutGesture}
			/>
		{/if}
		{#if showRadius}
			<NumberControl
				label={m.video_editor_property_radius()}
				disabled={locked}
				value={radius}
				defaultValue={0}
				min={0}
				max={500}
				step={1}
				unit="px"
				resetLabel={m.video_editor_property_reset_radius()}
				{...radiusGesture}
			>
				{#snippet keyframe()}
					<PropertyKeyframeButton
						{items}
						property="cornerRadius"
						label={m.video_editor_property_radius()}
						{onedit}
					/>
				{/snippet}
			</NumberControl>
		{/if}
	</div>
</Section>
